import type { PointerEvent, RefObject } from 'react';
import { Camera, CameraOff, Hand, LoaderCircle, ScanLine, Sparkles } from 'lucide-react';
import { DemoScene } from './DemoScene';
import type { DemoObject } from '../lib/data';
import type { BoundingBox, Point } from '../lib/types';
import { eventToNormalizedPoint } from '../lib/media';

interface LearningStageProps {
  videoRef: RefObject<HTMLVideoElement | null>;
  liveActive: boolean;
  cameraEnabled: boolean;
  identifying: boolean;
  point: Point | null;
  bbox: BoundingBox | null;
  recognizedLabel: string;
  onToggleCamera: () => void;
  onPoint: (point: Point) => void;
  onDemoSelect: (object: DemoObject) => void;
}

export function LearningStage({
  videoRef,
  liveActive,
  cameraEnabled,
  identifying,
  point,
  bbox,
  recognizedLabel,
  onToggleCamera,
  onPoint,
  onDemoSelect,
}: LearningStageProps) {
  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!liveActive || identifying || (event.target as HTMLElement).closest('button')) return;
    onPoint(eventToNormalizedPoint(event));
  };

  return (
    <div
      className={`learning-stage ${liveActive ? 'has-live-video' : ''}`}
      onPointerDown={handlePointerDown}
      aria-label={liveActive ? '实时摄像头画面，点选要识别的物品' : '英语学习示例场景'}
    >
      <video ref={videoRef} className="camera-preview" muted playsInline autoPlay aria-label="后置摄像头预览" />
      {!liveActive && <DemoScene onSelect={onDemoSelect} />}
      {liveActive && !cameraEnabled && (
        <div className="camera-off-state"><CameraOff size={34} /><span>摄像头已关闭</span></div>
      )}

      <div className="stage-topbar">
        <span className={`stage-badge ${liveActive ? 'is-live' : ''}`}>
          <Sparkles size={14} />
          {liveActive ? 'AI 正在看' : '互动学习示例'}
        </span>
        {liveActive && (
          <button type="button" className="stage-icon-button" onClick={onToggleCamera} aria-label={cameraEnabled ? '关闭摄像头' : '打开摄像头'}>
            {cameraEnabled ? <Camera size={20} /> : <CameraOff size={20} />}
          </button>
        )}
      </div>

      {point && liveActive && (
        <span className="point-marker" style={{ left: `${point.x * 100}%`, top: `${point.y * 100}%` }} aria-hidden="true"><i /></span>
      )}
      {bbox && liveActive && (
        <div
          className="recognition-box"
          style={{ left: `${bbox.x * 100}%`, top: `${bbox.y * 100}%`, width: `${bbox.width * 100}%`, height: `${bbox.height * 100}%` }}
        >
          <span>{recognizedLabel}</span><i /><i /><i /><i />
        </div>
      )}
      {identifying && (
        <div className="identifying-state" role="status">
          <span className="scan-illustration"><ScanLine size={34} /><LoaderCircle className="spin" size={18} /></span>
          <strong>芽芽正在仔细看…</strong>
        </div>
      )}
      <div className="stage-guide">
        <Hand size={18} />
        <span>{liveActive ? '指一指，或点一下物品，再按“识物”' : '小手指一指，新单词就出现啦'}</span>
      </div>
    </div>
  );
}
