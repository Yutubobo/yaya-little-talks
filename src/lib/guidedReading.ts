import type { BookEntry, BookPage } from './books.ts';
import type { CourseActivityRef, CourseReadingPrompt } from './coursePackage.ts';
import { REVEAL_AFTER_MISSES } from './pointGame.ts';
import type { GuidedLessonSummary } from './guidedLesson.ts';

export interface GuidedReadingTask {
  index: number;
  book: BookEntry;
  page: BookPage;
  prompt: CourseReadingPrompt;
}

export interface GuidedReadingScript {
  activityKey: string;
  title: string;
  tasks: GuidedReadingTask[];
}

export interface GuidedReadingTaskStats {
  passes: number;
  attempts: number;
  misses: number;
  independentHit: boolean;
  supportedHit: boolean;
  revealed: boolean;
}

export interface GuidedReadingState {
  activityKey: string;
  currentIndex: number | null;
  currentPassMisses: number;
  phase: 'active' | 'finished';
  totalAttempts: number;
  stats: Record<number, GuidedReadingTaskStats>;
}

export interface GuidedReadingAnswer {
  state: GuidedReadingState;
  answeredIndex: number;
  pickedChoiceId: string;
  outcome: 'hit' | 'miss';
  revealed: boolean;
  independent: boolean;
  supported: boolean;
  feedback: string;
  nextIndex: number | null;
  summary: GuidedLessonSummary;
}

export function buildGuidedReadingScript(ref: CourseActivityRef, books: readonly BookEntry[]): GuidedReadingScript | null {
  if (ref.activity.type !== 'guided_reading') return null;
  const tasks = ref.activity.prompts.flatMap((prompt, index) => {
    const book = books.find((candidate) => candidate.slug === prompt.bookSlug);
    const page = book?.pages[prompt.pageIndex];
    return book && page ? [{ index, book, page, prompt }] : [];
  });
  if (!tasks.length || tasks.length !== ref.activity.prompts.length) return null;
  return { activityKey: ref.key, title: ref.activity.title, tasks };
}

function emptyTaskStats(): GuidedReadingTaskStats {
  return { passes: 1, attempts: 0, misses: 0, independentHit: false, supportedHit: false, revealed: false };
}

export function createGuidedReadingState(script: GuidedReadingScript): GuidedReadingState {
  return {
    activityKey: script.activityKey,
    currentIndex: script.tasks[0]?.index ?? null,
    currentPassMisses: 0,
    phase: script.tasks.length ? 'active' : 'finished',
    totalAttempts: 0,
    stats: Object.fromEntries(script.tasks.map((task) => [task.index, emptyTaskStats()])),
  };
}

function capitalize(value: string): string {
  return value ? `${value[0].toUpperCase()}${value.slice(1)}` : value;
}

export function readingPagePrompt(task: GuidedReadingTask): string {
  return task.prompt.promptEn;
}

export function readingFeedback(task: GuidedReadingTask, pickedLabel: string, outcome: 'hit' | 'miss', revealed: boolean): string {
  const correct = task.prompt.choices.find((choice) => choice.id === task.prompt.correctChoiceId);
  const label = correct?.labelEn || '';
  if (outcome === 'hit') return `Yes! ${capitalize(label)}. ${task.page.en}`;
  if (revealed) return `Here! ${capitalize(label)}. ${task.page.en}`;
  return `Look! ${capitalize(pickedLabel)}. ${task.prompt.promptEn}`;
}

export function answerGuidedReading(
  state: GuidedReadingState,
  pickedChoiceId: string,
  script: GuidedReadingScript,
): GuidedReadingAnswer | null {
  if (state.phase !== 'active' || state.currentIndex === null || state.activityKey !== script.activityKey) return null;
  const task = script.tasks.find((item) => item.index === state.currentIndex);
  if (!task) return null;
  const picked = task.prompt.choices.find((choice) => choice.id === pickedChoiceId);
  if (!picked) return null;
  const stats = Object.fromEntries(Object.entries(state.stats).map(([index, value]) => [Number(index), { ...value }]));
  const current = stats[task.index];
  const outcome = pickedChoiceId === task.prompt.correctChoiceId ? 'hit' : 'miss';
  current.attempts += 1;
  const misses = state.currentPassMisses + (outcome === 'miss' ? 1 : 0);
  current.misses += outcome === 'miss' ? 1 : 0;
  const base = { ...state, totalAttempts: state.totalAttempts + 1, stats };

  if (outcome === 'miss' && misses < REVEAL_AFTER_MISSES) {
    const nextState: GuidedReadingState = { ...base, currentPassMisses: misses };
    return {
      state: nextState,
      answeredIndex: task.index,
      pickedChoiceId,
      outcome,
      revealed: false,
      independent: false,
      supported: false,
      feedback: readingFeedback(task, picked.labelEn, outcome, false),
      nextIndex: task.index,
      summary: summarizeGuidedReading(nextState, script),
    };
  }

  const revealed = outcome === 'miss';
  const independent = outcome === 'hit' && misses === 0;
  if (outcome === 'hit') {
    if (independent) current.independentHit = true;
    else current.supportedHit = true;
  } else {
    current.revealed = true;
  }
  const position = script.tasks.findIndex((item) => item.index === task.index);
  const nextTask = script.tasks[position + 1] || null;
  const nextState: GuidedReadingState = {
    ...base,
    currentIndex: nextTask?.index ?? null,
    currentPassMisses: 0,
    phase: nextTask ? 'active' : 'finished',
  };
  return {
    state: nextState,
    answeredIndex: task.index,
    pickedChoiceId,
    outcome,
    revealed,
    independent,
    supported: (outcome === 'hit' && !independent) || revealed,
    feedback: readingFeedback(task, picked.labelEn, outcome, revealed),
    nextIndex: nextTask?.index ?? null,
    summary: summarizeGuidedReading(nextState, script),
  };
}

export function summarizeGuidedReading(state: GuidedReadingState, script: GuidedReadingScript): GuidedLessonSummary {
  const stats = script.tasks.map((task) => state.stats[task.index]).filter(Boolean);
  const independentCount = stats.filter((item) => item.independentHit).length;
  return {
    unitId: script.activityKey,
    targetCount: script.tasks.length,
    independentCount,
    supportedCount: stats.filter((item) => !item.independentHit).length,
    totalAttempts: state.totalAttempts,
    finished: state.phase === 'finished',
  };
}
