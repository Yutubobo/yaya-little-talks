import { useState, type FormEvent } from 'react';
import { FlaskConical, Send } from 'lucide-react';
import type { TutorV2TurnResponse, TutorV2Intent } from '../../shared/tutorV2.ts';

export interface TutorV2PanelProps {
  sessionId: string;
  turn: TutorV2TurnResponse | null;
  busy: boolean;
  error: string;
  onSendText: (text: string) => void | Promise<void>;
  onSendActivityChoice?: (text: string) => void | Promise<void>;
  onSendNarrativeChoice?: (choiceId: string) => void | Promise<void>;
  onNewSession: () => void;
  evidenceClosureEnabled?: boolean;
  evidenceClosure?: { turnId: string; applied: boolean; reason: string } | null;
  bindingNotice?: string;
  onRotateBinding?: () => void | Promise<void>;
  onRevokeBinding?: () => void | Promise<void>;
}

const INTENT_LABEL: Record<TutorV2Intent, string> = {
  chat: '闲聊',
  teach: '教学',
  practice: '练习',
  review: '复习',
  clarify: '澄清',
  answer: '回应评估',
};

const ACTION_LABEL: Record<string, string> = {
  explain: '讲解',
  ask: '提问',
  demonstrate: '示范',
  hint: '提示',
  practice: '练习',
  roleplay: '角色扮演',
  story: '故事',
  sing: '歌曲',
  review: '复习',
  encourage: '鼓励',
  clarify: '澄清',
};

function evidenceLabel(turn: TutorV2TurnResponse): string {
  const proposal = turn.evidenceProposal;
  if (!proposal) return '无（本轮没有新的学习证据提案）';
  if (proposal.kind === 'exposure') {
    return `仅曝光 · ${proposal.evidenceType} · 不计作正确证据`;
  }
  return `尝试 · ${proposal.outcome} · 置信 ${proposal.confidence.toFixed(2)} · ${proposal.countsAsCorrectEvidence ? (proposal.independent ? '独立正确证据' : '提示后支持证据') : '不计正确证据'}`;
}

const MEMORY_REASON_LABEL: Record<string, string> = {
  ok: '已按相关度召回',
  no_match: '没有相关记忆，不注入',
  memory_disabled: '长期记忆未开启',
  disabled_by_context: '本轮显式关闭',
  not_needed_turn: '本轮教学不需要注入',
  all_types_disabled: '所有记忆类型已关闭',
  no_evidence: '本轮没有学习证据提案',
  upstream_error: '长期记忆暂不可用，已降级',
};

const ANSWER_VERDICT_LABEL: Record<string, string> = {
  correct: '正确',
  partially_correct: '部分正确',
  incorrect: '不正确',
  uncertain: '不确定（再确认）',
  opt_out: '暂停/换活动意愿（不是答案）',
};

const ANSWER_SOURCE_LABEL: Record<string, string> = {
  deterministic_rule: '确定性规则',
  model_fallback: '模型兜底复核',
};

const ANSWER_FEEDBACK_LABEL: Record<string, string> = {
  praise: '肯定',
  hint: '提示',
  demonstrate: '示范',
  simplify: '简化',
  change_example: '换例子',
  retry: '再试一次',
  pause: '温和暂停',
  review: '后续复习',
};

const DIFFICULTY_LABEL: Record<string, string> = {
  easy: '简单',
  normal: '适中',
  challenge: '挑战',
};

const STRATEGY_ERROR_LABEL: Record<string, string> = {
  not_an_answer: '本轮没有可评估回答',
  exposure_only: '只有讲解/示范曝光',
  correct_independent: '独立正确（仍只是证据提案）',
  correct_supported: '提示后正确（非独立）',
  partial_response: '回答部分匹配',
  incorrect_response: '回答未匹配目标',
  no_response: '没有可评估的回应',
  repeated_incorrect: '连续两轮未正确',
};

const STRATEGY_NEXT_LABEL: Record<string, string> = {
  maintain: '保持现有支架',
  exposure_continue: '继续示范/曝光，不升级难度',
  scaffold_down: '建议降一级支架',
  supported_retry: '支架后稍后重试，不视为独立掌握',
  no_answer_wait: '缩短要求并温和等待',
  gentle_pause: '温和收束并保留尝试记录',
  independent_extension: '可待后续规则再评估拓展，不自动升难度',
};

