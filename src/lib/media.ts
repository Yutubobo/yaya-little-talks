import type { Point } from './types';

export function cameraErrorMessage(error: unknown): string {
  if (!(error instanceof DOMException)) return '摄像头或麦克风暂时没有准备好，请再试一次。';
  if (error.name === 'NotAllowedError' || error.name === 'SecurityError') {
    return '请允许使用摄像头和麦克风。iPhone 或 iPad 可在 Safari 网站设置中重新开启权限。';
  }
  if (error.name === 'NotFoundError' || error.name === 'OverconstrainedError') {
    return '没有找到可用的摄像头或麦克风，请检查设备后重试。';
  }
  if (error.name === 'NotReadableError') return '摄像头或麦克风正被其他应用占用，请关闭其他应用后重试。';
  return '摄像头或麦克风启动失败，请检查权限与网络后重试。';
}

export function assertSecureMediaContext(): void {
  if (!window.isSecureContext) {
    throw new Error('iPhone 和 iPad 需要通过 HTTPS 打开才能使用摄像头和麦克风。');
  }
  if (!navigator.mediaDevices?.getUserMedia || !window.RTCPeerConnection) {
    throw new Error('当前浏览器不支持实时音视频，请使用新版 Safari。');
  }
}

export function captureVisibleFrame(video: HTMLVideoElement): string {
  if (!video.videoWidth || !video.videoHeight) throw new Error('画面还没有准备好，请等一等再试。');
  const container = video.parentElement;
  if (!container) throw new Error('画面还没有准备好，请等一等再试。');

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

  const canvas = document.createElement('canvas');
  const maxWidth = 1024;
  canvas.width = Math.min(maxWidth, Math.round(sourceWidth));
  canvas.height = Math.round(canvas.width / displayRatio);
  const context = canvas.getContext('2d');
  if (!context) throw new Error('无法读取当前画面，请再试一次。');
  context.drawImage(video, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', 0.84);
}

export function eventToNormalizedPoint(event: React.PointerEvent<HTMLElement>): Point {
  const rect = event.currentTarget.getBoundingClientRect();
  return {
    x: Math.min(1, Math.max(0, (event.clientX - rect.left) / rect.width)),
    y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
  };
}
