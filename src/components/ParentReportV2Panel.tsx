import { useMemo } from 'react';
import type { EvidenceSummary } from '../lib/evidence';
import type { LearningReport } from '../lib/learningReport';
import { buildParentReportV2 } from '../lib/parentReportV2';

export interface ParentReportV2PanelProps {
  report: LearningReport;
  evidence: EvidenceSummary;
}

const STATUS_LABEL: Record<string, string> = {
  unknown: '尚无证据',
  introduced: '已接触',
  developing: '正在积累',
  likely_mastered: '证据较充分',
  needs_review: '需要再复习',
};

export function ParentReportV2Panel({ report, evidence }: ParentReportV2PanelProps) {
  const digest = useMemo(() => buildParentReportV2({ report, evidence }), [report, evidence]);
  return (
    <section className="settings-section parent-report-v2-section" data-testid="parent-report-v2" aria-label="家长报告 2.0（跟读文字线索）">
      <div className="setting-title-row">
        <div>
          <h3>家长报告 2.0 · 跟读文字线索（只读）</h3>
          <p>只读取现有规则报告与证据摘要；不是发音评分，无额外模型调用、无新音频/转写、不写 Mastery。</p>
        </div>
      </div>

      <div className="report-block" aria-label="跟读文字线索">
        <strong>跟读文字线索（不是发音评分）</strong>
        <div className="week-progress-facts">
          <span>转写样本 <strong>{digest.readAloud.samples}</strong></span>
          <span>包含目标文字 <strong>{digest.readAloud.targetPhraseHeard}</strong></span>
          <span>部分匹配 <strong>{digest.readAloud.partialTarget}</strong></span>
          <span>其他语音 <strong>{digest.readAloud.otherSpeech}</strong></span>
        </div>
        <p>{digest.readAloud.summary}</p>
        <p className="evidence-note">{digest.readAloud.caveat}</p>
      </div>

      {digest.expressionClues.length > 0 && (
        <div className="report-block" aria-label="表达线索">
          <strong>表达线索（来自既有学习证据）</strong>
          <ul>
            {digest.expressionClues.map((item) => (
              <li key={item.conceptId}>
                <strong>{item.label}</strong> · {STATUS_LABEL[item.status] || item.status}
                <small> · 表达证据 {item.productionEvidenceCount} 条 · 理解证据 {item.comprehensionEvidenceCount} 条 · 总证据 {item.evidenceCount} 条；仅作线索，不代表发音标准或已掌握。</small>
              </li>
            ))}
          </ul>
        </div>
      )}

      {digest.reviewFocus.length > 0 && (
        <div className="report-block" aria-label="复习关注">
          <strong>复习关注</strong>
          <ul>
            {digest.reviewFocus.map((item) => (
              <li key={item.conceptId}>
                <strong>{item.label}</strong>：{item.due ? '已到期，建议先做短复习' : '尚未到期'}<small> · 证据 {item.evidenceCount} 条</small>
              </li>
            ))}
          </ul>
        </div>
      )}

      {digest.nextStep && (
        <div className="report-block" aria-label="建议下一步">
          <strong>建议下一步（来自既有 LessonPlan，不自动执行）</strong>
          <p>{digest.nextStep.title}：{digest.nextStep.reason}</p>
        </div>
      )}

      <div className="report-block" aria-label="家长可以怎么做">
        <strong>家长可以怎么做</strong>
        <ul>{digest.parentTips.map((tip) => <li key={tip}>{tip}</li>)}</ul>
      </div>

      <details className="report-evidence-refs">
        <summary>报告依据（{digest.evidenceIds.length} 条原始证据 ID）</summary>
        <code>{digest.evidenceIds.slice(0, 24).join('、') || '暂无'}{digest.evidenceIds.length > 24 ? '…' : ''}</code>
      </details>
      <p className="evidence-note">{digest.caveats.join(' ')}</p>
      <p className="evidence-note">策略 {digest.policyVersion} · 只读 readOnly · writesMastery:false · providerCalls:{digest.providerCalls}</p>
    </section>
  );
}
