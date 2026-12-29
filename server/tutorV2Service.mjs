// Feature-flagged adapter for the rule-first V2 Tutor Orchestrator. By default
// it stores only bounded in-memory sessions; the separate durable-session flag
// uses SQLite and completed-turn replays. Child utterances are never stored.
import { randomUUID } from 'node:crypto';
import { isV2FeatureEnabled } from '../shared/featureFlags.mjs';
import { TALKER_MODEL } from '../shared/models.mjs';
import {
  TUTOR_SESSION_REVOKED_BINDING_HASH,
  TUTOR_SESSION_TTL_MS,
  hashTutorRequest,
  hashTutorSessionBinding,
  tutorSessionBindingMatches,
} from './tutorSessionStore.mjs';
import { runTutorV2Turn, validateTutorV2Request } from '../shared/tutorV2.ts';
import {
  TUTOR_GENERATIVE_V2_FALLBACK_REASONS,
  TUTOR_GENERATIVE_V2_POLICY_VERSION,
  TUTOR_GENERATIVE_V2_PROMPT_VERSION,
  isTutorGenerativeEligible,
  isTutorMemoryRecallEligible,
  parseTutorGenerativeReply,
} from '../shared/tutorGenerativeV2.ts';
import {
  TUTOR_EVALUATOR_V2_FALLBACK_REASONS,
  TUTOR_EVALUATOR_V2_MIN_CONFIDENCE,
  TUTOR_EVALUATOR_V2_POLICY_VERSION,
  TUTOR_EVALUATOR_V2_PROMPT_VERSION,
  TUTOR_EVALUATOR_VERDICTS,
  mapTutorEvaluatorVerdict,
} from '../shared/tutorEvaluatorV2.ts';
import { buildTutorContextBundleV2 } from '../shared/tutorContextBundleV2.ts';
import { buildTutorTraceV2 } from '../shared/tutorTraceV2.ts';
import {
  MEMORY_V2_DEFAULT_MAX_CHARS,
  MEMORY_V2_DEFAULT_RECALL_LIMIT,
  extractTutorMemoryCandidates,
} from '../shared/memoryV2.ts';

const MAX_SESSIONS = 200;
const GENERATION_FALLBACK_REASONS = new Set(TUTOR_GENERATIVE_V2_FALLBACK_REASONS);
const EVALUATOR_FALLBACK_REASONS = new Set(TUTOR_EVALUATOR_V2_FALLBACK_REASONS);

function errorBody(code, message, details) {
  return { error: { code, message, ...(details ? { details } : {}) } };
}

function response(status, body) {
  return { status, body };
}

function sessionKey(learnerId, sessionId) {
  return `${learnerId}\u0000${sessionId}`;
}

function validateBindingLifecycleInput(input, requireNewKey) {
  const errors = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: ['request_not_object'] };
  const controlChars = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
  const bounded = (value, max) => typeof value === 'string' && value.length > 0 && value.length <= max && !controlChars.test(value);
  const keyPattern = /^[A-Za-z0-9_-]{16,128}$/;
  if (!bounded(input.learnerId, 80)) errors.push('learnerId_invalid');
  if (!bounded(input.sessionId, 120)) errors.push('sessionId_invalid');
  if (typeof input.sessionBindingKey !== 'string' || !keyPattern.test(input.sessionBindingKey)) errors.push('sessionBindingKey_invalid');
  if (requireNewKey) {
    if (typeof input.newSessionBindingKey !== 'string' || !keyPattern.test(input.newSessionBindingKey)) {
      errors.push('newSessionBindingKey_invalid');
    } else if (input.newSessionBindingKey === input.sessionBindingKey) {
      errors.push('newSessionBindingKey_must_differ');
    }
  }
  if (errors.length) return { ok: false, errors };
  return {
    ok: true,
    value: {
      learnerId: input.learnerId,
      sessionId: input.sessionId,
      sessionBindingKey: input.sessionBindingKey,
      ...(requireNewKey ? { newSessionBindingKey: input.newSessionBindingKey } : {}),
    },
  };
}

