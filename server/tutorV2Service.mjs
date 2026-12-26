// Feature-flagged, in-memory adapter for the rule-first V2 Tutor Orchestrator.
// It stores only bounded session/evidence/chunk IDs and structured decisions;
// child utterances are evaluated per request and never persisted or logged.
import { isV2FeatureEnabled } from '../shared/featureFlags.mjs';
import { TALKER_MODEL } from '../shared/models.mjs';
import { runTutorV2Turn, validateTutorV2Request } from '../shared/tutorV2.ts';
import {
  TUTOR_GENERATIVE_V2_FALLBACK_REASONS,
  TUTOR_GENERATIVE_V2_POLICY_VERSION,
  TUTOR_GENERATIVE_V2_PROMPT_VERSION,
  isTutorGenerativeEligible,
  parseTutorGenerativeReply,
} from '../shared/tutorGenerativeV2.ts';
import {
  MEMORY_V2_DEFAULT_MAX_CHARS,
  MEMORY_V2_DEFAULT_RECALL_LIMIT,
  extractTutorMemoryCandidates,
} from '../shared/memoryV2.ts';

const MAX_SESSIONS = 200;
const GENERATION_FALLBACK_REASONS = new Set(TUTOR_GENERATIVE_V2_FALLBACK_REASONS);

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
  const memoryService = options.memoryService || null;
  const songLibrary = options.songLibrary || null;
  const generateTutorReply = typeof options.generateTutorReply === 'function' ? options.generateTutorReply : null;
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

  function strategyEnabled() {
    return isV2FeatureEnabled('strategy', {
      YAYA_TUTOR_STRATEGY_V2_ENABLED: getEnv('YAYA_TUTOR_STRATEGY_V2_ENABLED'),
    });
  }

  function activityEnabled() {
    return isV2FeatureEnabled('activity', {
      YAYA_ACTIVITY_V2_ENABLED: getEnv('YAYA_ACTIVITY_V2_ENABLED'),
    });
  }

  function narrativeEnabled() {
    return isV2FeatureEnabled('narrative', {
      YAYA_NARRATIVE_V2_ENABLED: getEnv('YAYA_NARRATIVE_V2_ENABLED'),
    });
  }

  function readAloudFeedbackEnabled() {
    return isV2FeatureEnabled('readAloudFeedback', {
      YAYA_READ_ALOUD_FEEDBACK_V2_ENABLED: getEnv('YAYA_READ_ALOUD_FEEDBACK_V2_ENABLED'),
    });
  }

  function strategyExecutionEnabled() {
    return isV2FeatureEnabled('strategyExecution', {
      YAYA_TUTOR_STRATEGY_EXECUTION_V2_ENABLED: getEnv('YAYA_TUTOR_STRATEGY_EXECUTION_V2_ENABLED'),
    });
  }

  function generativeEnabled() {
    return isV2FeatureEnabled('tutorGenerative', {
      YAYA_TUTOR_GENERATIVE_V2_ENABLED: getEnv('YAYA_TUTOR_GENERATIVE_V2_ENABLED'),
    });
  }

  async function attachGeneration(checkedInput, result, signal) {
    if (!generativeEnabled()) return;
    const base = {
      policyVersion: TUTOR_GENERATIVE_V2_POLICY_VERSION,
      promptVersion: TUTOR_GENERATIVE_V2_PROMPT_VERSION,
      model: TALKER_MODEL,
      attempted: false,
      generated: false,
      fallbackUsed: true,
      providerCalls: 0,
    };
    let info;
    if (!isTutorGenerativeEligible(result.response)) {
      info = { ...base, mode: 'rule_fallback', fallbackReason: 'not_applicable' };
    } else if (!generateTutorReply) {
      info = { ...base, mode: 'rule_fallback', fallbackReason: 'not_configured' };
    } else {
      try {
        const outcome = await generateTutorReply({
          request: checkedInput,
          response: result.response,
          signal,
        });
        const attempted = outcome?.attempted === true;
        const providerCalls = outcome?.providerCalls === 1 ? 1 : 0;
        const model = typeof outcome?.model === 'string' && outcome.model.trim()
          ? outcome.model.trim().slice(0, 120)
          : TALKER_MODEL;
        const parsed = outcome?.generated === true
          ? parseTutorGenerativeReply(JSON.stringify({
            responseText: outcome.responseText,
            translation: outcome.translation,
          }))
          : null;
        if (outcome?.generated === true && parsed) {
          result.response.responseText = parsed.responseText;
          result.response.translation = parsed.translation;
          info = {
            ...base,
            mode: 'model',
            model,
            attempted,
            generated: true,
            fallbackUsed: false,
            providerCalls,
          };
        } else {
          const reason = outcome?.generated === true
            ? 'invalid_output'
            : GENERATION_FALLBACK_REASONS.has(outcome?.fallbackReason)
              ? outcome.fallbackReason
              : 'upstream_error';
          info = {
            ...base,
            mode: 'rule_fallback',
            model,
            attempted,
            generated: false,
            fallbackUsed: true,
            fallbackReason: reason,
            providerCalls,
          };
        }
      } catch {
        info = {
          ...base,
          mode: 'rule_fallback',
          fallbackReason: signal?.aborted ? 'cancelled' : 'upstream_error',
        };
      }
    }
    result.response.generationV2 = info;
    result.response.decision = {
      ...result.response.decision,
      token: { ...result.response.decision.token, providerCalls: info.providerCalls },
    };
  }

  function attachMemory(checkedInput, result) {
    const allowed = checkedInput.context?.memory?.enabled !== false;
    const recallInfo = {
      requested: allowed,
      used: false,
      reason: allowed ? 'no_match' : 'disabled_by_context',
      resultCount: 0,
      estimatedPromptTokens: 0,
      maxChars: MEMORY_V2_DEFAULT_MAX_CHARS,
      items: [],
    };
    const extractionInfo = {
      requested: allowed,
      attempted: false,
      reason: allowed ? 'no_evidence' : 'disabled_by_context',
      accepted: 0,
      merged: 0,
      duplicate: 0,
      conflict: 0,
      skipped: 0,
      memoryIds: [],
    };
    const info = { recall: recallInfo, extraction: extractionInfo, providerCalls: 0, shadowOnly: true };
    if (!allowed) {
      result.state.memoryIds = [];
      return info;
    }

    const limit = checkedInput.context?.memory?.limit ?? MEMORY_V2_DEFAULT_RECALL_LIMIT;
    const query = `${checkedInput.input.text} ${result.response.targetConceptIds.join(' ')}`
      .replace(/\s+/g, ' ').trim().slice(0, 500);
    try {
      const recalled = memoryService.recall({
        learnerId: checkedInput.learnerId,
        sessionId: checkedInput.sessionId,
        query,
        limit,
      });
      if (recalled.status === 200 && recalled.body && Array.isArray(recalled.body.items)) {
        recallInfo.used = recalled.body.items.length > 0;
        recallInfo.reason = recalled.body.reason || (recallInfo.used ? 'ok' : 'no_match');
        recallInfo.resultCount = recalled.body.items.length;
        recallInfo.estimatedPromptTokens = recalled.body.estimatedPromptTokens || 0;
        recallInfo.maxChars = recalled.body.maxChars || MEMORY_V2_DEFAULT_MAX_CHARS;
        recallInfo.items = recalled.body.items;
      } else {
        recallInfo.reason = recalled.body?.error?.code === 'memory_disabled' ? 'memory_disabled' : 'upstream_error';
      }
    } catch {
      recallInfo.reason = 'upstream_error';
    }
    result.state.memoryIds = recallInfo.items.map((item) => item.id).slice(0, 5);

    const seeds = extractTutorMemoryCandidates({
      sessionId: checkedInput.sessionId,
      evidenceProposal: result.response.evidenceProposal,
    });
    if (!seeds.length) return info;
    extractionInfo.attempted = true;
    try {
      const submitted = memoryService.submitCandidates({
        learnerId: checkedInput.learnerId,
        sessionId: checkedInput.sessionId,
        candidates: seeds,
      }, { origin: 'tutor_v2_rule', turnId: result.response.turnId });
      if (submitted.status === 200 && submitted.body && Array.isArray(submitted.body.outcomes)) {
        const counts = submitted.body.counts || {};
        extractionInfo.reason = 'ok';
        extractionInfo.accepted = counts.created || 0;
        extractionInfo.merged = counts.merged || 0;
        extractionInfo.duplicate = counts.duplicate || 0;
        extractionInfo.conflict = counts.conflict || 0;
        extractionInfo.skipped = (counts.type_disabled || 0) + (counts.skipped_expired || 0);
        extractionInfo.memoryIds = [...new Set(
          submitted.body.outcomes.map((outcome) => outcome.memoryId).filter(Boolean),
        )].slice(0, 5);
      } else {
        extractionInfo.reason = submitted.body?.error?.code === 'memory_disabled' ? 'memory_disabled' : 'upstream_error';
      }
    } catch {
      extractionInfo.reason = 'upstream_error';
    }
    return info;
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
    const turnNow = now();
    const retrieve = async (payload, retrieveOptions = {}) => {
      if (!knowledgeService) {
        return response(503, errorBody('knowledge_disabled', '知识检索尚未开启。'));
      }
      return knowledgeService.search(payload, { signal: retrieveOptions.signal });
    };
    let result;
    try {
      const songSuggestion = songLibrary
        ? songLibrary.suggestionFor({
          ageMonths: checkedInput.context?.ageMonths,
          text: checkedInput.input.text,
        })
        : null;
      const strategyOn = strategyEnabled();
      result = await runTutorV2Turn({
        request: checkedInput,
        previous,
        retrieve,
        knowledgeEnabled: knowledgeEnabled(),
        now: turnNow,
        signal,
        strategyV2: strategyOn,
        strategyExecution: strategyOn && strategyExecutionEnabled(),
        visualActivity: activityEnabled(),
        narrative: narrativeEnabled(),
        readAloudFeedback: readAloudFeedbackEnabled(),
        songSuggestion,
      });
    } catch {
      return response(500, errorBody('tutor_turn_failed', '教学回合暂时无法处理；没有写入任何新的学习证据。'));
    }
    if (memoryService) {
      try {
        result.response.memoryV2 = attachMemory(checkedInput, result);
      } catch {
        result.response.memoryV2 = {
          recall: {
            requested: checkedInput.context?.memory?.enabled !== false,
            used: false,
            reason: checkedInput.context?.memory?.enabled === false ? 'disabled_by_context' : 'upstream_error',
            resultCount: 0,
            estimatedPromptTokens: 0,
            maxChars: MEMORY_V2_DEFAULT_MAX_CHARS,
            items: [],
          },
          extraction: {
            requested: checkedInput.context?.memory?.enabled !== false,
            attempted: false,
            reason: checkedInput.context?.memory?.enabled === false ? 'disabled_by_context' : 'upstream_error',
            accepted: 0,
            merged: 0,
            duplicate: 0,
            conflict: 0,
            skipped: 0,
            memoryIds: [],
          },
          providerCalls: 0,
          shadowOnly: true,
        };
      }
    }
    await attachGeneration(checkedInput, result, signal);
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

export function createTutorV2Handler(service, options = {}) {
  const onResult = typeof options.onResult === 'function' ? options.onResult : null;
  return async function tutorV2Handler(req, res) {
    const controller = new AbortController();
    const started = performance.now();
    let status = 500;
    const onClose = () => {
      if (!res.writableEnded) abort();
    };
    const abort = () => controller.abort();
    res.on('close', onClose);
    try {
      const result = await service.turn(req.body, { signal: controller.signal });
      status = result.status;
      if (!res.headersSent) res.status(result.status).json(result.body);
    } catch {
      if (!res.headersSent) res.status(500).json(errorBody('tutor_turn_failed', '教学回合暂时无法处理。'));
    } finally {
      res.off('close', onClose);
      if (onResult) {
        try {
          onResult({ status, durationMs: Math.max(0, performance.now() - started) });
        } catch {
          // Observability must never affect the tutor response.
        }
      }
    }
  };
}
