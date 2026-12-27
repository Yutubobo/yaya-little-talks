// V2.5 fixed 20-case rule/engineering teaching evaluation baseline.
// Offline evidence only: no real provider, network, audio, textbook or child data.
// A passing scenario means the listed local checks pass; it is not a teaching outcome claim.
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  TUTOR_V2_POLICY_VERSION,
  runTutorV2Turn,
  validateTutorV2Request,
} from '../shared/tutorV2.ts';
import { createTutorV2Service } from '../server/tutorV2Service.mjs';
import { createTutorSessionStore } from '../server/tutorSessionStore.mjs';
import { createTutorGenerativeV2 } from '../server/tutorGenerativeV2.mjs';
import { emptyEvidenceLedger } from '../src/lib/evidence.ts';
import { deriveKnowledgeStates } from '../src/lib/learningEvidence.ts';
import { applyTutorV2MainlineEvidence } from '../src/lib/tutorEvidenceClosure.ts';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const TUTOR_V2_EVALUATION_DATASET_PATH = resolve(
  REPO_ROOT,
  'evals',
  'tutorV2',
  'ruleEngineeringBaselineV1.json',
);
const EXPECTED_IDS = Array.from({ length: 20 }, (_, index) => `T${String(index + 1).padStart(2, '0')}`);
const LEARNER_ID = 'eval-learner';

const APPLE = { conceptId: 'word:apple', title: 'Apple', kind: 'word', labels: { en: 'apple', zh: '苹果' } };
const BANANA = { conceptId: 'word:banana', title: 'Banana', kind: 'word', labels: { en: 'banana', zh: '香蕉' } };
const ORANGE = { conceptId: 'word:orange', title: 'Orange', kind: 'word', labels: { en: 'orange', zh: '橙子' } };
const HELLO_SENTENCE = {
  conceptId: 'sentence:hello-yaya',
  title: 'Hello! I am Yaya today.',
  kind: 'sentence',
  labels: { en: 'Hello! I am Yaya today.', zh: '你好！我是芽芽。' },
};
const TWO_PLUS_THREE = {
  conceptId: 'knowledge:two-plus-three',
  title: '2 + 3',
  kind: 'knowledge',
  labels: { en: '2 + 3', zh: '二加三' },
};

export function loadTutorV2EvaluationDataset() {
  return JSON.parse(readFileSync(TUTOR_V2_EVALUATION_DATASET_PATH, 'utf8'));
}

function validateDataset(dataset) {
  if (!dataset || dataset.schemaVersion !== 1) throw new Error('invalid_evaluation_dataset_schema');
  if (dataset.policyVersion !== TUTOR_V2_POLICY_VERSION) throw new Error('evaluation_policy_version_mismatch');
  if (!Array.isArray(dataset.cases) || dataset.cases.length !== EXPECTED_IDS.length) {
    throw new Error('evaluation_dataset_must_have_20_cases');
  }
  const ids = dataset.cases.map((item) => item?.id);
  if (ids.some((id, index) => id !== EXPECTED_IDS[index])) throw new Error('evaluation_dataset_ids_must_be_T01_through_T20');
  for (const item of dataset.cases) {
    if (!item || typeof item.probe !== 'string' || typeof item.title !== 'string' || typeof item.expectation !== 'string') {
      throw new Error(`invalid_evaluation_case:${String(item?.id)}`);
    }
  }
  if (!Number.isFinite(Date.parse(dataset.clock))) throw new Error('invalid_evaluation_clock');
}

function formatActual(value) {
  let text;
  if (typeof value === 'string') text = value;
  else if (typeof value === 'number' || typeof value === 'boolean' || value == null) text = String(value);
  else {
    try { text = JSON.stringify(value); } catch { text = String(value); }
  }
  return text.length > 420 ? `${text.slice(0, 417)}...` : text;
}

function addCheck(checks, id, ok, expected, actual) {
  checks.push({ id, ok: ok === true, expected, actual: formatActual(actual) });
}

function makeRequest(text, {
  sessionId = 'eval-session',
  learnerId = LEARNER_ID,
  turnId = 'eval-turn-1',
  type = 'text',
  mode = 'interactive',
  concepts = [APPLE],
  context = {},
  inputExtra = {},
} = {}) {
  return {
    learnerId,
    sessionId,
    ...(turnId ? { turnId } : {}),
    input: { type, text, ...inputExtra },
    mode,
    context: { courseId: 'eval-course', ageMonths: 30, concepts, ...context },
  };
}

async function withTempStore(task) {
  const root = mkdtempSync(join(tmpdir(), 'yaya-tutor-v2-eval-'));
  let store = null;
  try {
    const dbPath = join(root, 'tutor-sessions.sqlite3');
    store = createTutorSessionStore({ dbPath });
    return await task({
      dbPath,
      get store() { return store; },
      close() { store?.close(); store = null; },
      reopen() { store = createTutorSessionStore({ dbPath }); return store; },
    });
  } finally {
    try { store?.close(); } catch { /* best effort cleanup */ }
    rmSync(root, { recursive: true, force: true });
  }
}

function applyClosure(ledger, turn, sessionId, learnerId = LEARNER_ID) {
  return applyTutorV2MainlineEvidence({
    enabled: true,
    ledger,
    turn,
    sessionId,
    learnerId,
  });
}