export function createTutorV2Service(getEnv, options = {}) {
  const now = options.now || (() => new Date());
  const knowledgeService = options.knowledgeService || null;
  const memoryService = options.memoryService || null;
  const songLibrary = options.songLibrary || null;
  const generateTutorReply = typeof options.generateTutorReply === 'function' ? options.generateTutorReply : null;
  const evaluateOpenAnswerAdapter = typeof options.evaluateOpenAnswer === 'function' ? options.evaluateOpenAnswer : null;
  const sessionStore = options.sessionStore || null;
  const contextBundleMaxTotalChars = typeof options.contextBundleMaxTotalChars === 'number'
    && Number.isFinite(options.contextBundleMaxTotalChars)
    ? options.contextBundleMaxTotalChars
    : undefined;
  const maintenanceIntervalMs = Number.isFinite(options.maintenanceIntervalMs) && options.maintenanceIntervalMs >= 0
    ? Math.min(Math.round(options.maintenanceIntervalMs), 24 * 60 * 60 * 1000)
    : 60 * 60 * 1000;
  const sessions = new Map();
  const inMemoryBindings = new Map();
  const sessionLocks = new Map();
  let lastMaintenanceMs = null;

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

  function evaluatorEnabled() {
    return isV2FeatureEnabled('tutorEvaluator', {
      YAYA_TUTOR_EVALUATOR_V2_ENABLED: getEnv('YAYA_TUTOR_EVALUATOR_V2_ENABLED'),
    });
  }

  function sessionPersistenceEnabled() {
    return isV2FeatureEnabled('tutorSession', {
      YAYA_TUTOR_SESSION_V2_ENABLED: getEnv('YAYA_TUTOR_SESSION_V2_ENABLED'),
    });
  }

  function sessionBindingEnabled() {
    return isV2FeatureEnabled('tutorSessionBinding', {
      YAYA_TUTOR_SESSION_BINDING_V2_ENABLED: getEnv('YAYA_TUTOR_SESSION_BINDING_V2_ENABLED'),
    });
  }

  function maybeMaintainSessions(turnNow) {
    if (!sessionPersistenceEnabled() || !sessionStore) return;
    const nowMs = turnNow.getTime();
    if (lastMaintenanceMs !== null && nowMs >= lastMaintenanceMs && nowMs - lastMaintenanceMs < maintenanceIntervalMs) return;
    lastMaintenanceMs = nowMs;
    try {
      if (typeof sessionStore.failStaleProcessing === 'function') {
        sessionStore.failStaleProcessing({ now: turnNow });
      }
    } catch { /* maintenance must never break a teaching turn */ }
    try {
      if (typeof sessionStore.purgeExpired === 'function') {
        sessionStore.purgeExpired({ now: turnNow });
      }
    } catch { /* maintenance must never break a teaching turn */ }
  }

  async function withSessionLock(key, task) {
    const previous = sessionLocks.get(key) || Promise.resolve();
    let release;
    const gate = new Promise((resolveGate) => { release = resolveGate; });
    const tail = previous.then(() => gate, () => gate);
    sessionLocks.set(key, tail);
    await previous.catch(() => undefined);
    try {
      return await task();
    } finally {
      release();
      if (sessionLocks.get(key) === tail) sessionLocks.delete(key);
    }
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
          contextBundle: result.response.contextBundleV2 ?? null,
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
          }), { expectedVerdict: result.response.answerEvaluationV2?.verdict ?? null })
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
    const existingProviderCalls = Number.isInteger(result.response.decision?.token?.providerCalls)
      ? result.response.decision.token.providerCalls
      : 0;
    result.response.decision = {
      ...result.response.decision,
      token: { ...result.response.decision.token, providerCalls: existingProviderCalls + info.providerCalls },
    };
  }

  async function evaluateOpenAnswerForTurn(input, signal) {
    const base = {
      policyVersion: TUTOR_EVALUATOR_V2_POLICY_VERSION,
      promptVersion: TUTOR_EVALUATOR_V2_PROMPT_VERSION,
      model: TALKER_MODEL,
      mode: 'rule_fallback',
      ruleOutcome: input.ruleOutcome,
      attempted: false,
      generated: false,
      fallbackUsed: true,
      providerCalls: 0,
      applied: false,
    };
    if (!evaluateOpenAnswerAdapter) {
      return { info: { ...base, fallbackReason: 'not_configured' }, applied: false };
    }
    let outcome;
    try {
      outcome = await evaluateOpenAnswerAdapter({ ...input, signal });
    } catch {
      return {
        info: { ...base, fallbackReason: signal?.aborted ? 'cancelled' : 'upstream_error' },
        applied: false,
      };
    }
    if (!outcome || typeof outcome !== 'object' || Array.isArray(outcome)) {
      return { info: { ...base, fallbackReason: 'invalid_output' }, applied: false };
    }
    const attempted = outcome.attempted === true;
    const providerCalls = outcome.providerCalls === 1 ? 1 : 0;
    const model = typeof outcome.model === 'string' && outcome.model.trim()
      ? outcome.model.trim().slice(0, 120)
      : TALKER_MODEL;
    const generated = outcome.generated === true;
    const common = { ...base, model, attempted, generated, providerCalls };
    if (
      generated
      && TUTOR_EVALUATOR_VERDICTS.includes(outcome.verdict)
      && typeof outcome.confidence === 'number'
      && Number.isFinite(outcome.confidence)
    ) {
      const mapped = mapTutorEvaluatorVerdict(outcome.verdict);
      const details = {
        verdict: mapped,
        confidence: outcome.confidence,
        ...(typeof outcome.errorType === 'string' ? { errorType: outcome.errorType } : {}),
        ...(typeof outcome.feedbackAction === 'string' ? { feedbackAction: outcome.feedbackAction } : {}),
      };
      if (outcome.confidence < TUTOR_EVALUATOR_V2_MIN_CONFIDENCE) {
        return {
          info: { ...common, mode: 'rule_fallback', fallbackUsed: true, fallbackReason: 'low_confidence', ...details },
          applied: false,
        };
      }
      return {
        info: { ...common, mode: 'model', fallbackUsed: false, applied: true, ...details },
        applied: true,
        outcome: mapped,
      };
    }
    const reason = generated
      ? 'invalid_output'
      : EVALUATOR_FALLBACK_REASONS.has(outcome.fallbackReason)
        ? outcome.fallbackReason
        : 'upstream_error';
    return { info: { ...common, mode: 'rule_fallback', fallbackUsed: true, fallbackReason: reason }, applied: false };
  }

  async function attachMemory(checkedInput, result, signal) {
    const allowed = checkedInput.context?.memory?.enabled !== false;
    // Memory is expression context for the generative layer only. Do not send
    // a child's utterance to lexical/semantic recall on chat, answers, review
    // or other turns that cannot consume it; candidate extraction below still
    // captures structured learning events independently.
    const recallNeeded = allowed && generativeEnabled() && isTutorMemoryRecallEligible(result.response);
    const recallInfo = {
      requested: recallNeeded,
      used: false,
      reason: recallNeeded ? 'no_match' : allowed ? 'not_needed_turn' : 'disabled_by_context',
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

    if (recallNeeded) {
      const limit = checkedInput.context?.memory?.limit ?? MEMORY_V2_DEFAULT_RECALL_LIMIT;
      const query = `${checkedInput.input.text} ${result.response.targetConceptIds.join(' ')}`
        .replace(/\s+/g, ' ').trim().slice(0, 500);
      try {
        const recallPayload = {
          learnerId: checkedInput.learnerId,
          sessionId: checkedInput.sessionId,
          query,
          limit,
        };
        const recalled = typeof memoryService.recallSemantic === 'function'
          ? await memoryService.recallSemantic(recallPayload, { signal })
          : memoryService.recall(recallPayload);
        if (recalled.status === 200 && recalled.body && Array.isArray(recalled.body.items)) {
          recallInfo.used = recalled.body.items.length > 0;
          recallInfo.reason = recalled.body.reason || (recallInfo.used ? 'ok' : 'no_match');
          recallInfo.resultCount = recalled.body.items.length;
          recallInfo.estimatedPromptTokens = recalled.body.estimatedPromptTokens || 0;
          recallInfo.maxChars = recalled.body.maxChars || MEMORY_V2_DEFAULT_MAX_CHARS;
          recallInfo.items = recalled.body.items;
          info.providerCalls = Number.isInteger(recalled.body.providerCalls) ? recalled.body.providerCalls : 0;
        } else {
          recallInfo.reason = recalled.body?.error?.code === 'memory_disabled' ? 'memory_disabled' : 'upstream_error';
        }
      } catch {
        recallInfo.reason = 'upstream_error';
      }
    }
    result.state.memoryIds = recallNeeded ? recallInfo.items.map((item) => item.id).slice(0, 5) : [];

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

  async function executeTurn(checkedInput, previous, turnNow, signal, effectiveTurnId) {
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
        ...(evaluatorEnabled()
          ? { evaluateOpenAnswer: (input) => evaluateOpenAnswerForTurn(input, signal) }
          : {}),
        ...(effectiveTurnId ? { turnId: effectiveTurnId } : {}),
      });
    } catch {
      return {
        failure: response(500, errorBody('tutor_turn_failed', '教学回合暂时无法处理；没有写入任何新的学习证据。')),
      };
    }
    if (memoryService) {
      try {
        result.response.memoryV2 = await attachMemory(checkedInput, result, signal);
      } catch {
        const memoryAllowed = checkedInput.context?.memory?.enabled !== false;
        const recallNeeded = memoryAllowed && generativeEnabled() && isTutorMemoryRecallEligible(result.response);
        result.response.memoryV2 = {
          recall: {
            requested: recallNeeded,
            used: false,
            reason: recallNeeded ? 'upstream_error' : memoryAllowed ? 'not_needed_turn' : 'disabled_by_context',
            resultCount: 0,
            estimatedPromptTokens: 0,
            maxChars: MEMORY_V2_DEFAULT_MAX_CHARS,
            items: [],
          },
          extraction: {
            requested: memoryAllowed,
            attempted: false,
            reason: memoryAllowed ? 'upstream_error' : 'disabled_by_context',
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
    result.response.contextBundleV2 = buildTutorContextBundleV2({
      request: checkedInput,
      response: result.response,
      memory: result.response.memoryV2 ?? null,
      ...(contextBundleMaxTotalChars !== undefined ? { maxTotalChars: contextBundleMaxTotalChars } : {}),
    });
    await attachGeneration(checkedInput, result, signal);
    result.response.traceV2 = buildTutorTraceV2(result.response);
    return { result };
  }

  async function turn(input, { signal } = {}) {
    if (!enabled()) return response(503, errorBody('tutor_disabled', 'Tutor Orchestrator 2.0 尚未开启。'));
    const checked = validateTutorV2Request(input);
    if (!checked.ok) {
      return response(400, errorBody('invalid_request', '教学回合请求不正确。', checked.errors));
    }
    const checkedInput = checked.value;
    const key = sessionKey(checkedInput.learnerId, checkedInput.sessionId);
    const turnNow = now();
    maybeMaintainSessions(turnNow);
    const bindingOn = sessionBindingEnabled();
    let bindingHash = null;
    if (bindingOn) {
      if (!checkedInput.sessionBindingKey) {
        return response(403, errorBody('session_binding_required', '该 Tutor V2 会话需要绑定凭据。'));
      }
      bindingHash = hashTutorSessionBinding(checkedInput.sessionBindingKey);
    }

    if (!sessionPersistenceEnabled()) {
      const previous = sessions.get(key) || null;
      if (bindingOn) {
        const stored = inMemoryBindings.get(key);
        if (stored === TUTOR_SESSION_REVOKED_BINDING_HASH) {
          return response(403, errorBody('session_binding_revoked', '该 Tutor V2 会话绑定凭据已撤销，请开始新会话。'));
        }
        if (stored && !tutorSessionBindingMatches(stored, bindingHash)) {
          return response(403, errorBody('session_binding_mismatch', '该 Tutor V2 会话绑定凭据不匹配。'));
        }
      }
      const outcome = await executeTurn(checkedInput, previous, turnNow, signal, checkedInput.turnId);
      if (outcome.failure) return outcome.failure;
      const result = outcome.result;
      if (sessions.has(key)) sessions.delete(key);
      while (sessions.size >= MAX_SESSIONS) {
        const oldest = sessions.keys().next().value;
        if (oldest === undefined) break;
        sessions.delete(oldest);
        inMemoryBindings.delete(oldest);
      }
      sessions.set(key, result.state);
      if (bindingOn && !inMemoryBindings.has(key)) inMemoryBindings.set(key, bindingHash);
      return response(200, result.response);
    }

    if (!sessionStore) {
      return response(503, errorBody('tutor_session_unavailable', 'Tutor V2 会话持久化暂不可用。'));
    }

    return withSessionLock(key, async () => {
      const effectiveTurnId = checkedInput.turnId || `turn-v2-${randomUUID()}`;
      // The capability key is checked separately and must not change the
      // request idempotency hash (so replay stays stable across flag toggles).
      const requestForHash = { ...checkedInput, turnId: effectiveTurnId };
      delete requestForHash.sessionBindingKey;
      const requestHash = hashTutorRequest(requestForHash);
      let claim;
      try {
        claim = sessionStore.claimTurn({
          learnerId: checkedInput.learnerId,
          sessionId: checkedInput.sessionId,
          turnId: effectiveTurnId,
          requestHash,
          now: turnNow,
          requireBinding: bindingOn,
          bindingHash,
        });
      } catch {
        return response(503, errorBody('tutor_session_unavailable', 'Tutor V2 会话持久化暂不可用。'));
      }
      if (claim.status === 'binding_conflict') {
        return response(403, errorBody('session_binding_mismatch', '该 Tutor V2 会话绑定凭据不匹配。'));
      }
      if (claim.status === 'binding_revoked') {
        return response(403, errorBody('session_binding_revoked', '该 Tutor V2 会话绑定凭据已撤销，请开始新会话。'));
      }
      if (claim.status === 'existing') {
        const record = claim.record;
        if (record.requestHash !== requestHash) {
          return response(409, errorBody('turn_id_conflict', '该 turnId 已用于不同的请求内容。'));
        }
        if (record.status === 'completed' && record.response) {
          return response(200, record.response);
        }
        if (record.status === 'processing') {
          return response(409, errorBody('turn_in_progress', '该回合仍在处理，请稍后用同一 turnId 重试。'));
        }
        return response(409, errorBody('turn_failed', '该回合已失败，请使用新的 turnId 重试。'));
      }

      let snapshot = null;
      try {
        snapshot = sessionStore.loadSession(checkedInput.learnerId, checkedInput.sessionId, turnNow);
      } catch {
        try {
          sessionStore.failTurn({
            learnerId: checkedInput.learnerId, sessionId: checkedInput.sessionId,
            turnId: effectiveTurnId, requestHash, errorCode: 'session_store_error', now: turnNow,
          });
        } catch { /* best effort */ }
        return response(503, errorBody('tutor_session_unavailable', 'Tutor V2 会话持久化暂不可用。'));
      }

      const outcome = await executeTurn(
        checkedInput,
        snapshot?.state ?? null,
        turnNow,
        signal,
        effectiveTurnId,
      );
      if (outcome.failure) {
        try {
          sessionStore.failTurn({
            learnerId: checkedInput.learnerId, sessionId: checkedInput.sessionId,
            turnId: effectiveTurnId, requestHash,
            errorCode: outcome.failure.body?.error?.code || 'tutor_turn_failed', now: turnNow,
          });
        } catch { /* best effort */ }
        return outcome.failure;
      }

      const result = outcome.result;
      let completed;
      try {
        completed = sessionStore.completeTurn({
          learnerId: checkedInput.learnerId,
          sessionId: checkedInput.sessionId,
          turnId: effectiveTurnId,
          requestHash,
          state: result.state,
          response: result.response,
          expectedStateVersion: snapshot?.stateVersion ?? 0,
          expiresAt: new Date(turnNow.getTime() + TUTOR_SESSION_TTL_MS).toISOString(),
          now: turnNow,
          bindingHash: bindingOn ? bindingHash : null,
        });
      } catch {
        try {
          sessionStore.failTurn({
            learnerId: checkedInput.learnerId, sessionId: checkedInput.sessionId,
            turnId: effectiveTurnId, requestHash, errorCode: 'session_store_error', now: turnNow,
          });
        } catch { /* best effort */ }
        return response(503, errorBody('tutor_session_unavailable', 'Tutor V2 会话持久化暂不可用。'));
      }
      if (!completed.ok) {
        try {
          sessionStore.failTurn({
            learnerId: checkedInput.learnerId, sessionId: checkedInput.sessionId,
            turnId: effectiveTurnId, requestHash,
            errorCode: completed.reason === 'session_conflict' ? 'session_conflict' : 'turn_commit_conflict',
            now: turnNow,
          });
        } catch { /* best effort */ }
        return response(409, errorBody('session_conflict', '会话状态已被其他请求更新，请使用新的 turnId 重试。'));
      }
      return response(200, result.response);
    });
  }

  function bindingFailure(reason) {
    if (reason === 'binding_not_found' || reason === 'binding_not_bound') {
      return response(404, errorBody('session_binding_not_found', '没有找到可管理绑定凭据的 Tutor V2 会话。'));
    }
    if (reason === 'binding_revoked') {
      return response(403, errorBody('session_binding_revoked', '该 Tutor V2 会话绑定凭据已撤销，请开始新会话。'));
    }
    if (reason === 'binding_conflict') {
      return response(403, errorBody('session_binding_mismatch', '该 Tutor V2 会话绑定凭据不匹配。'));
    }
    return response(503, errorBody('tutor_session_unavailable', 'Tutor V2 会话绑定管理暂不可用。'));
  }

  async function rotateBinding(input) {
    if (!enabled()) return response(503, errorBody('tutor_disabled', 'Tutor Orchestrator 2.0 尚未开启。'));
    if (!sessionBindingEnabled()) return response(403, errorBody('session_binding_disabled', 'Tutor V2 会话绑定能力未开启。'));
    const checked = validateBindingLifecycleInput(input, true);
    if (!checked.ok) return response(400, errorBody('invalid_request', '会话绑定轮换请求不正确。', checked.errors));
    const checkedInput = checked.value;
    const key = sessionKey(checkedInput.learnerId, checkedInput.sessionId);
    const currentHash = hashTutorSessionBinding(checkedInput.sessionBindingKey);
    const newHash = hashTutorSessionBinding(checkedInput.newSessionBindingKey);
    if (!sessionPersistenceEnabled()) {
      return withSessionLock(key, async () => {
        const stored = inMemoryBindings.get(key);
        if (!stored) return bindingFailure('binding_not_found');
        if (stored === TUTOR_SESSION_REVOKED_BINDING_HASH) return bindingFailure('binding_revoked');
        if (!tutorSessionBindingMatches(stored, currentHash)) return bindingFailure('binding_conflict');
        inMemoryBindings.set(key, newHash);
        return response(200, { ok: true, rotated: true, changed: true });
      });
    }
    if (!sessionStore) return response(503, errorBody('tutor_session_unavailable', 'Tutor V2 会话持久化暂不可用。'));
    if (typeof sessionStore.rotateBinding !== 'function') {
      return response(503, errorBody('tutor_session_unavailable', '当前会话存储不支持密钥轮换。'));
    }
    return withSessionLock(key, async () => {
      try {
        const rotated = sessionStore.rotateBinding({
          learnerId: checkedInput.learnerId,
          sessionId: checkedInput.sessionId,
          currentHash,
          newHash,
          now: now(),
        });
        if (!rotated?.ok) return bindingFailure(rotated?.reason);
        return response(200, { ok: true, rotated: true, changed: rotated.changed !== false });
      } catch {
        return response(503, errorBody('tutor_session_unavailable', 'Tutor V2 会话绑定轮换暂不可用。'));
      }
    });
  }

  async function revokeBinding(input) {
    if (!enabled()) return response(503, errorBody('tutor_disabled', 'Tutor Orchestrator 2.0 尚未开启。'));
    if (!sessionBindingEnabled()) return response(403, errorBody('session_binding_disabled', 'Tutor V2 会话绑定能力未开启。'));
    const checked = validateBindingLifecycleInput(input, false);
    if (!checked.ok) return response(400, errorBody('invalid_request', '会话绑定撤销请求不正确。', checked.errors));
    const checkedInput = checked.value;
    const key = sessionKey(checkedInput.learnerId, checkedInput.sessionId);
    const currentHash = hashTutorSessionBinding(checkedInput.sessionBindingKey);
    if (!sessionPersistenceEnabled()) {
      return withSessionLock(key, async () => {
        const stored = inMemoryBindings.get(key);
        if (!stored) return bindingFailure('binding_not_found');
        if (stored === TUTOR_SESSION_REVOKED_BINDING_HASH) {
          return response(200, { ok: true, revoked: true, changed: false, alreadyRevoked: true });
        }
        if (!tutorSessionBindingMatches(stored, currentHash)) return bindingFailure('binding_conflict');
        inMemoryBindings.set(key, TUTOR_SESSION_REVOKED_BINDING_HASH);
        sessions.delete(key);
        return response(200, { ok: true, revoked: true, changed: true });
      });
    }
    if (!sessionStore) return response(503, errorBody('tutor_session_unavailable', 'Tutor V2 会话持久化暂不可用。'));
    if (typeof sessionStore.revokeBinding !== 'function') {
      return response(503, errorBody('tutor_session_unavailable', '当前会话存储不支持密钥撤销。'));
    }
    return withSessionLock(key, async () => {
      try {
        const revoked = sessionStore.revokeBinding({
          learnerId: checkedInput.learnerId,
          sessionId: checkedInput.sessionId,
          currentHash,
          now: now(),
        });
        if (!revoked?.ok) return bindingFailure(revoked?.reason);
        return response(200, {
          ok: true,
          revoked: true,
          changed: revoked.changed !== false,
          ...(revoked.alreadyRevoked ? { alreadyRevoked: true } : {}),
        });
      } catch {
        return response(503, errorBody('tutor_session_unavailable', 'Tutor V2 会话绑定撤销暂不可用。'));
      }
    });
  }

  return {
    turn,
    rotateBinding,
    revokeBinding,
    sessionCount: () => (sessionPersistenceEnabled() && sessionStore ? sessionStore.countSessions() : sessions.size),
  };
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

export function createTutorBindingLifecycleHandler(service, action) {
  return async function tutorBindingLifecycleHandler(req, res) {
    try {
      const method = action === 'rotate' ? service.rotateBinding : action === 'revoke' ? service.revokeBinding : null;
      if (typeof method !== 'function') {
        if (!res.headersSent) res.status(404).json(errorBody('tutor_binding_action_unsupported', '不支持的会话绑定操作。'));
        return;
      }
      const result = await method.call(service, req.body);
      if (!res.headersSent) res.status(result.status).json(result.body);
    } catch {
      if (!res.headersSent) res.status(500).json(errorBody('tutor_binding_failed', '会话绑定操作暂时无法处理。'));
    }
  };
}
