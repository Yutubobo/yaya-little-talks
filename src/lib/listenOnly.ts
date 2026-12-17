// 前端不引入 shared/，这里的判定与 shared/guideLibrary.mjs 的 requiresVision 保持一致，由 tests/listenOnly.test.mjs 保证。
const VISION_REQUIRED_WORDS = /\b(?:look|here|this one|see|watch|find|where|point|show)\b/i;

// 只听模式下句间停顿在分级等待初值上各加 1 秒。
export const LISTEN_ONLY_PAUSE_BONUS_MS = 1_000;

export function requiresVision(text: unknown): boolean {
  return typeof text === 'string' && VISION_REQUIRED_WORDS.test(text);
}