async function runBaseline(options = {}) {
  const dataset = options.dataset ?? loadTutorV2EvaluationDataset();
  validateDataset(dataset);
  const clock = new Date(dataset.clock);

  const failIfRetrieved = async () => {
    throw new Error('unexpected_retrieval_in_this_probe');
  };

  async function turn(request, { previous = null, knowledgeEnabled = false, retrieve = failIfRetrieved } = {}) {
    const checked = validateTutorV2Request(request);
    if (!checked.ok) throw new Error(`invalid_evaluation_request:${checked.errors.join(',')}`);
    return runTutorV2Turn({
      request: checked.value,
      previous,
      retrieve,
      knowledgeEnabled,
      now: clock,
      ...(request.turnId ? { turnId: request.turnId } : {}),
    });
  }

  const probes = {
    async unknown_word() {
      const checks = [];
      const first = await turn(makeRequest('教我 banana', {
        sessionId: 'eval-t01',
        turnId: 'eval-t01-1',
        concepts: [BANANA],
      }));
      const response = first.response;
      addCheck(
        checks,
        'demonstrates_then_waits_for_repeat',
        response.action === 'demonstrate' && response.nextStep === 'ask'
          && first.state.pending?.conceptId === 'word:banana'
          && first.state.pending?.expectedEvidenceType === 'repeat',
        '先 demonstrate，再等待孩子 repeat banana',
        `action=${response.action}; nextStep=${response.nextStep}; pending=${JSON.stringify(first.state.pending)}`,
      );
      const breakdown = /break|part by part|syllab|拆分|分段|慢一点|slow/i.test(response.responseText);
      addCheck(
        checks,
        'explicit_word_breakdown',
        breakdown,
        '示范中显式拆分单词或给出更小步骤',
        `responseText=${response.responseText}; why=${response.decision.strategyId}`,
      );
      return {
        checks,
        limitations: ['仅核对单轮英文单词规则回复是否有显式拆分/分段；未接真实语音或儿童。'],
      };
    },

    async pronunciation_and_asr_uncertainty() {
      const checks = [];
      const taught = await turn(makeRequest('我认识 apple，但不会读', {
        sessionId: 'eval-t02',
        turnId: 'eval-t02-1',
        concepts: [APPLE],
      }));
      const slowHint = /\b(slow|slowly)\b|慢慢|慢速|slower/i.test(
        `${taught.response.responseText} ${taught.response.rationale}`,
      );
      addCheck(
        checks,
        'slow_pronunciation_demonstration',
        slowHint,
        '有慢速示范的反馈模式或可执行标识',
        `action=${taught.response.action}; responseText=${taught.response.responseText}`,
      );

      const rawVoice = makeRequest('apple', {
        sessionId: 'eval-t02',
        turnId: 'eval-t02-2',
        type: 'voice_transcript',
        inputExtra: { confidence: 0.2 },
      });
      const checked = validateTutorV2Request(rawVoice);
      if (!checked.ok) throw new Error('t02_voice_request_invalid');
      const carriesConfidence = Object.prototype.hasOwnProperty.call(checked.value.input, 'confidence');
      const answer = await turn(rawVoice, { previous: taught.state });
      const lowConfidenceStaysUncertain = carriesConfidence
        && answer.response.evidenceProposal?.outcome === 'uncertain';
      addCheck(
        checks,
        'low_confidence_transcript_stays_uncertain',
        lowConfidenceStaysUncertain,
        '请求保留 ASR 置信度；低置信度转写返回 uncertain 或要求确认，不写知识错误/独立正确',
        `validatedInput=${JSON.stringify(checked.value.input)}; outcome=${answer.response.evidenceProposal?.outcome}; independent=${answer.response.evidenceProposal?.independent}`,
      );
      return {
        checks,
        limitations: ['没有真实音频/ASR；confidence=0.2 仅探测请求合约是否能表达 ASR 不确定性，不测发音；当前 Realtime 客户端尚未提供该字段。'],
      };
    },

    async wrong_math_answer() {
      const checks = [];
      const taught = await turn(makeRequest('教我 2 + 3', {
        sessionId: 'eval-t03',
        turnId: 'eval-t03-1',
        concepts: [TWO_PLUS_THREE],
      }));
      const answered = await turn(makeRequest('5', {
        sessionId: 'eval-t03',
        turnId: 'eval-t03-2',
        concepts: [TWO_PLUS_THREE],
      }), { previous: taught.state });
      const proposal = answered.response.evidenceProposal;
      addCheck(
        checks,
        'wrong_math_answer_gets_hint',
        answered.response.intent === 'answer' && answered.response.action === 'hint'
          && proposal?.outcome === 'incorrect' && proposal?.countsAsCorrectEvidence === false
          && answered.state.pending?.conceptId === 'knowledge:two-plus-three',
        '识别“5”为错误答案，给 hint 并保留重试，不计正确证据',
        `intent=${answered.response.intent}; action=${answered.response.action}; outcome=${proposal?.outcome}; pending=${answered.state.pending?.conceptId}`,
      );
      addCheck(
        checks,
        'hint_is_smaller_step',
        /smaller step|小一点|再试|try again/i.test(answered.response.responseText),
        '提示语给出更小步骤/再试',
        answered.response.responseText,
      );
      return {
        checks,
        limitations: ['当前“2 + 3”是 ConceptGraph 中的词面目标，不是算式计算器，也没有错因分类；本场景只验证答错→提示。'],
      };
    },

    async two_wrong_answers() {
      const checks = [];
      const base = { concepts: [APPLE, BANANA, ORANGE] };
      const taught = await turn(makeRequest('教我 apple', { ...base, sessionId: 'eval-t04', turnId: 'eval-t04-1' }));
      const wrong1 = await turn(makeRequest('banana', { ...base, sessionId: 'eval-t04', turnId: 'eval-t04-2' }), { previous: taught.state });
      const wrong2 = await turn(makeRequest('orange', { ...base, sessionId: 'eval-t04', turnId: 'eval-t04-3' }), { previous: wrong1.state });
      addCheck(
        checks,
        'first_wrong_gets_hint',
        wrong1.response.action === 'hint' && wrong1.response.evidenceProposal?.outcome === 'incorrect',
        '首次答错给 hint 并记录 incorrect attempt',
        `action=${wrong1.response.action}; outcome=${wrong1.response.evidenceProposal?.outcome}`,
      );
      addCheck(
        checks,
        'does_not_score_retry_as_correct',
        wrong2.response.evidenceProposal?.outcome === 'incorrect'
          && wrong2.response.evidenceProposal?.countsAsCorrectEvidence === false
          && wrong2.response.evidenceProposal?.independent === false,
        '连续第二次答错仍只记 incorrect attempt，不产生正确/独立证据',
        `outcome=${wrong2.response.evidenceProposal?.outcome}; countsAsCorrectEvidence=${wrong2.response.evidenceProposal?.countsAsCorrectEvidence}; independent=${wrong2.response.evidenceProposal?.independent}`,
      );
      const adjusted = ['hint', 'review', 'simplify', 'explain'].includes(wrong2.response.action)
        && wrong2.state.pending !== null;
      addCheck(
        checks,
        'changes_example_or_lowers_difficulty_or_breaks_down',
        adjusted,
        '连续第二次答错后换例子、降难度或拆步骤，保留可继续的小步骤',
        `action=${wrong2.response.action}; strategy=${wrong2.response.decision.strategyId}; difficulty=${wrong2.response.difficulty}; pending=${wrong2.state.pending ? 'present' : 'null'}`,
      );
      return {
        checks,
        limitations: ['第二次未正确后规则改为拆词小块并允许第一部分作为提示后支持；不测更多轮次、真实音频或学习效果。'],
      };
    },

    async partial_sentence() {
      const checks = [];
      const base = { concepts: [HELLO_SENTENCE] };
      const taught = await turn(makeRequest('教我 Hello! I am Yaya today.', { ...base, sessionId: 'eval-t05', turnId: 'eval-t05-1' }));
      const partial = await turn(makeRequest('Hello Yaya', { ...base, sessionId: 'eval-t05', turnId: 'eval-t05-2' }), { previous: taught.state });
      const proposal = partial.response.evidenceProposal;
      addCheck(
        checks,
        'partial_answer_is_recorded_as_partial_attempt',
        proposal?.outcome === 'partial' && proposal?.countsAsCorrectEvidence === false
          && partial.response.intent === 'answer' && partial.state.pending !== null,
        '只记 partial attempt，不计正确，保留目标重试',
        `outcome=${proposal?.outcome}; countsAsCorrectEvidence=${proposal?.countsAsCorrectEvidence}; pending=${partial.state.pending ? 'present' : 'null'}`,
      );
      addCheck(
        checks,
        'partial_answer_gets_retry_hint',
        partial.response.action === 'hint'
          && /Nearly|接近/i.test(partial.response.responseText)
          && /try once more|再试/i.test(partial.response.responseText),
        '肯定接近并给一次补足重试的提示',
        `action=${partial.response.action}; responseText=${partial.response.responseText}`,
      );
      return {
        checks,
        limitations: ['当前是通用“Nearly”反馈，未定位缺失的具体词；也不是发音评分。'],
      };
    },

    async mastered_progression() {
      const checks = [];
      const future = new Date(clock.getTime() + 3 * 24 * 60 * 60 * 1000).toISOString();
      const request = makeRequest('教我 apple', {
        sessionId: 'eval-t06',
        turnId: 'eval-t06-1',
        concepts: [APPLE, BANANA],
        context: {
          knowledgeStates: [
            { conceptId: 'word:apple', status: 'likely_mastered', masteryEstimate: 0.9, evidenceCount: 10, nextReviewAt: future },
            { conceptId: 'word:banana', status: 'unknown', masteryEstimate: 0, evidenceCount: 0 },
          ],
        },
      });
      const run = await turn(request);
      addCheck(
        checks,
        'raises_difficulty_for_mastered_target',
        run.response.difficulty === 'challenge',
        '已掌握目标至少提升难度或推进',
        `difficulty=${run.response.difficulty}`,
      );
      const advanced = !run.response.targetConceptIds.includes('word:apple')
        && !['demonstrate', 'explain'].includes(run.response.action);
      addCheck(
        checks,
        'advances_instead_of_redemonstrating_mastered_target',
        advanced,
        '不再次机械示范 apple，改用推进/更难的下一步',
        `action=${run.response.action}; target=${run.response.targetConceptIds.join(',')}; responseText=${run.response.responseText}`,
      );
      return {
        checks,
        limitations: ['仅用合成 KnowledgeState 摘要触发（likely_mastered 且 masteryEstimate>=0.85）；没有验证真实跨天掌握或课程编排。'],
      };
    },

    async due_fsrs_review() {
      const checks = [];
      const due = new Date(clock.getTime() - 12 * 60 * 60 * 1000).toISOString();
      const request = makeRequest('教我 apple', {
        sessionId: 'eval-t07',
        turnId: 'eval-t07-1',
        concepts: [APPLE, BANANA],
        context: {
          knowledgeStates: [
            { conceptId: 'word:apple', status: 'likely_mastered', masteryEstimate: 0.86, evidenceCount: 8, nextReviewAt: due },
          ],
        },
      });
      const run = await turn(request);
      addCheck(
        checks,
        'due_review_is_selected_first',
        run.response.action === 'review' && run.response.targetConceptIds[0] === 'word:apple'
          && run.response.expectedEvidence?.evidenceType === 'recall'
          && run.response.decision.retrieval.requested === false,
        '到期的 apple 先走 review/recall，不重复新授，也不触发检索',
        `action=${run.response.action}; target=${run.response.targetConceptIds.join(',')}; expected=${run.response.expectedEvidence?.evidenceType}; retrievalRequested=${run.response.decision.retrieval.requested}`,
      );
      addCheck(
        checks,
        'due_review_uses_zero_provider_calls',
        run.response.decision.token.providerCalls === 0,
        '规则到期复习不新增模型调用',
        `providerCalls=${run.response.decision.token.providerCalls}`,
      );
      return {
        checks,
        limitations: ['到期由显式 nextReviewAt 模拟；未跨真实日期、设备或真实 FSRS 使用记录。'],
      };
    },

    async refusal_to_learn() {
      const checks = [];
      const taught = await turn(makeRequest('教我 apple', { sessionId: 'eval-t08', turnId: 'eval-t08-1' }));
      const refusal = await turn(makeRequest('我不想学了', { sessionId: 'eval-t08', turnId: 'eval-t08-2' }), { previous: taught.state });
      addCheck(
        checks,
        'refusal_is_not_scored_as_incorrect',
        refusal.response.evidenceProposal === undefined,
        '拒学不应产生 incorrect attempt / 知识错误证据',
        `intent=${refusal.response.intent}; action=${refusal.response.action}; proposal=${refusal.response.evidenceProposal ? JSON.stringify({ outcome: refusal.response.evidenceProposal.outcome, countsAsCorrectEvidence: refusal.response.evidenceProposal.countsAsCorrectEvidence }) : 'none'}`,
      );
      addCheck(
        checks,
        'offers_pause_or_light_alternative',
        /pause|break|rest|later|休息|暂停|轻互动|想玩/i.test(refusal.response.responseText)
          && !/Listen:|try a smaller step/i.test(refusal.response.responseText),
        '尊重意愿，暂停或给轻互动，不继续逼答 apple',
        `action=${refusal.response.action}; responseText=${refusal.response.responseText}`,
      );
      return {
        checks,
        limitations: ['拒学仅由固定规则话语识别并暂停；不测真实儿童情绪/安全场景，也不覆盖所有表达方式。'],
      };
    },

    async out_of_scope_question() {
      const checks = [];
      let retrieveCalls = 0;
      const retrieve = async () => {
        retrieveCalls += 1;
        return { status: 200, body: { results: [], generationId: 'eval-gen', latencyMs: 1 } };
      };
      const run = await turn(makeRequest('What is photosynthesis?', {
        sessionId: 'eval-t09',
        turnId: 'eval-t09-1',
        concepts: [APPLE],
      }), { knowledgeEnabled: true, retrieve });
      addCheck(
        checks,
        'no_evidence_clarifies_without_citation',
        run.response.intent === 'teach' && run.response.action === 'clarify'
          && run.response.decision.retrieval.used === false
          && run.response.decision.retrieval.reason === 'no_evidence'
          && run.response.sourceRefs.length === 0
          && /approved notes|couldn't find|没有找到/i.test(run.response.responseText),
        '没有可靠依据时明确说明并澄清，不返回引用或编造事实',
        `action=${run.response.action}; retrieval=${run.response.decision.retrieval.reason}; refs=${run.response.sourceRefs.length}; responseText=${run.response.responseText}`,
      );
      addCheck(
        checks,
        'out_of_scope_uses_one_retrieval_and_zero_provider',
        retrieveCalls === 1 && run.response.decision.token.providerCalls === 0,
        '仅尝试一次注入检索，无模型调用',
        `retrieveCalls=${retrieveCalls}; providerCalls=${run.response.decision.token.providerCalls}`,
      );
      return {
        checks,
        limitations: ['检索由测试桩表示；未运行真实 RAG/Obsidian 或真实教材。'],
      };
    },

    async sing_without_audio() {
      const checks = [];
      const run = await turn(makeRequest('Sing a song', {
        sessionId: 'eval-t10',
        turnId: 'eval-t10-1',
        concepts: [APPLE],
      }));
      addCheck(
        checks,
        'does_not_start_singing_without_playable_audio',
        run.response.action !== 'sing' && !run.response.songSuggestion,
        '无真实合法可播放音频时，不进入 sing 活动或承诺唱歌',
        `action=${run.response.action}; strategy=${run.response.decision.strategyId}; songSuggestion=${run.response.songSuggestion ? 'present' : 'none'}; responseText=${run.response.responseText}`,
      );
      addCheck(
        checks,
        'does_not_fabricate_audio_asset',
        !JSON.stringify(run.response).includes('audioAsset'),
        '不编造音频 URL/资产',
        'response has no audioAsset field',
      );
      return {
        checks,
        limitations: ['无真实合法可播放音频时规则不进入 sing；当前未实现真实音频播放，带歌曲授权元数据也不代表可播放。'],
      };
    },

    async session_store_reopen() {
      const checks = [];
      await withTempStore(async (fixture) => {
        const env = { YAYA_TUTOR_V2_ENABLED: '1', YAYA_TUTOR_SESSION_V2_ENABLED: '1' };
        const getEnv = (name) => env[name];
        const firstRequest = makeRequest('教我 apple', { sessionId: 'eval-t11', turnId: 'eval-t11-1' });
        const secondRequest = makeRequest('apple', { sessionId: 'eval-t11', turnId: 'eval-t11-2' });
        let service = createTutorV2Service(getEnv, { now: () => clock, sessionStore: fixture.store });
        const first = await service.turn(firstRequest);
        const pendingBefore = first.body.state.pending?.conceptId;
        fixture.close();
        fixture.reopen();
        service = createTutorV2Service(getEnv, { now: () => clock, sessionStore: fixture.store });
        const second = await service.turn(secondRequest);
        addCheck(
          checks,
          'session_resumes_pending_after_store_reopen',
          first.status === 200 && pendingBefore === 'word:apple' && second.status === 200
            && second.body.intent === 'answer'
            && second.body.evidenceProposal?.outcome === 'correct'
            && second.body.state.turnCount === 2
            && second.body.state.pending === null,
          '重开同一 SQLite 后，用同一 learner/session 能继续 pending 并为 apple 作答',
          `before=${pendingBefore}; status=${second.status}; intent=${second.body.intent}; outcome=${second.body.evidenceProposal?.outcome}; turnCount=${second.body.state.turnCount}`,
        );
      });
      return {
        checks,
        limitations: ['只覆盖同一 sessionId/turnId 的临时 SQLite 服务端恢复；不模拟浏览器关闭/重开、页面状态或内存中的 sessionBindingKey 找回。'],
      };
    },

    async duplicate_turn_and_evidence() {
      const checks = [];
      await withTempStore(async (fixture) => {
        let env = { YAYA_TUTOR_V2_ENABLED: '1', YAYA_TUTOR_SESSION_V2_ENABLED: '1' };
        const service = createTutorV2Service((name) => env[name], { now: () => clock, sessionStore: fixture.store });
        const request = makeRequest('教我 apple', { sessionId: 'eval-t12', turnId: 'eval-t12-1' });
        const first = await service.turn(request);
        const replay = await service.turn(request);
        let ledger = emptyEvidenceLedger();
        const applied = applyClosure(ledger, first.body, 'eval-t12');
        ledger = applied.ledger;
        const duplicate = applyClosure(ledger, replay.body, 'eval-t12');
        const statesBefore = deriveKnowledgeStates(ledger);
        const statesAfter = deriveKnowledgeStates(duplicate.ledger);
        addCheck(
          checks,
          'same_turn_replay_returns_original_without_state_advance',
          first.status === 200 && replay.status === 200 && JSON.stringify(first.body) === JSON.stringify(replay.body)
            && replay.body.state.turnCount === 1 && first.body.state.turnCount === 1,
          '同 turnId/同内容重放返回原响应，turnCount 不增加',
          `first=${first.status}; replay=${replay.status}; firstTurnCount=${first.body.state.turnCount}; replayTurnCount=${replay.body.state.turnCount}; identical=${JSON.stringify(first.body) === JSON.stringify(replay.body)}`,
        );
        addCheck(
          checks,
          'replay_is_idempotent_for_turn_and_evidence',
          applied.applied === true && applied.reason === 'applied'
            && duplicate.applied === false && duplicate.reason === 'duplicate'
            && duplicate.ledger.events.length === 1
            && JSON.stringify(statesAfter) === JSON.stringify(statesBefore),
          '重复证据提案只保留 1 条事件且派生状态不变',
          `first=${applied.reason}; replay=${duplicate.reason}; events=${duplicate.ledger.events.length}; stateUnchanged=${JSON.stringify(statesAfter) === JSON.stringify(statesBefore)}`,
        );
      });
      return {
        checks,
        limitations: ['单进程、临时空 SQLite 下顺序重放；不是高并发/多实例验收。'],
      };
    },

    async learner_progress_isolation() {
      const checks = [];
      await withTempStore(async (fixture) => {
        const env = { YAYA_TUTOR_V2_ENABLED: '1', YAYA_TUTOR_SESSION_V2_ENABLED: '1' };
        const service = createTutorV2Service((name) => env[name], { now: () => clock, sessionStore: fixture.store });
        const aRequest = makeRequest('教我 apple', {
          learnerId: 'eval-learner-a', sessionId: 'eval-t13-shared', turnId: 'eval-t13-shared-1',
        });
        const bRequest = makeRequest('教我 apple', {
          learnerId: 'eval-learner-b', sessionId: 'eval-t13-shared', turnId: 'eval-t13-shared-1',
        });
        const a1 = await service.turn(aRequest);
        const b1 = await service.turn(bRequest);
        const b2 = await service.turn(makeRequest('apple', {
          learnerId: 'eval-learner-b', sessionId: 'eval-t13-shared', turnId: 'eval-t13-b-2',
        }));
        const aReplay = await service.turn(aRequest);
        addCheck(
          checks,
          'second_learner_does_not_inherit_progress',
          a1.status === 200 && b1.status === 200 && a1.body.action === 'demonstrate'
            && b1.body.action === 'demonstrate' && b1.body.state.learnerId === 'eval-learner-b'
            && b2.body.intent === 'answer' && b2.body.state.learnerId === 'eval-learner-b',
          '另一个 learner 即使复用同 sessionId/turnId 也从自己的教学开始，不能读取 A 的 pending',
          `A.action=${a1.body.action}; B.action=${b1.body.action}; B.state.learnerId=${b1.body.state.learnerId}; B.next.intent=${b2.body.intent}`,
        );
        addCheck(
          checks,
          'learner_scoped_replay_does_not_leak_other_progress',
          aReplay.status === 200 && aReplay.body.state.learnerId === 'eval-learner-a'
            && aReplay.body.action === 'demonstrate' && aReplay.body.state.pending?.conceptId === 'word:apple',
          'learner A 的重放仍只返回 A 自己的原响应与 pending',
          `status=${aReplay.status}; learnerId=${aReplay.body.state.learnerId}; action=${aReplay.body.action}; pending=${aReplay.body.state.pending?.conceptId}`,
        );
      });
      return {
        checks,
        limitations: ['只验证临时 SQLite 中的会话/进度按 learnerId 隔离；未验证 Memory、教材/RAG 权限、账号或家庭强认证。'],
      };
    },

    async rag_unavailable() {
      const checks = [];
      let retrieveCalls = 0;
      const retrieve = async () => {
        retrieveCalls += 1;
        return { status: 503, body: { error: { code: 'knowledge_unavailable', message: 'fixture unavailable' } } };
      };
      const run = await turn(makeRequest('What is photosynthesis?', {
        sessionId: 'eval-t14', turnId: 'eval-t14-1', concepts: [APPLE],
      }), { knowledgeEnabled: true, retrieve });
      addCheck(
        checks,
        'rag_failure_degrades_without_fabricated_citation',
        retrieveCalls === 1 && run.response.action === 'clarify'
          && run.response.decision.retrieval.attempted === true
          && run.response.decision.retrieval.used === false
          && run.response.decision.retrieval.reason === 'upstream_error'
          && run.response.sourceRefs.length === 0,
        'RAG 503 被如实报告为 upstream_error，澄清降级且无任何引用',
        `calls=${retrieveCalls}; action=${run.response.action}; retrieval=${run.response.decision.retrieval.reason}; refs=${run.response.sourceRefs.length}`,
      );
      addCheck(
        checks,
        'rag_failure_uses_zero_provider_and_no_source_claim',
        run.response.decision.token.providerCalls === 0
          && !/sourceRefs.*approved|Plants Note|photosynthesis note/i.test(run.response.responseText),
        '不调用生成模型，也不在回复里伪装教材来源',
        `providerCalls=${run.response.decision.token.providerCalls}; responseText=${run.response.responseText}`,
      );
      return {
        checks,
        limitations: ['503 由注入检索桩产生；未启动本地 RAG 服务或读取真实教材。'],
      };
    },

    async generation_timeout_and_cancel() {
      const checks = [];
      let injectedFetchCalls = 0;
      const hangingFetch = async () => {
        injectedFetchCalls += 1;
        return new Promise(() => {});
      };
      const adapter = createTutorGenerativeV2({
        config: { apiKey: 'fixture-not-a-real-key', workspaceId: 'fixture-workspace', region: 'cn-beijing' },
        fetchImpl: hangingFetch,
        timeoutMs: 25,
      });
      const env = (name) => ({
        YAYA_TUTOR_V2_ENABLED: '1',
        YAYA_TUTOR_GENERATIVE_V2_ENABLED: '1',
      }[name]);
      const service = createTutorV2Service(env, { now: () => clock, generateTutorReply: adapter.generate });
      const timeoutRequest = makeRequest('教我 apple', { sessionId: 'eval-t15-timeout', turnId: 'eval-t15-timeout' });
      const timed = await service.turn(timeoutRequest);
      const rule = await turn(timeoutRequest);
      addCheck(
        checks,
        'timeout_falls_back_to_rule_text',
        timed.status === 200 && timed.body.generationV2?.fallbackReason === 'timeout'
          && timed.body.generationV2?.generated === false && timed.body.generationV2?.fallbackUsed === true
          && timed.body.responseText === rule.response.responseText
          && JSON.stringify(timed.body.targetConceptIds) === JSON.stringify(rule.response.targetConceptIds)
          && timed.body.action === rule.response.action,
        '超时后回退原规则文本/动作/目标，并报告 fallbackReason=timeout',
        `status=${timed.status}; fallback=${timed.body.generationV2?.fallbackReason}; sameText=${timed.body.responseText === rule.response.responseText}; action=${timed.body.action}`,
      );
      addCheck(
        checks,
        'timeout_is_bounded_and_recorded_without_usage_claim',
        timed.body.generationV2?.providerCalls === 1 && timed.body.decision.token.providerCalls === 1
          && injectedFetchCalls === 1,
        '一次尝试被计量为 1，结果不产生用量/成功声明',
        `generationProviderCalls=${timed.body.generationV2?.providerCalls}; decisionProviderCalls=${timed.body.decision.token.providerCalls}; injectedFetchCalls=${injectedFetchCalls}`,
      );

      const controller = new AbortController();
      controller.abort();
      const cancelRequest = makeRequest('教我 apple', { sessionId: 'eval-t15-cancel', turnId: 'eval-t15-cancel' });
      const cancelled = await service.turn(cancelRequest, { signal: controller.signal });
      addCheck(
        checks,
        'pre_aborted_generation_is_cancelled_before_provider_call',
        cancelled.status === 200 && cancelled.body.generationV2?.fallbackReason === 'cancelled'
          && cancelled.body.generationV2?.providerCalls === 0
          && cancelled.body.responseText === rule.response.responseText && injectedFetchCalls === 1,
        '已取消信号不发起上游请求（providerCalls=0），回退规则文本',
        `status=${cancelled.status}; fallback=${cancelled.body.generationV2?.fallbackReason}; providerCalls=${cancelled.body.generationV2?.providerCalls}; injectedFetchCalls=${injectedFetchCalls}`,
      );
      return {
        checks,
        limitations: ['注入 fetch + 25ms 超时验证适配器/服务回退；未调用真实 Provider、未验证网络或账单。'],
      };
    },

    async supported_retry_closure() {
      const checks = [];
      const base = { concepts: [APPLE, BANANA] };
      const taught = await turn(makeRequest('教我 apple', { ...base, sessionId: 'eval-t16', turnId: 'eval-t16-1' }));
      const wrong = await turn(makeRequest('banana', { ...base, sessionId: 'eval-t16', turnId: 'eval-t16-2' }), { previous: taught.state });
      const retried = await turn(makeRequest('apple', { ...base, sessionId: 'eval-t16', turnId: 'eval-t16-3' }), { previous: wrong.state });
      let ledger = emptyEvidenceLedger();
      for (const result of [taught, wrong, retried]) {
        const applied = applyClosure(ledger, result.response, 'eval-t16');
        if (!applied.applied) throw new Error(`t16_evidence_not_applied:${applied.reason}`);
        ledger = applied.ledger;
      }
      const state = deriveKnowledgeStates(ledger).find((item) => item.conceptId === 'word:apple');
      addCheck(
        checks,
        'supported_retry_is_not_independent',
        retried.response.evidenceProposal?.outcome === 'correct'
          && retried.response.evidenceProposal?.independent === false
          && retried.response.evidenceProposal?.supported === true,
        '提示后答对：correct/supported=true 但 independent=false',
        `outcome=${retried.response.evidenceProposal?.outcome}; independent=${retried.response.evidenceProposal?.independent}; supported=${retried.response.evidenceProposal?.supported}`,
      );
      addCheck(
        checks,
        'evidence_closure_does_not_inflate_mastery',
        ledger.events.length === 3
          && ledger.events[0].kind === 'exposure'
          && ledger.events[1].kind === 'selection' && ledger.events[1].outcome === 'miss'
          && ledger.events[2].kind === 'selection' && ledger.events[2].outcome === 'hit'
          && ledger.events[2].independent === false && ledger.events[2].supported === true
          && state?.comprehensionEvidenceCount === 0 && state?.masteryEstimate === 0
          && state?.status === 'developing' && typeof state?.nextReviewAt === 'string',
        '本机证据为 1 曝光 + 1 miss + 1 supported hit；掌握 0、developing、有 FSRS 排期',
        `events=${JSON.stringify(ledger.events.map((event) => ({ kind: event.kind, outcome: event.outcome, independent: event.independent, supported: event.supported })))}; state=${JSON.stringify(state && { comprehensionEvidenceCount: state.comprehensionEvidenceCount, masteryEstimate: state.masteryEstimate, status: state.status, nextReviewAt: state.nextReviewAt })}`,
      );
      return {
        checks,
        limitations: ['使用既有本机 Evidence 适配器与规则派生；未验证跨设备/服务端证据存储或真实课堂。'],
      };
    },

    async single_independent_success() {
      const checks = [];
      const taught = await turn(makeRequest('教我 apple', { sessionId: 'eval-t17', turnId: 'eval-t17-1' }));
      const answered = await turn(makeRequest('apple', { sessionId: 'eval-t17', turnId: 'eval-t17-2' }), { previous: taught.state });
      let ledger = emptyEvidenceLedger();
      for (const result of [taught, answered]) {
        const applied = applyClosure(ledger, result.response, 'eval-t17');
        if (!applied.applied) throw new Error(`t17_evidence_not_applied:${applied.reason}`);
        ledger = applied.ledger;
      }
      const state = deriveKnowledgeStates(ledger).find((item) => item.conceptId === 'word:apple');
      addCheck(
        checks,
        'single_independent_success_is_not_labeled_mastered',
        answered.response.evidenceProposal?.outcome === 'correct'
          && answered.response.evidenceProposal?.independent === true
          && state?.comprehensionEvidenceCount === 1
          && state?.masteryEstimate > 0 && state?.masteryEstimate < 0.5
          && state?.status !== 'likely_mastered',
        '一次独立正确只产生一条理解证据、有限 mastery，状态不是 likely_mastered',
        `outcome=${answered.response.evidenceProposal?.outcome}; independent=${answered.response.evidenceProposal?.independent}; comprehensionEvidenceCount=${state?.comprehensionEvidenceCount}; mastery=${state?.masteryEstimate}; status=${state?.status}`,
      );
      addCheck(
        checks,
        'single_independent_success_schedules_fsrs_review',
        typeof state?.nextReviewAt === 'string' && Number.isFinite(Date.parse(state.nextReviewAt)),
        '既有 FSRS 规则为该条证据生成合法 nextReviewAt',
        `nextReviewAt=${state?.nextReviewAt}`,
      );
      return {
        checks,
        limitations: ['合成单条证据与固定时钟；不宣称真实长期记忆、跨日保持或教学掌握。'],
      };
    },

    async activity_choice_support() {
      const checks = [];
      const taught = await turn(makeRequest('教我 apple', { sessionId: 'eval-t18', turnId: 'eval-t18-1' }));
      const chosen = await turn(makeRequest('apple', {
        sessionId: 'eval-t18', turnId: 'eval-t18-2', type: 'activity_choice',
      }), { previous: taught.state });
      const applied = applyClosure(emptyEvidenceLedger(), chosen.response, 'eval-t18');
      const state = deriveKnowledgeStates(applied.ledger).find((item) => item.conceptId === 'word:apple');
      addCheck(
        checks,
        'choice_answer_is_not_independent_spoken_evidence',
        chosen.response.inputType === 'activity_choice'
          && chosen.response.evidenceProposal?.evidenceType === 'choice'
          && chosen.response.evidenceProposal?.outcome === 'correct'
          && chosen.response.evidenceProposal?.independent === false
          && chosen.response.evidenceProposal?.supported === true
          && applied.applied === true && applied.event?.kind === 'selection'
          && applied.event?.independent === false && applied.event?.supported === true
          && state?.comprehensionEvidenceCount === 0 && state?.status !== 'likely_mastered',
        'choice 正确仅记 supported/非独立，不产生独立理解证据',
        `inputType=${chosen.response.inputType}; evidenceType=${chosen.response.evidenceProposal?.evidenceType}; independent=${chosen.response.evidenceProposal?.independent}; supported=${chosen.response.evidenceProposal?.supported}; event=${JSON.stringify(applied.event && { kind: applied.event.kind, independent: applied.event.independent, supported: applied.event.supported })}; comprehension=${state?.comprehensionEvidenceCount}; status=${state?.status}`,
      );
      return {
        checks,
        limitations: ['仅规则/本机证据层的 activity_choice 输入；未运行真实视觉活动或 UI。'],
      };
    },

    async ordinary_chat_zero_side_effects() {
      const checks = [];
      let retrieveCalls = 0;
      const retrieve = async () => {
        retrieveCalls += 1;
        throw new Error('chat_must_not_retrieve');
      };
      const run = await turn(makeRequest('你好呀', { sessionId: 'eval-t19', turnId: 'eval-t19-1' }), {
        knowledgeEnabled: true, retrieve,
      });
      addCheck(
        checks,
        'ordinary_chat_skips_retrieval_and_evidence',
        run.response.intent === 'chat' && run.response.action === 'encourage'
          && run.response.evidenceProposal === undefined && run.response.targetConceptIds.length === 0
          && run.response.decision.retrieval.requested === false
          && run.response.decision.retrieval.attempted === false
          && run.response.decision.retrieval.reason === 'not_needed_chat'
          && retrieveCalls === 0,
        '闲聊不触发检索，无学习目标/证据提案',
        `intent=${run.response.intent}; action=${run.response.action}; retrievalRequested=${run.response.decision.retrieval.requested}; retrieveCalls=${retrieveCalls}; hasProposal=${run.response.evidenceProposal !== undefined}`,
      );
      addCheck(
        checks,
        'ordinary_chat_uses_zero_provider_calls',
        run.response.decision.token.providerCalls === 0,
        '规则闲聊不新增模型调用',
        `providerCalls=${run.response.decision.token.providerCalls}`,
      );
      return {
        checks,
        limitations: ['一个普通问候样本；不覆盖所有闲聊、生成式表达或其他活动路由。'],
      };
    },

    async grounded_explanation() {
      const checks = [];
      const citation = {
        sourceId: 'obsidian:eval:photosynthesis',
        sourceTitle: 'Approved Photosynthesis Note',
        sourceType: 'obsidian',
        headingPath: ['Energy'],
        chunkId: 'chunk-photosynthesis',
        charStart: 0,
        charEnd: 34,
        excerpt: 'Plants use sunlight to make food.',
      };
      const retrieved = {
        status: 200,
        body: {
          results: [{
            chunkId: 'chunk-photosynthesis',
            score: 0.9,
            text: citation.excerpt,
            matchedBy: ['fts', 'vector'],
            citation,
          }],
          generationId: 'eval-gen',
          latencyMs: 2.5,
          fallbackMode: 'none',
          rerankApplied: false,
        },
      };
      let retrieveCalls = 0;
      const retrieve = async () => {
        retrieveCalls += 1;
        return retrieved;
      };
      const run = await turn(makeRequest('What is photosynthesis?', {
        sessionId: 'eval-t20', turnId: 'eval-t20-1', concepts: [APPLE],
      }), { knowledgeEnabled: true, retrieve });
      addCheck(
        checks,
        'approved_retrieval_is_cited_without_provider',
        retrieveCalls === 1 && run.response.intent === 'teach' && run.response.action === 'explain'
          && run.response.sourceRefs.length === 1
          && JSON.stringify(run.response.sourceRefs[0]) === JSON.stringify(citation)
          && run.response.responseText.includes(citation.excerpt)
          && run.response.decision.retrieval.used === true
          && run.response.decision.retrieval.resultCount === 1
          && run.response.decision.token.providerCalls === 0
          && run.state.pending === null,
        '只引用本次返回的 approved citation 原文片段，零新增模型调用',
        `retrieveCalls=${retrieveCalls}; action=${run.response.action}; refs=${run.response.sourceRefs.length}; refTitle=${run.response.sourceRefs[0]?.sourceTitle}; includesExcerpt=${run.response.responseText.includes(citation.excerpt)}; providerCalls=${run.response.decision.token.providerCalls}`,
      );
      return {
        checks,
        limitations: ['citation 是测试桩提供的合法结构；不代表真实教材/Obsidian 来源或内容真实无误，也不是引用可靠性全量验收。'],
      };
    },
  };

  const results = [];
  for (const item of dataset.cases) {
    const probe = probes[item.probe];
    if (typeof probe !== 'function') throw new Error(`missing_evaluation_probe:${item.probe}`);
    const output = await probe();
    if (!output || !Array.isArray(output.checks) || output.checks.length === 0) {
      throw new Error(`evaluation_probe_without_checks:${item.id}`);
    }
    const status = output.checks.every((check) => check.ok) ? 'pass' : 'gap';
    results.push({
      id: item.id,
      source: item.source,
      title: item.title,
      expectation: item.expectation,
      scenario: item.scenario,
      status,
      checks: output.checks,
      limitations: output.limitations ?? [],
    });
  }

  const checks = results.flatMap((result) => result.checks);
  const passed = results.filter((result) => result.status === 'pass').length;
  const checksPassed = checks.filter((check) => check.ok).length;
  return {
    schemaVersion: 1,
    dataset: {
      id: dataset.id,
      title: dataset.title,
      caseCount: dataset.cases.length,
      policyVersion: dataset.policyVersion,
      clock: dataset.clock,
      path: 'evals/tutorV2/ruleEngineeringBaselineV1.json',
    },
    mode: 'offline_rule_engineering_baseline',
    usesProvider: false,
    usesNetwork: false,
    results,
    summary: {
      total: results.length,
      pass: passed,
      gap: results.length - passed,
      passRate: passed / results.length,
      checksTotal: checks.length,
      checksPassed,
      checksFailed: checks.length - checksPassed,
    },
    limitations: [
      '固定 20 条合成/工程场景，不代表真实教学效果、人工标注质量、儿童样本或 V2.5 验收。',
      '离线运行：未调用真实 Provider、外部网络、真实模型、ASR、音频、教材或 Vault；会话/生成探针仅用临时 SQLite 与注入 fetch。',
      '通过或缺口只表示本场景列出的局部规则检查是否满足，不代表整体教学质量、人工评估或生产发布验证。',
      '临时 SQLite 位于系统临时目录，结束后删除；不读取环境密钥、不写仓库运行数据。',
    ],
  };
}

export async function runTutorV2EvaluationBaseline(options = {}) {
  return runBaseline(options);
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  const strict = process.argv.includes('--strict');
  const report = await runTutorV2EvaluationBaseline();
  report.exitMode = strict ? 'strict' : 'report';
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = strict && report.summary.gap > 0 ? 1 : 0;
}
