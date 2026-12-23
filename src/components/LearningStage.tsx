import { useEffect, useRef, useState, type PointerEvent, type RefObject } from 'react';
import { Camera, CameraOff, Hand, LoaderCircle, ScanLine, Sparkles } from 'lucide-react';
import { DemoScene } from './DemoScene';
import type { DemoObject } from '../lib/data';
import type { BoundingBox, Point } from '../lib/types';
import {
  captureFocusSample,
  evaluateFocusWindow,
  eventToNormalizedPoint,
  FOCUS_SAMPLE_MS,
  FOCUS_WINDOW_MS,
  isStableFocusSample,
  pointFocusBox,
  type FocusMotionSample,
} from '../lib/media';

interface LearningStageProps {
  videoRef: RefObject<HTMLVideoElement | null>;
  liveActive: boolean;
  cameraEnabled: boolean;
  voiceOnly: boolean;
  identifying: boolean;
  point: Point | null;
  bbox: BoundingBox | null;
  recognizedLabel: string;
  onToggleCamera: () => void;
  onPoint: (point: Point) => void;
  onStablePoint: () => void;
  onDemoSelect: (object: DemoObject) => void;
}

export function LearningStage({
  videoRef,
  liveActive,
  cameraEnabled,
  voiceOnly,
  identifying,
  point,
  bbox,
  recognizedLabel,
  onToggleCamera,
  onPoint,
  onStablePoint,
  onDemoSelect,
}: LearningStageProps) {
  const [focusProgress, setFocusProgress] = useState(0);
  const [focusMoving, setFocusMoving] = useState(false);
  const consumedPointRef = useRef<Point | null>(null);
  const retryCountRef = useRef(0);
  const wasIdentifyingRef = useRef(false);
  const retryTimerRef = useRef<number | null>(null);
  const [retryTick, setRetryTick] = useState(0);

  useEffect(() => {
    consumedPointRef.current = null;
    retryCountRef.current = 0;
    wasIdentifyingRef.current = false;
    if (retryTimerRef.current !== null) {
      window.clearTimeout(retryTimerRef.current);
      retryTimerRef.current = null;
    }
    setFocusProgress(0);
    setFocusMoving(false);
  }, [point]);

  useEffect(() => {
    if (!point || !liveActive || !cameraEnabled) return;
    if (identifying) {
      consumedPointRef.current = point;
      wasIdentifyingRef.current = true;
      return;
    }
    if (consumedPointRef.current === point) {
      // 识别失败/unclear 后自动重试一次（不改变成功路径：成功后 App 会 setPoint(null)）。
      if (wasIdentifyingRef.current && retryCountRef.current < 1) {
        wasIdentifyingRef.current = false;
        retryTimerRef.current = window.setTimeout(() => {
          retryTimerRef.current = null;
          if (consumedPointRef.current === point) {
            retryCountRef.current += 1;
            consumedPointRef.current = null;
            setRetryTick((value) => value + 1);
          }
        }, 900);
        return () => {
          if (retryTimerRef.current !== null) {
            window.clearTimeout(retryTimerRef.current);
            retryTimerRef.current = null;
          }
        };
      }
      return;
    }
    let previous: Uint8ClampedArray | null = null;
    let samples: FocusMotionSample[] = [];
    let stopped = false;
    let timer: number | null = null;
    const sample = () => {
      if (stopped || !videoRef.current) return;
      const now = performance.now();
      let current: Uint8ClampedArray;
      try {
        current = captureFocusSample(videoRef.current, point);
      } catch {
        previous = null;
        samples = [];
        setFocusProgress(0);
        setFocusMoving(false);
        return;
      }
      if (!previous) {
        previous = current;
        return;
      }
      const stable = isStableFocusSample(previous, current);
      previous = current;
      samples.push({ at: now, stable });
      samples = samples.filter((sample) => now - sample.at <= FOCUS_WINDOW_MS);
      const evaluation = evaluateFocusWindow(samples, now);
      setFocusMoving(evaluation.moving);
      setFocusProgress(evaluation.progress);
      if (!evaluation.ready) return;
      stopped = true;
      consumedPointRef.current = point;
      if (timer !== null) window.clearInterval(timer);
      onStablePoint();
    };
    sample();
    timer = window.setInterval(sample, FOCUS_SAMPLE_MS);
    return () => {
      stopped = true;
      if (timer !== null) window.clearInterval(timer);
    };
  }, [cameraEnabled, identifying, liveActive, onStablePoint, point, retryTick, videoRef]);

  const focusBox = point ? pointFocusBox(point) : null;
  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (!liveActive || !cameraEnabled || identifying || (event.target as HTMLElement).closest('button')) return;
    onPoint(eventToNormalizedPoint(event));
  };

  return (
    <div
      className={`learning-stage ${liveActive ? 'has-live-video' : ''}`}
      onPointerDown={handlePointerDown}
      aria-label={liveActive ? (voiceOnly ? '实时语音模式，未启用摄像头' : '实时摄像头画面，点选要识别的物品') : '英语学习示例场景'}
    >
      <video ref={videoRef} className="camera-preview" muted playsInline autoPlay aria-label={voiceOnly ? '纯语音模式不显示摄像头画面' : '后置摄像头预览'} />
      {!liveActive && <DemoScene onSelect={onDemoSelect} />}
      {liveActive && voiceOnly && (
        <div className="camera-off-state"><CameraOff size={34} /><span>纯语音模式（未启用摄像头）</span></div>
      )}
      {liveActive && !voiceOnly && !cameraEnabled && (
        <div className="camera-off-state"><CameraOff size={34} /><span>摄像头已关闭</span></div>
      )}

      <div className="stage-topbar">
        <span className={`stage-badge ${liveActive ? 'is-live' : ''}`}>
          <Sparkles size={14} />
          {liveActive ? (voiceOnly ? 'AI 正在听' : 'AI 正在看') : '互动学习示例'}
        </span>
        {liveActive && !voiceOnly && (
          <button type="button" className="stage-icon-button" onClick={onToggleCamera} aria-label={cameraEnabled ? '关闭摄像头' : '打开摄像头'}>
            {cameraEnabled ? <Camera size={20} /> : <CameraOff size={20} />}
          </button>
        )}
      </div>

      {focusBox && liveActive && cameraEnabled && (
        <div
          className={`focus-box ${focusMoving ? 'is-moving' : ''} ${identifying ? 'is-identifying' : ''}`}
          style={{ left: `${focusBox.x * 100}%`, top: `${focusBox.y * 100}%`, width: `${focusBox.width * 100}%`, height: `${focusBox.height * 100}%` }}
          role="status"
          aria-label="点选取景框"
        >
          <span>{identifying ? '正在识别这个区域' : focusMoving ? '物品在动，再稳一点' : '稳住物品，约半秒自动识别'}</span>
          {!identifying && <b aria-hidden="true"><i style={{ width: `${focusProgress * 100}%` }} /></b>}
        </div>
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
        {liveActive && voiceOnly ? <CameraOff size={18} /> : <Hand size={18} />}
        <span>{liveActive ? (voiceOnly ? '纯语音模式：只用麦克风，不启用摄像头' : '点一下物品，稳住约半秒自动识别') : '小手指一指，新单词就出现啦'}</span>
      </div>
    </div>
  );
}
