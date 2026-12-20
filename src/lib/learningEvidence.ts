import type { EvidenceEvent, EvidenceLedger } from './evidence.ts';
import { deriveKnowledgeReviewMap } from './knowledgeReview.ts';

export type LearningEventType = 'exposure' | 'participation' | 'comprehension' | 'production' | 'transfer';
export type LearningOutcome = 'success' | 'partial' | 'incorrect' | 'unknown';
export type LearningSource = 'speech' | 'pointing' | 'game' | 'parent' | 'storybook' | 'vision' | 'other';

export interface LearningEvent {
  id: string;
  conceptId: string;
  eventType: LearningEventType;
  outcome: LearningOutcome;
  confidence: number;
  source: LearningSource;
  contextId: string;
  occurredAt: string;
  schemaVersion: 1;
}

export type KnowledgeStatus = 'unknown' | 'introduced' | 'developing' | 'likely_mastered' | 'needs_review';

export interface KnowledgeState {
  conceptId: string;
  masteryEstimate: number;
  confidence: number;
  evidenceCount: number;
  comprehensionEvidenceCount: number;
  productionEvidenceCount: number;
  transferEvidenceCount: number;
  evidenceIds: string[];
  lastEvidenceAt: string | null;
  nextReviewAt: string | null;
  status: KnowledgeStatus;
  version: 1;
  updatedAt: string;
  policyVersion: string;
}

export interface MasteryPolicy {
  version: string;
  minSuccessfulComprehensions: number;
  minContexts: number;
  minDays: number;
  minConfidence: number;
}

// 版本化、保守的规则策略：只用于解释“目前有多少可靠证据”，不是医学或发展诊断。
export const MASTERY_POLICY: MasteryPolicy = {
  version: 'yaya-learning-policy-v1',
  minSuccessfulComprehensions: 3,
  minContexts: 2,
  minDays: 2,
  minConfidence: 0.7,
};

const WORD_CONCEPT = 'word:';
const SENTENCE_CONCEPT = 'sentence:';
const READING_CONCEPT = 'reading:';
const OBJECT_CONCEPT = 'object:';

function clamp(value: number, min = 0, max = 1): number {
  return Math.max(min, Math.min(max, value));
}

function dayOf(iso: string): string {
  return iso.slice(0, 10);
}

function conceptForEvidence(event: EvidenceEvent): string | null {
  if (!event.targetId) return null;
  if (event.context === 'guided_words') return `${WORD_CONCEPT}${event.targetId}`;
  if (event.context === 'guided_reading' || event.context === 'free_reading') return `${READING_CONCEPT}${event.targetId}`;
  if (event.context === 'live') return `${SENTENCE_CONCEPT}${event.targetId}`;
  if (event.context === 'object_reading') return `${OBJECT_CONCEPT}${event.targetId}`;
  return null;
}

// 证据账本是事实来源；学习事件由它确定性派生，使用稳定 ID，重复计算/重复导入不会叠加。
export function deriveLearningEvents(ledger: EvidenceLedger): LearningEvent[] {
  const events: LearningEvent[] = [];
  const contextFor = (event: EvidenceEvent) => event.activityKey || event.context;
  const push = (event: EvidenceEvent, suffix: string, type: LearningEventType, outcome: LearningOutcome, confidence: number, source: LearningSource, conceptId = conceptForEvidence(event)) => {
    if (!conceptId) return;
    events.push({
      id: `le:${event.id}:${suffix}`,
      conceptId,
      eventType: type,
      outcome,
      confidence: clamp(confidence),
      source,
      contextId: contextFor(event),
      occurredAt: event.at,
      schemaVersion: 1,
    });
  };

  for (const event of ledger.events) {
    if (event.kind === 'exposure') {
      const source: LearningSource = event.context === 'guided_reading' || event.context === 'free_reading'
        ? 'storybook'
        : event.context === 'guided_words' ? 'game' : event.context === 'live' ? 'speech' : 'other';
      push(event, 'exposure', 'exposure', 'unknown', 0.9, source);
    } else if (event.kind === 'selection') {
      const source: LearningSource = event.context === 'guided_reading' ? 'storybook' : 'pointing';
      push(event, 'participation', 'participation', event.outcome === 'hit' ? 'success' : 'incorrect', 0.65, source);
      const outcome: LearningOutcome = event.outcome === 'hit'
        ? (event.independent ? 'success' : 'partial')
        : 'incorrect';
      const confidence = event.outcome === 'hit'
        ? (event.independent ? 0.72 : 0.5)
        : (event.revealed ? 0.35 : 0.3);
      push(event, 'comprehension', 'comprehension', outcome, confidence, source);
    } else if (event.kind === 'speech_target') {
      const outcome: LearningOutcome = event.match === 'target_phrase_heard'
        ? 'success'
        : event.match === 'partial_target' ? 'partial' : 'unknown';
      // 文本重合只代表“候选表达”，没有发音或 ASR 置信度验证；最高 0.55，不能单独达到证据较充分。
      const confidence = outcome === 'success' ? 0.55 : outcome === 'partial' ? 0.3 : 0.15;
      push(event, 'production', 'production', outcome, confidence, 'speech');
    }
  }
  // 显式迁移证据：在已经有过独立理解成功的另一个活动/场景中再次独立理解，生成独立 transfer 事件。
  const seenContexts = new Map<string, Set<string>>();
  for (const event of [...events].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.id.localeCompare(b.id))) {
    if (event.eventType !== 'comprehension' || event.outcome !== 'success') continue;
    const seen = seenContexts.get(event.conceptId) || new Set<string>();
    if (seen.size > 0 && !seen.has(event.contextId)) {
      events.push({
        ...event,
        id: event.id.replace(/:comprehension$/, ':transfer'),
        eventType: 'transfer',
        confidence: 0.78,
      });
    }
    seen.add(event.contextId);
    seenContexts.set(event.conceptId, seen);
  }
  return dedupeLearningEvents(events);
}

