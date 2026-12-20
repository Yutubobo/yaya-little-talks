import { Rating, createEmptyCard, fsrs, type Card, type Grade, type State } from 'ts-fsrs';
import type { LearningEvent, LearningOutcome } from './learningEvidence.ts';

// 知识点级 FSRS 复习排期：只回答“这个知识点什么时候值得再复习”，不回答“孩子掌握了多少”。
// 掌握判断仍由 learningEvidence 的版本化规则独立完成；本模块不对 KnowledgeState.status 或
// masteryEstimate 做任何读写。这里对 learningEvidence 只做 `import type`，因此
// learningEvidence 可以反向 import 本模块来计算 nextReviewAt，而不会产生运行时循环依赖。

export const KNOWLEDGE_REVIEW_VERSION = 'yaya-knowledge-review-v1' as const;

// 固定参数：关闭 fuzz 后，同一事件序列总会得到同一复习时间；关闭短期记忆步后，
// 一次理解证据直接进入按天计的长期间隔（当前 ts-fsrs 下首评即 State.Review）。
// 权重与默认保留率沿用当前安装的 ts-fsrs 默认值，变更参数时必须同步升级版本号。
const scheduler = fsrs({ enable_fuzz: false, enable_short_term: false });
// 避免极端未来/过去时间在 FSRS 加间隔后溢出 JS Date，导致 toISOString() 在渲染期抛错。
const EARLIEST_REVIEW_EVENT_MS = Date.UTC(2000, 0, 1);
const LATEST_REVIEW_EVENT_MS = Date.UTC(2100, 0, 1);

// 供展示/排查的评级名称；对应 ts-fsrs 的 Rating.Again(1) / Hard(2) / Good(3)，不使用 Easy。
export type KnowledgeReviewRating = 'again' | 'hard' | 'good';

export interface KnowledgeReviewSchedule {
  conceptId: string;
  // ISO 8601 UTC 时间；为空/无排期的概念不会出现在 deriveKnowledgeReviews 的结果里，
  // 集成时应使用 nextReviewAtForConcept() 得到 null。
  nextReviewAt: string;
  // 最近一次真正驱动排期的 comprehension 事件发生时间（ISO 8601 UTC）。
  lastReviewedAt: string;
  stability: number;
  difficulty: number;
  reps: number;
  lapses: number;
  // ts-fsrs 的 State：0 新卡、1 学习中、2 复习、3 重学。它不是 KnowledgeStatus，
  // 也不表示掌握程度；消费者不要把 2/3 解读为“已掌握”或“需要再复习”。
  state: State;
  // 按重放顺序记录的有效 comprehension 评级，便于审计同一序列为何得到该日期。
  ratingSequence: KnowledgeReviewRating[];
  version: typeof KNOWLEDGE_REVIEW_VERSION;
}

interface ReviewRating {
  grade: Grade;
  label: KnowledgeReviewRating;
}

function reviewRating(outcome: LearningOutcome): ReviewRating | null {
  switch (outcome) {
    case 'success':
      return { grade: Rating.Good, label: 'good' };
    case 'partial':
      return { grade: Rating.Hard, label: 'hard' };
    case 'incorrect':
      return { grade: Rating.Again, label: 'again' };
    default:
      return null;
  }
}

interface PreparedComprehension {
  conceptId: string;
  id: string;
  occurredAtMs: number;
  occurredAtIso: string;
  outcome: LearningOutcome;
  grade: Grade;
  rating: KnowledgeReviewRating;
}

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

// 规范顺序：conceptId → occurredAt（按真实时间戳）→ id。
// 其余字段只用于打破完全并列，保证同一批事件无论以何种顺序传入都得到同一结果，
// 即使重复 id 带着互相矛盾的内容也一样（规范顺序中的第一条生效）。
function comparePrepared(a: PreparedComprehension, b: PreparedComprehension): number {
  return compareText(a.conceptId, b.conceptId)
    || a.occurredAtMs - b.occurredAtMs
    || compareText(a.id, b.id)
    || compareText(a.occurredAtIso, b.occurredAtIso)
    || compareText(a.outcome, b.outcome);
}

// 只收集可参与排期的 comprehension 事件：未知 outcome、非字符串字段、无效 occurredAt 一律跳过。
// 曝光、参与、表达与 transfer 事件即使带 success 也不进入这里，因此不会改变复习节奏。
function prepareComprehensions(events: readonly LearningEvent[]): PreparedComprehension[] {
  if (!Array.isArray(events)) return [];
  const prepared: PreparedComprehension[] = [];
  for (const event of events) {
    if (!event || typeof event !== 'object') continue;
    if (event.eventType !== 'comprehension') continue;
    const rating = reviewRating(event.outcome);
    if (!rating) continue;
    if (typeof event.conceptId !== 'string' || event.conceptId.length === 0) continue;
    if (typeof event.id !== 'string' || event.id.length === 0) continue;
    if (typeof event.occurredAt !== 'string') continue;
    const occurredAtMs = Date.parse(event.occurredAt);
    if (!Number.isFinite(occurredAtMs)) continue;
    if (occurredAtMs < EARLIEST_REVIEW_EVENT_MS || occurredAtMs > LATEST_REVIEW_EVENT_MS) continue;
    prepared.push({
      conceptId: event.conceptId,
      id: event.id,
      occurredAtMs,
      occurredAtIso: new Date(occurredAtMs).toISOString(),
      outcome: event.outcome,
      grade: rating.grade,
      rating: rating.label,
    });
  }
  return prepared.sort(comparePrepared);
}

