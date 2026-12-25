// Feature-flagged, in-memory adapter for the rule-first V2 Tutor Orchestrator.
// It stores only bounded session/evidence/chunk IDs and structured decisions;
// child utterances are evaluated per request and never persisted or logged.
import { isV2FeatureEnabled } from '../shared/featureFlags.mjs';
import { runTutorV2Turn, validateTutorV2Request } from '../shared/tutorV2.ts';

const MAX_SESSIONS = 200;

function errorBody(code, message, details) {
  return { error: { code, message, ...(details ? { details } : {}) } };
}

function response(status, body) {
  return { status, body };
}

function sessionKey(learnerId, sessionId) {
  return `${learnerId}\u0000${sessionId}`;
}

export function createTutorV2Service(getEnv, options = {}) {
  const now = options.now || (() => new Date());
  const knowledgeService = options.knowledgeService || null;
  const sessions = new Map();

  function enabled() {
    return isV2FeatureEnabled('tutor', { YAYA_TUTOR_V2_ENABLED: getEnv('YAYA_TUTOR_V2_ENABLED') });
  }

  function knowledgeEnabled() {
    if (!knowledgeService) return false;
    return isV2FeatureEnabled('knowledge', {
      YAYA_KNOWLEDGE_V2_ENABLED: getEnv('YAYA_KNOWLEDGE_V2_ENABLED'),
    });
  }

  async function turn(input, { signal } = {}) {
    if (!enabled()) return response(503, errorBody('tutor_disabled', 'Tutor Orchestrator 2.0 尚未开启。'));
    const checked = validateTutorV2Request(input);
    if (!checked.ok) {
      return response(400, errorBody('invalid_request', '教学回合请求不正确。', checked.errors));
    }
    const checkedInput = checked.value;
    const key = sessionKey(checkedInput.learnerId, checkedInput.sessionId);
    const previous = sessions.get(key) || null;
    const retrieve = async (payload, retrieveOptions = {}) => {
      if (!knowledgeService) {
        return response(503, errorBody('knowledge_disabled', '知识检索尚未开启。'));
      }
      return knowledgeService.search(payload, { signal: retrieveOptions.signal });
    };
    let result;
    try {
      result = await runTutorV2Turn({
        request: checkedInput,
        previous,
        retrieve,
        knowledgeEnabled: knowledgeEnabled(),
        now: now(),
        signal,
      });
    } catch {
      return response(500, errorBody('tutor_turn_failed', '教学回合暂时无法处理；没有写入任何新的学习证据。'));
    }
    if (sessions.has(key)) sessions.delete(key);
    while (sessions.size >= MAX_SESSIONS) {
      const oldest = sessions.keys().next().value;
      if (oldest === undefined) break;
      sessions.delete(oldest);
    }
    sessions.set(key, result.state);
    return response(200, result.response);
  }

  return { turn, sessionCount: () => sessions.size };
}

export function createTutorV2Handler(service) {
  return async function tutorV2Handler(req, res) {
    const controller = new AbortController();
    const onClose = () => {
      if (!res.writableEnded) abort();
    };
    const abort = () => controller.abort();
    res.on('close', onClose);
    try {
      const result = await service.turn(req.body, { signal: controller.signal });
      if (!res.headersSent) res.status(result.status).json(result.body);
    } catch {
      if (!res.headersSent) res.status(500).json(errorBody('tutor_turn_failed', '教学回合暂时无法处理。'));
    } finally {
      res.off('close', onClose);
    }
  };
}
