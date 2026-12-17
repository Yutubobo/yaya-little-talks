// 分级等待的数值集中在这里：真实老师不会用一个节拍器等孩子，改节奏只改这个文件。

// 示范或换句之后等 3 秒，孩子没出声就给一个轻提示。
export const WAIT_AFTER_MODEL_MS = 3_000;
// 轻提示之后等 5 秒，还不出声才重述同一句。
export const WAIT_AFTER_ACTION_MS = 5_000;
// 重述之后等 6 秒，仍然没有回应就换到下一句。
export const WAIT_AFTER_RECAST_MS = 6_000;
// 留白：不朗读、不请求，把时间留给孩子（15 至 20 秒）。
export const SILENCE_MS = 18_000;
// 连续这么多轮（两个句卡）都无回应就进入留白。
export const SILENT_ROUNDS_BEFORE_SILENCE = 2;

export const SESSION_MAX_MS = 8 * 60_000;
export const SESSION_END_TEXT = 'Bye-bye! See you tomorrow.';
export const SESSION_END_TRANSLATION = '拜拜，明天见。';
export const MAX_TALK_FAILURES = 3;