interface ReviewReplay {
  conceptId: string;
  card: Card;
  lastReviewedAt: string;
  ratingSequence: KnowledgeReviewRating[];
}

function scheduleFor(replay: ReviewReplay): KnowledgeReviewSchedule {
  return {
    conceptId: replay.conceptId,
    nextReviewAt: replay.card.due.toISOString(),
    lastReviewedAt: replay.lastReviewedAt,
    stability: replay.card.stability,
    difficulty: replay.card.difficulty,
    reps: replay.card.reps,
    lapses: replay.card.lapses,
    state: replay.card.state,
    ratingSequence: replay.ratingSequence,
    version: KNOWLEDGE_REVIEW_VERSION,
  };
}

/**
 * 从学习事件历史派生每个有有效 comprehension 证据的知识点复习卡。
 *
 * - 纯函数：不读取当前时间，不修改输入；相同事件集合（无论输入顺序、是否有重复 id）结果一致。
 * - 仅 comprehension 驱动：success→Good、partial→Hard、incorrect→Again；unknown 跳过。
 * - 重放顺序：conceptId → occurredAt → id；同一 comprehension id 只重放一次。
 * - 返回值按 conceptId 升序排列；没有任何有效 comprehension 的概念不会出现在结果中。
 * - 不修改 KnowledgeState：掌握/status 仍由 learningEvidence 的独立规则派生。
 */
export function deriveKnowledgeReviews(events: readonly LearningEvent[]): KnowledgeReviewSchedule[] {
  const ordered = prepareComprehensions(events);
  const seenIds = new Set<string>();
  const schedules: KnowledgeReviewSchedule[] = [];
  let replay: ReviewReplay | null = null;

  for (const item of ordered) {
    if (seenIds.has(item.id)) continue;
    seenIds.add(item.id);
    if (!replay || replay.conceptId !== item.conceptId) {
      if (replay) schedules.push(scheduleFor(replay));
      replay = {
        conceptId: item.conceptId,
        card: createEmptyCard(new Date(item.occurredAtMs)),
        lastReviewedAt: item.occurredAtIso,
        ratingSequence: [],
      };
    }
    const reviewedAt = new Date(item.occurredAtMs);
    replay.card = scheduler.next(replay.card, reviewedAt, item.grade).card;
    replay.lastReviewedAt = item.occurredAtIso;
    replay.ratingSequence.push(item.rating);
  }
  if (replay) schedules.push(scheduleFor(replay));
  return schedules;
}

/** 与 deriveKnowledgeReviews 相同，但以 conceptId 为键，方便一次性填充 KnowledgeState.nextReviewAt。 */
export function deriveKnowledgeReviewMap(events: readonly LearningEvent[]): Map<string, KnowledgeReviewSchedule> {
  return new Map(deriveKnowledgeReviews(events).map((review) => [review.conceptId, review]));
}

/** 某知识点下一次复习时间（ISO 8601 UTC）；没有有效 comprehension 证据时返回 null。 */
export function nextReviewAtForConcept(events: readonly LearningEvent[], conceptId: string): string | null {
  if (typeof conceptId !== 'string' || conceptId.length === 0) return null;
  return deriveKnowledgeReviews(events).find((review) => review.conceptId === conceptId)?.nextReviewAt ?? null;
}

/**
 * 到期判断：nextReviewAt 有效且 <= nowMs 时为 true（恰好到期也算 due）。
 * 缺少 nextReviewAt、日期无效或 nowMs 不是有限数时一律 false，绝不抛错。
 */
export function isKnowledgeReviewDue(state: { nextReviewAt?: string | null }, nowMs: number): boolean {
  if (!Number.isFinite(nowMs)) return false;
  const nextReviewAt = state?.nextReviewAt;
  if (typeof nextReviewAt !== 'string' || nextReviewAt.trim().length === 0) return false;
  const dueMs = Date.parse(nextReviewAt);
  if (!Number.isFinite(dueMs)) return false;
  return dueMs <= nowMs;
}

/**
 * 返回 nowMs 时已到期的复习卡，按 nextReviewAt 升序、conceptId 升序排列。
 * 只做过滤与排序，不改变任何 KnowledgeState 字段。
 */
export function deriveDueKnowledgeReviews(events: readonly LearningEvent[], nowMs: number): KnowledgeReviewSchedule[] {
  return deriveKnowledgeReviews(events)
    .filter((review) => isKnowledgeReviewDue(review, nowMs))
    .sort((a, b) => Date.parse(a.nextReviewAt) - Date.parse(b.nextReviewAt) || compareText(a.conceptId, b.conceptId));
}