const STRATEGY_EXECUTION_CHANGE_LABEL: Record<string, string> = {
  difficulty: '调整难度',
  action: '调整动作',
  template: '调整提示文本',
  supported_retry: '安排支持性重试',
};

const SONG_LANGUAGE_LABEL: Record<string, string> = {
  en: '英文',
  zh: '中文',
  mixed: '中英混合',
};

const GENERATION_FALLBACK_LABEL: Record<string, string> = {
  not_applicable: '本轮不是可改写的教学示范/讲解，保留规则文案',
  not_configured: '未配置或未注入生成 Provider，保留规则文案',
  cancelled: '请求已取消，保留规则文案',
  timeout: '模型超时，保留规则文案',
  upstream_error: '上游失败，保留规则文案',
  invalid_output: '模型输出未通过校验，保留规则文案',
};

const EVIDENCE_CLOSURE_REASON_LABEL: Record<string, string> = {
  duplicate: '重复提案，已幂等跳过（不新增证据）',
  unsupported_concept: '该概念没有对应的现有 Evidence 类型，未写入',
  invalid_proposal: '证据提案不完整或不受支持，未写入',
  uncertain_not_recorded: '转写置信度低，未作为学习证据写入（请孩子再说一次）',
  session_mismatch: '回合与当前 learner/session 不匹配，未写入',
  no_proposal: '本回合没有学习证据提案',
  disabled: '规则证据闭环未开启',
  error: '写入失败，已忽略，不影响本轮回复',
};

