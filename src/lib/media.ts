import type { BoundingBox, Point } from './types';

// 快速自动锁定（ADR 0044）：从 1s 连续稳定改为 ~0.7s 窗口 + 容忍轻微闪动。
export const FOCUS_STABLE_MS = 600;
export const FOCUS_SAMPLE_MS = 100;
export const FOCUS_WINDOW_MS = 900;
export const FOCUS_MAX_UNSTABLE_IN_WINDOW = 2;
export const FOCUS_STABLE_RATIO = 0.7;

export interface FocusMotionSample {
  at: number;
  stable: boolean;
}

export interface FocusWindowState {
  ready: boolean;
  progress: number;
  moving: boolean;
  unstable: number;
  stableRatio: number;
}

/**
 * 滚动窗口判断：不是“任意一帧变化就清零重等 1 秒”，而是在最近窗口内允许少量闪动；
 * 只要窗口跨度达到 FOCUS_STABLE_MS、稳定占比 >= 70% 且最多 2 个不稳定采样，就自动锁定。
 */
export function evaluateFocusWindow(samples: FocusMotionSample[], now: number): FocusWindowState {
  const recent = samples.filter((sample) => sample.at <= now && now - sample.at <= FOCUS_WINDOW_MS);
  const last = recent[recent.length - 1];
  if (!last) return { ready: false, progress: 0, moving: false, unstable: 0, stableRatio: 0 };
  const previous = recent[recent.length - 2];
  const span = last.at - recent[0].at;
  const unstable = recent.filter((sample) => !sample.stable).length;
  const stableRatio = (recent.length - unstable) / recent.length;
  const moving = !last.stable && (!previous || !previous.stable);
  const ready = span >= FOCUS_STABLE_MS
    && unstable <= FOCUS_MAX_UNSTABLE_IN_WINDOW
    && stableRatio >= FOCUS_STABLE_RATIO
    && (last.stable || Boolean(previous?.stable));
  return { ready, progress: Math.min(1, span / FOCUS_STABLE_MS), moving, unstable, stableRatio };
}

export function cameraErrorMessage(error: unknown, options: { voiceOnly?: boolean } = {}): string {
  if (!(error instanceof DOMException)) return '摄像头或麦克风暂时没有准备好，请再试一次。';
  if (options.voiceOnly) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
      return '请允许使用麦克风。iPhone 或 iPad 可在 Safari 网站设置中重新开启权限。';
    }
    if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError') {
      return '没有找到可用的麦克风，请检查设备后重试。';
    }
    if (error.name === 'NotReadableError') return '麦克风正被其他应用占用，请关闭其他应用后重试。';
    return '麦克风启动失败，请检查权限与网络后重试。';
  }
  const voiceOnlyHint = ' 若只需语音，可在家长设置开启“纯语音模式（不启用摄像头）”后重试。';
  if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
    return `请允许使用摄像头和麦克风。iPhone 或 iPad 可在 Safari 网站设置中重新开启权限。${voiceOnlyHint}`;
  }
  if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError') {
    return `没有找到可用的摄像头或麦克风，请检查设备后重试。${voiceOnlyHint}`;
  }
  if (error.name === 'NotReadableError') return `摄像头或麦克风正被其他应用占用，请关闭其他应用后重试。${voiceOnlyHint}`;
  return `摄像头或麦克风启动失败，请检查权限与网络后重试。${voiceOnlyHint}`;
}

export function assertSecureMediaContext(options: { voiceOnly?: boolean } = {}): void {
  if (!window.isSecureContext) {
    throw new Error(options.voiceOnly
      ? 'iPhone 和 iPad 需要通过 HTTPS 打开才能使用麦克风。'
      : 'iPhone 和 iPad 需要通过 HTTPS 打开才能使用摄像头和麦克风。');
  }
  if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) {
    throw new Error(options.voiceOnly
      ? '当前浏览器不支持实时语音，请使用新版 Safari。'
      : '当前浏览器不支持实时音视频，请使用新版 Safari。');
  }
}

function visibleVideoCrop(video: HTMLVideoElement) {
  if (!video.videoWidth || !video.videoHeight) throw new Error('画面还没有准备好，请等一等再试。');
  const container = video.parentElement;
  if (!container || !container.clientWidth || !container.clientHeight) throw new Error('画面还没有准备好，请等一等再试。');
  const displayRatio = container.clientWidth / container.clientHeight;
  const videoRatio = video.videoWidth / video.videoHeight;
  let sourceX = 0;
  let sourceY = 0;
  let sourceWidth = video.videoWidth;
  let sourceHeight = video.videoHeight;
  if (videoRatio > displayRatio) {
    sourceWidth = video.videoHeight * displayRatio;
    sourceX = (video.videoWidth - sourceWidth) / 2;
  } else {
    sourceHeight = video.videoWidth / displayRatio;
    sourceY = (video.videoHeight - sourceHeight) / 2;
  }
  return { displayRatio, sourceX, sourceY, sourceWidth, sourceHeight };
}

export function captureVisibleFrame(video: HTMLVideoElement): string {
  const crop = visibleVideoCrop(video);
  const canvas = document.createElement('canvas');
  const maxWidth = 1024;
  canvas.width = Math.min(maxWidth, Math.round(crop.sourceWidth));
  canvas.height = Math.round(canvas.width / crop.displayRatio);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('无法读取当前画面，请再试一次。');
  context.drawImage(video, crop.sourceX, crop.sourceY, crop.sourceWidth, crop.sourceHeight, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.84);
}

export function pointFocusBox(point: Point): BoundingBox {
  const size = 0.36;
  return {
    x: Math.min(1 - size, Math.max(0, point.x - size / 2)),
    y: Math.min(1 - size, Math.max(0, point.y - size / 2)),
    width: size,
    height: size,
  };
}

export function captureFocusSample(video: HTMLVideoElement, point: Point, size = 24): Uint8ClampedArray {
  const crop = visibleVideoCrop(video);
  const box = pointFocusBox(point);
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) throw new Error('无法读取当前画面，请再试一次。');
  context.drawImage(
    video,
    crop.sourceX + box.x * crop.sourceWidth,
    crop.sourceY + box.y * crop.sourceHeight,
    box.width * crop.sourceWidth,
    box.height * crop.sourceHeight,
    0,
    0,
    size,
    size,
  );
  return context.getImageData(0, 0, size, size).data;
}

export function isStableFocusSample(previous: Uint8ClampedArray, current: Uint8ClampedArray): boolean {
  if (!previous.length || previous.length !== current.length || previous.length % 4 !== 0) return false;
  let totalDifference = 0;
  let changedPixels = 0;
  const pixelCount = previous.length / 4;
  for (let index = 0; index < previous.length; index += 4) {
    const difference = (Math.abs(previous[index] - current[index])
      + Math.abs(previous[index + 1] - current[index + 1])
      + Math.abs(previous[index + 2] - current[index + 2])) / 3;
    totalDifference += difference;
    if (difference > 28) changedPixels += 1;
  }
  return totalDifference / pixelCount <= 10 && changedPixels / pixelCount <= 0.12;
}

export function eventToNormalizedPoint(event: React.PointerEvent<HTMLElement>): Point {
  const rect = event.currentTarget.getBoundingClientRect();
  return {
    x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
    y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
  };
}