export function dedupeLearningEvents(events: readonly LearningEvent[]): LearningEvent[] {
  const seen = new Set<string>();
  return [...events]
    .filter((event) => (seen.has(event.id) ? false : (seen.add(event.id), true)))
    .sort((a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.id.localeCompare(b.id));
}

export function evaluateKnowledgeStates(
  input: readonly LearningEvent[],
  policy: MasteryPolicy = MASTERY_POLICY,
): KnowledgeState[] {
  const events = dedupeLearningEvents(input);
  // FSRS 只负责复习节奏：仅 comprehension 证据驱动，不参与上方掌握状态/掌握度判定。
  const reviews = deriveKnowledgeReviewMap(events);
  const grouped = new Map<string, LearningEvent[]>();
  for (const event of events) {
    const group = grouped.get(event.conceptId) || [];
    group.push(event);
    grouped.set(event.conceptId, group);
  }
  const states: KnowledgeState[] = [];
  for (const [conceptId, group] of grouped) {
    const ordered = [...group].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt) || a.id.localeCompare(b.id));
    const comprehension = ordered.filter((event) => event.eventType === 'comprehension');
    const production = ordered.filter((event) => event.eventType === 'production');
    const transfer = ordered.filter((event) => event.eventType === 'transfer');
    const successfulComprehension = comprehension.filter((event) => event.outcome === 'success' && event.confidence >= policy.minConfidence);
    const successfulProduction = production.filter((event) => event.outcome === 'success');
    const successfulTransfer = transfer.filter((event) => event.outcome === 'success' && event.confidence >= policy.minConfidence);
    const strongSuccesses = [...successfulComprehension, ...successfulTransfer];
    const hasExposure = ordered.some((event) => event.eventType === 'exposure' || event.eventType === 'participation');
    const successCount = successfulComprehension.length + successfulProduction.length;
    const partialCount = ordered.filter((event) => event.outcome === 'partial').length;
    const contexts = new Set(strongSuccesses.map((event) => event.contextId));
    const days = new Set(strongSuccesses.map((event) => dayOf(event.occurredAt)));
    const latestOutcome = [...ordered].reverse().find((event) =>
      (event.eventType === 'comprehension' || event.eventType === 'transfer' || event.eventType === 'production') && event.outcome !== 'unknown');
    const recentIncorrect = latestOutcome?.outcome === 'incorrect';

    let status: KnowledgeStatus;
    if (group.length === 0) status = 'unknown';
    else if (successCount === 0) status = partialCount > 0 ? 'developing' : hasExposure ? 'introduced' : 'unknown';
    else if (recentIncorrect) status = 'needs_review';
    else if (
      strongSuccesses.length >= policy.minSuccessfulComprehensions
      && contexts.size >= policy.minContexts
      && days.size >= policy.minDays
    ) status = 'likely_mastered';
    else status = 'developing';

    const breadth = Math.max(0, contexts.size - 1);
    const dayBreadth = Math.max(0, days.size - 1);
    let masteryEstimate = Math.min(
      0.92,
      successfulComprehension.length * 0.2
      + successfulTransfer.length * 0.08
      + successfulProduction.length * 0.05
      + breadth * 0.08
      + dayBreadth * 0.04,
    );
    if (recentIncorrect) masteryEstimate = Math.max(0, masteryEstimate - 0.15);
    let confidence = status === 'introduced'
      ? 0.2
      : Math.min(0.95, 0.2 + Math.min(3, strongSuccesses.length) * 0.15 + Math.max(0, successCount - successfulComprehension.length) * 0.03
        + Math.min(2, breadth) * 0.07 + Math.min(3, dayBreadth) * 0.04 + Math.min(3, partialCount) * 0.03);
    if (recentIncorrect) confidence = Math.max(0.15, confidence - 0.1);
    const last = ordered.at(-1);
    states.push({
      conceptId,
      masteryEstimate: Number(masteryEstimate.toFixed(3)),
      confidence: Number(confidence.toFixed(3)),
      evidenceCount: ordered.length,
      comprehensionEvidenceCount: successfulComprehension.length,
      productionEvidenceCount: successfulProduction.length,
      transferEvidenceCount: successfulTransfer.length,
      evidenceIds: ordered.map((event) => event.id),
      lastEvidenceAt: last?.occurredAt || null,
      nextReviewAt: reviews.get(conceptId)?.nextReviewAt ?? null,
      status,
      version: 1,
      updatedAt: last?.occurredAt || new Date(0).toISOString(),
      policyVersion: policy.version,
    });
  }
  return states.sort((a, b) => b.evidenceCount - a.evidenceCount || a.conceptId.localeCompare(b.conceptId));
}

export function deriveKnowledgeStates(ledger: EvidenceLedger, policy: MasteryPolicy = MASTERY_POLICY): KnowledgeState[] {
  return evaluateKnowledgeStates(deriveLearningEvents(ledger), policy);
}

export function knowledgeStatusLabel(status: KnowledgeStatus): string {
  return {
    unknown: '尚未接触',
    introduced: '已接触，证据不足',
    developing: '正在积累证据',
    likely_mastered: '证据较充分',
    needs_review: '需要再复习',
  }[status];
}

export function conceptDisplayName(conceptId: string): string {
  const prefix = conceptId.indexOf(':');
  return prefix >= 0 ? conceptId.slice(prefix + 1) : conceptId;
}