export function TutorV2Panel({
  sessionId,
  turn,
  busy,
  error,
  onSendText,
  onSendActivityChoice,
  onSendNarrativeChoice,
  onNewSession,
  evidenceClosureEnabled = false,
  evidenceClosure = null,
  bindingNotice = '',
  onRotateBinding,
  onRevokeBinding,
}: TutorV2PanelProps) {
  const [text, setText] = useState('');
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const value = text.trim();
    if (!value || busy) return;
    setText('');
    void onSendText(value);
  };
  return (
    <section className="settings-section tutor-v2-section" aria-label="Tutor Orchestrator 2.0 教学演练" data-testid="tutor-v2-panel">
      <div className="setting-title-row">
        <div>
          <h3>Tutor Orchestrator 2.0（影子模式）</h3>
          <p>规则优先；默认零额外生成模型。只有显式开启 Phase 1A 生成式回应开关的受控演练回合，才可能调用一次受预算/校验的文本生成，失败回退规则文案。实时语音转写与本面板文字共用同一个 V2 会话状态，用来观察结构化 action 与下步理由；实时文字主入口是否走 V2 由独立默认关闭的 Phase 1C 开关决定（失败自动回退 V1）。{evidenceClosureEnabled ? <strong>Phase 1D 已开启：仅真实主入口回合的规则证据提案会幂等写入本机 LearningEvidence，不直接写 Mastery/FSRS</strong> : <strong>不自动修改 LearningEvidence/Mastery</strong>}。</p>
        </div>
        <div className="tutor-v2-session-actions">
          {onRotateBinding && (
            <button type="button" className="preview-button" onClick={() => { void onRotateBinding(); }} disabled={busy}>
              轮换密钥
            </button>
          )}
          {onRevokeBinding && (
            <button type="button" className="preview-button" onClick={() => { void onRevokeBinding(); }} disabled={busy}>
              撤销并新会话
            </button>
          )}
          <button type="button" className="preview-button tutor-v2-reset" onClick={onNewSession} disabled={busy}>新会话</button>
        </div>
      </div>

      <div className="tutor-v2-session-row">
        <span>当前 V2 会话</span>
        <code data-testid="tutor-v2-session">{sessionId}</code>
        {turn && <small>第 {turn.state.turnCount} 轮 · 最近输入 {turn.inputType === 'voice_transcript' ? '语音转写' : turn.inputType === 'activity_choice' ? '视觉选择' : turn.inputType === 'narrative_choice' ? '叙事选择' : '文字'}</small>}
      </div>

      {error && <div className="obsidian-error" role="alert">{error}</div>}
      {bindingNotice && <div className="tutor-v2-binding-notice" role="status">{bindingNotice}</div>}

      {turn ? (
        <div className="tutor-v2-result" data-testid="tutor-v2-result">
          <div className="tutor-v2-result-head">
            <strong>{ACTION_LABEL[turn.action] || turn.action} · {INTENT_LABEL[turn.intent] || turn.intent}</strong>
            <span>阶段 {turn.state.phase} · {turn.difficulty} · {turn.decision.strategyId}</span>
          </div>
          <p className="tutor-v2-response">{turn.responseText}</p>
          {turn.translation && <p className="tutor-v2-translation">{turn.translation}</p>}
          {evidenceClosureEnabled && evidenceClosure?.turnId === turn.turnId && (
            <div className="tutor-v2-evidence-closure" data-testid="tutor-v2-evidence-closure">
              <strong>Phase 1D 规则证据闭环（仅真实主入口回合）</strong>
              <p>
                {evidenceClosure.applied
                  ? '已写入本机 LearningEvidence；Mastery/FSRS 仍由既有规则从证据账本重新派生。'
                  : `未写入本机 LearningEvidence：${EVIDENCE_CLOSURE_REASON_LABEL[evidenceClosure.reason] || evidenceClosure.reason}`}
              </p>
              <small>只复用规则 Evaluator 的 evidenceProposal 与既有证据适配器：不直接写 mastery，不新增模型调用；曝光仍是曝光，提示后正确不追认为独立；同一提案 ID 的重复/重放不新增证据。本面板文字演练不自动落账。</small>
            </div>
          )}
          {turn.generationV2 && (
            <div className="tutor-v2-generation" data-testid="tutor-v2-generation">
              <strong>Phase 1A 生成式文本（仅改写表达）</strong>
              <p>
                {turn.generationV2.mode === 'model'
                  ? `模型 ${turn.generationV2.model} 已生成回应；`
                  : `规则模板回退：${GENERATION_FALLBACK_LABEL[turn.generationV2.fallbackReason || ''] || turn.generationV2.fallbackReason || '保留规则文案'}；`}
                provider 调用 {turn.generationV2.providerCalls}
              </p>
              <small>规则 Planner 已决定动作/目标/难度/期望证据；生成层只改 responseText/translation，不改变动作/难度/目标/证据提案，不写 LearningEvidence/Mastery，不保存额外原话；失败、超时或取消自动回退规则文案。</small>
            </div>
          )}
          {turn.readAloudV2 && (
            <div className="tutor-v2-read-aloud" data-testid="tutor-v2-read-aloud">
              <strong>跟读文字反馈（不是发音评分）</strong>
              <p>{turn.readAloudV2.label}</p>
              <p>{turn.readAloudV2.message}</p>
              <small>仅根据本轮语音转写与目标文字重合：不评分发音/音素/声调，不回显或保存原始转写/音频，不写 LearningEvidence/Mastery，不调用模型（provider 调用 {turn.readAloudV2.providerCalls}）。</small>
            </div>
          )}
          {turn.activityV2 && (
            <div className="tutor-v2-activity" data-testid="tutor-v2-activity">
              <strong>视觉选择活动（文字 + emoji + 自绘图像）</strong>
              <p>{turn.activityV2.prompt}</p>
              <div className="tutor-v2-activity-options" role="group" aria-label="选择答案">
                {turn.activityV2.options.map((option) => (
                  <button
                    key={option.optionId}
                    type="button"
                    className="preview-button"
                    data-testid={`tutor-v2-activity-option-${option.optionId}`}
                    disabled={busy}
                    onClick={() => { void (onSendActivityChoice ?? onSendText)(option.label); }}
                  >
                    {option.imagePath && (
                      <img className="tutor-v2-activity-image" src={option.imagePath} alt="" aria-hidden="true" />
                    )}
                    <span aria-hidden="true">{option.visual}</span> {option.label}
                  </button>
                ))}
              </div>
              <small>点选只作为 choice 尝试提案，不按独立口语重复计，不写 LearningEvidence/Mastery；无音频、无模型调用（provider 调用 {turn.activityV2.providerCalls}）。</small>
            </div>
          )}
          {turn.narrativeV2 && (
            <div className="tutor-v2-narrative" data-testid="tutor-v2-narrative">
              <strong>{turn.narrativeV2.kind === 'story' ? '原创故事' : '情景角色扮演'} · {turn.narrativeV2.title}</strong>
              <small>第 {turn.narrativeV2.stepNumber}/{turn.narrativeV2.totalSteps} 步 · 内置原创分支剧本</small>
              {turn.narrativeV2.choices.length > 0 ? (
                <div className="tutor-v2-activity-options" role="group" aria-label="故事选择">
                  {turn.narrativeV2.choices.map((choice) => (
                    <button
                      key={choice.choiceId}
                      type="button"
                      className="preview-button"
                      data-testid={`tutor-v2-narrative-choice-${choice.choiceId}`}
                      disabled={busy}
                      onClick={() => {
                        if (onSendNarrativeChoice) void onSendNarrativeChoice(choice.choiceId);
                        else void onSendText(choice.label);
                      }}
                    >
                      <span>{choice.label}</span> <small>{choice.translation}</small>
                    </button>
                  ))}
                </div>
              ) : (
                <p className="tutor-v2-narrative-end">这个情景结束啦，可以重新说“讲故事”或“角色扮演”再体验。</p>
              )}
              <small>点选只推进同一 V2 叙事状态：不调用模型、不保存儿童原话/音视频、不写 LearningEvidence/Mastery（provider 调用 {turn.narrativeV2.providerCalls}）。</small>
            </div>
          )}
          {turn.songSuggestion && (
            <div className="tutor-v2-song" data-testid="tutor-v2-song">
              <strong>原创歌曲授权元数据（无音频播放）</strong>
              <dl className="tutor-v2-song-facts">
                <div><dt>歌曲</dt><dd>{turn.songSuggestion.title}（{turn.songSuggestion.id}）</dd></div>
                <div><dt>语言 / 主题</dt><dd>{SONG_LANGUAGE_LABEL[turn.songSuggestion.language] || turn.songSuggestion.language} · {turn.songSuggestion.theme}</dd></div>
                <div><dt>授权</dt><dd>{turn.songSuggestion.license.type} · {turn.songSuggestion.license.rightsHolder} · {turn.songSuggestion.license.id} · 来源 {turn.songSuggestion.license.sourceRef}</dd></div>
                <div><dt>边界</dt><dd>audioPlayback:false · lyricsIncluded:false · providerCalls:0 · notMastery:true</dd></div>
              </dl>
              <small>仅展示项目自编原创条目与授权台账；未提供/授权音频或伴奏，不播放也不包含歌词，不把普通 TTS 当唱歌；授权登记不是法律审查。</small>
            </div>
          )}
          <dl className="tutor-v2-facts">
            <div><dt>目标概念</dt><dd>{turn.targetConceptIds.length ? turn.targetConceptIds.join('、') : '无（闲聊/澄清不绑定概念）'}</dd></div>
            <div><dt>证据提案</dt><dd>{evidenceLabel(turn)}</dd></div>
            <div><dt>检索</dt><dd>{!turn.decision.retrieval.requested ? '未请求（闲聊/规则不检索）' : `${turn.decision.retrieval.attempted ? `已尝试 ${turn.decision.retrieval.resultCount} 条` : '未发起'} · ${turn.decision.retrieval.reason}`}{turn.decision.retrieval.generationId ? ` · 来源代 ${turn.decision.retrieval.generationId}` : ''}{typeof turn.decision.retrieval.serviceLatencyMs === 'number' ? ` · 服务耗时 ${turn.decision.retrieval.serviceLatencyMs}ms` : ''}{turn.contextBundleV2?.knowledgeUnavailable ? ' · 教材知识服务不可用（已安全降级）' : ''}</dd></div>
            <div><dt>链路 / 成本</dt><dd>{turn.phaseTrace.join(' → ')} · provider 调用 {turn.decision.token.providerCalls} · 估算剩余预算 {turn.decision.token.remainingBudget}</dd></div>
          </dl>
          {turn.answerEvaluationV2 && (
            <div className="tutor-v2-answer-evaluation" data-testid="tutor-v2-answer-evaluation">
              <strong>规则优先 AnswerEvaluation（只读判定）</strong>
              <p>
                判定：{ANSWER_VERDICT_LABEL[turn.answerEvaluationV2.verdict] || turn.answerEvaluationV2.verdict}
                {' · '}来源：{ANSWER_SOURCE_LABEL[turn.answerEvaluationV2.source] || turn.answerEvaluationV2.source}
                {' · '}反馈动作：{ANSWER_FEEDBACK_LABEL[turn.answerEvaluationV2.feedbackAction] || turn.answerEvaluationV2.feedbackAction}
                {' · '}可进入证据提案：{turn.answerEvaluationV2.evidenceEligible ? '是' : '否'}
                {' · '}评估置信度：{turn.answerEvaluationV2.confidence === null ? '无（不使用 ASR 置信度）' : turn.answerEvaluationV2.confidence.toFixed(2)}
              </p>
              <small>
                原因码：{turn.answerEvaluationV2.reasonCode}
                {turn.answerEvaluationV2.errorType ? ` · 错因/不确定类型：${turn.answerEvaluationV2.errorType}` : ''}
                {' · '}这只是只读评估，不直接写 LearningEvidence/Mastery；opt_out 与 uncertain 不可入证据。
              </small>
            </div>
          )}
          {turn.strategyV2 && (
            <div className="tutor-v2-strategy" data-testid="tutor-v2-strategy">
              <strong>{turn.strategyExecution ? 'Phase 5 教学策略执行（仅本 V2 演练回合）' : 'Phase 5 教学策略建议（只读影子）'}</strong>
              <p>
                错误类型：{STRATEGY_ERROR_LABEL[turn.strategyV2.errorType] || turn.strategyV2.errorType}
                {' · '}建议难度：{DIFFICULTY_LABEL[turn.strategyV2.recommendedDifficulty] || turn.strategyV2.recommendedDifficulty}
                （本轮基础：{DIFFICULTY_LABEL[turn.strategyV2.baseDifficulty] || turn.strategyV2.baseDifficulty}）
                {' · '}下一步：{STRATEGY_NEXT_LABEL[turn.strategyV2.nextStrategy] || turn.strategyV2.nextStrategy}
              </p>
              <ul>{turn.strategyV2.rationale.map((line) => <li key={line}>{line}</li>)}</ul>
              {turn.strategyExecution ? (
                <>
                  <p data-testid="tutor-v2-strategy-execution">
                    实际执行：
                    {turn.strategyExecution.applied
                      ? turn.strategyExecution.changes.map((change) => STRATEGY_EXECUTION_CHANGE_LABEL[change] || change).join('、')
                      : '本轮无需改动（保守保持）'}
                    {' · '}难度：{DIFFICULTY_LABEL[turn.strategyExecution.baseDifficulty] || turn.strategyExecution.baseDifficulty}
                    {' → '}{DIFFICULTY_LABEL[turn.strategyExecution.executedDifficulty] || turn.strategyExecution.executedDifficulty}
                    {' · '}动作：{ACTION_LABEL[turn.strategyExecution.originalAction] || turn.strategyExecution.originalAction}
                    {' → '}{ACTION_LABEL[turn.strategyExecution.executedAction] || turn.strategyExecution.executedAction}
                    {turn.strategyExecution.retryScheduled ? ' · 已安排一次不追认独立的支持性重试' : ''}
                  </p>
                  <ul>{turn.strategyExecution.rationale.map((line) => <li key={line}>{line}</li>)}</ul>
                  <small>规则已在本 V2 演练回合应用：不自动升难度，不写 LearningEvidence/Mastery，不调用模型（provider 调用 {turn.strategyExecution.providerCalls}）。</small>
                </>
              ) : (
                <small>仅规则建议：不改变本轮动作、难度或台词，不写 LearningEvidence/Mastery，不调用模型（provider 调用 {turn.strategyV2.providerCalls}）。</small>
              )}
            </div>
          )}
          <div className="tutor-v2-why">
            <strong>为什么选择这一步</strong>
            <ul>{turn.decision.why.map((line) => <li key={line}>{line}</li>)}</ul>
          </div>
          {turn.memoryV2 && (
            <div className="tutor-v2-memory" data-testid="tutor-v2-memory">
              <strong>长期记忆（受控影子，不写成绩）</strong>
              <p>
                召回：{MEMORY_REASON_LABEL[turn.memoryV2.recall.reason] || turn.memoryV2.recall.reason}
                {turn.memoryV2.recall.used ? ` · ${turn.memoryV2.recall.resultCount} 条 · 约 ${turn.memoryV2.recall.estimatedPromptTokens} 个估算 tokens` : ''}
                {' · '}候选提取：{MEMORY_REASON_LABEL[turn.memoryV2.extraction.reason] || turn.memoryV2.extraction.reason}
                {turn.memoryV2.extraction.attempted ? `（新增 ${turn.memoryV2.extraction.accepted}，合并 ${turn.memoryV2.extraction.merged}，冲突 ${turn.memoryV2.extraction.conflict}，跳过 ${turn.memoryV2.extraction.skipped}）` : ''}
                {' · '}provider 调用 {turn.memoryV2.providerCalls}
              </p>
              {turn.memoryV2.recall.items.length > 0 && (
                <ul>
                  {turn.memoryV2.recall.items.map((item) => <li key={item.id}>{item.content}<small>相关度 {item.score.toFixed(2)} · {item.type} · 仅已确认记忆</small></li>)}
                </ul>
              )}
              <small>只保存结构化候选与会话/证据 ID，不保存孩子原话；候选需在“长期记忆 2.0”中由家长确认后才参与下次相关召回。</small>
            </div>
          )}
          {turn.sourceRefs.length > 0 && (
            <div className="tutor-v2-sources">
              <strong>可回查来源</strong>
              <ul>
                {turn.sourceRefs.map((ref) => (
                  <li key={ref.chunkId}><span>{ref.sourceTitle} · {ref.sourceType}</span><small>{ref.excerpt.slice(0, 140)}</small></li>
                ))}
              </ul>
            </div>
          )}
          <p className="tutor-v2-note">
            {evidenceClosureEnabled
              ? '本切片不把本面板文字演练或影子回合落账；只有真实主入口回合（Phase 1D 开关同开）才把规则证据提案幂等写入本机 LearningEvidence。适配保留“独立 / 提示后 / 尝试 / 曝光”的区别；曝光不等于掌握，Mastery/FSRS 仍由既有规则派生。'
              : '证据提案只用于观察；影子模式不会落账。导入现有 LearningEvidence 的适配会保留“独立 / 提示后 / 尝试 / 曝光”的区别，Mastery 仍由既有规则派生。'}
          </p>
        </div>
      ) : (
        <p className="obsidian-muted">还没有 V2 回合。开始实时课堂后，孩子的语音转写会自动进入本会话；也可以先在下面用文字演练同一个会话。</p>
      )}

      <form className="tutor-v2-form" onSubmit={submit}>
        <label htmlFor="tutor-v2-text">V2 文字演练（同一会话）</label>
        <div>
          <input
            id="tutor-v2-text"
            data-testid="tutor-v2-input"
            type="text"
            value={text}
            maxLength={1000}
            placeholder="例如：教我 apple / 你好 / 复习"
            onChange={(event) => setText(event.target.value)}
            disabled={busy}
          />
          <button type="submit" className="primary-small-button" data-testid="tutor-v2-submit" disabled={busy || !text.trim()}>
            <Send size={14} />{busy ? '处理中…' : '发送演练'}
          </button>
        </div>
      </form>
      <p className="tutor-v2-note"><FlaskConical size={12} /> 这是 V2 受控演练入口（规则核心；生成式回应需显式开关）；真实语音播放仍走既有 Realtime/V1 链路，V2 不发送或保存原始音频，也不保存每句转写。</p>
    </section>
  );
}
