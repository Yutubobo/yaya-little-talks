import { useCallback, useEffect, useRef, useState } from 'react';
import { Baby, Bell, ChevronLeft, CircleAlert, Mic, Play, RefreshCw, Square, Sun, Trash2 } from 'lucide-react';
import { useBabySprite } from '../hooks/useBabySprite';
import { fetchRecordingBlob, fetchRecordingCatalog, type RecordingCatalog } from '../lib/recordingClient';
import { SPRITE_SESSION_PREFIX } from '../lib/recordingQueue';
import { deleteSpriteRecordingData, enqueueRecording, recordingUploadQueue } from '../lib/recordingService';
import type { NewQueuedRecording } from '../lib/recordingQueue';
import type { SpriteConsent } from '../lib/spritePrivacy';
import { loadSpriteTimeline, recordSpriteClip, recordSpriteInterruption, removeSpriteClipEvents, type SpriteTimelineEvent } from '../lib/spriteTimeline';
import type { AppConfig } from '../lib/types';

interface SpritePanelProps {
  config: AppConfig | null;
  consent: SpriteConsent | null;
  onConsent: (accepted: boolean) => SpriteConsent | null;
  onExit: () => void;
}

export function SpritePanel({ config, consent, onConsent, onExit }: SpritePanelProps) {
  const [promptOpen, setPromptOpen] = useState(false);
  const [adultsAcknowledged, setAdultsAcknowledged] = useState(false);
  const [catalog, setCatalog] = useState<RecordingCatalog | null>(null);
  const [events, setEvents] = useState<SpriteTimelineEvent[]>(loadSpriteTimeline);
  const [pending, setPending] = useState(0);
  const [busy, setBusy] = useState(false);
  const [localError, setLocalError] = useState('');
  const [playback, setPlayback] = useState<{ id: string; url: string } | null>(null);
  const playbackUrlRef = useRef<string | null>(null);
  const local = config?.deploymentMode !== 'netlify';
  const available = local && config?.passphraseRequired === true;

  const clearPlayback = useCallback(() => {
    if (playbackUrlRef.current) URL.revokeObjectURL(playbackUrlRef.current);
    playbackUrlRef.current = null;
    setPlayback(null);
  }, []);

  const load = useCallback(async () => {
    if (!available) return;
    try {
      const [next, queued] = await Promise.all([fetchRecordingCatalog(), recordingUploadQueue.all()]);
      const recordings = next.recordings.filter((entry) => entry.sessionId.startsWith(SPRITE_SESSION_PREFIX));
      setCatalog({ ...next, recordings });
      setPending(queued.filter((item) => item.sessionId.startsWith(SPRITE_SESSION_PREFIX)).length);
      const stored = loadSpriteTimeline();
      const known = new Set(stored.map((event) => event.key).filter(Boolean));
      const recovered = recordings.filter((entry) => !known.has(entry.key)).map((entry) => ({
        id: `disk_${entry.key}`,
        type: 'cry' as const,
        at: entry.modifiedAt,
        key: entry.key,
      }));
      setEvents([...stored, ...recovered].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)));
      setLocalError('');
    } catch (cause) {
      setLocalError(cause instanceof Error ? cause.message : '暂时无法读取家长时间线。');
    }
  }, [available]);

  const onClip = useCallback(async (clip: NewQueuedRecording) => {
    try {
      await enqueueRecording(clip);
      setEvents(recordSpriteClip(clip));
      await load();
    } catch (cause) {
      setLocalError(cause instanceof Error ? cause.message : '片段未能保存到本机队列。');
    }
  }, [load]);
  const onInterrupted = useCallback(() => {
    setEvents(recordSpriteInterruption());
  }, []);
  const sprite = useBabySprite({ onClip, onInterrupted });

  useEffect(() => { void load(); }, [load]);
  useEffect(() => () => {
    if (playbackUrlRef.current) URL.revokeObjectURL(playbackUrlRef.current);
  }, []);

  const begin = () => {
    setLocalError('');
    if (!consent) {
      setAdultsAcknowledged(false);
      setPromptOpen(true);
      return;
    }
    void sprite.start(consent);
  };

  const accept = () => {
    const next = onConsent(true);
    if (!next) {
      setLocalError('授权记录保存失败，请检查浏览器存储权限。');
      return;
    }
    setPromptOpen(false);
    setAdultsAcknowledged(false);
    void sprite.start(next);
  };

  const play = async (event: SpriteTimelineEvent) => {
    if (!event.key) return;
    clearPlayback();
    setLocalError('');
    try {
      const queued = (await recordingUploadQueue.all()).find((item) => item.key === event.key);
      let blob = queued?.blob;
      if (!blob) {
        const entry = catalog?.recordings.find((item) => item.key === event.key);
        if (!entry) throw new Error('片段还没有上传到笔记本，暂时不能回放。');
        blob = await fetchRecordingBlob(entry);
      }
      const url = URL.createObjectURL(blob);
      playbackUrlRef.current = url;
      setPlayback({ id: event.id, url });
    } catch (cause) {
      setLocalError(cause instanceof Error ? cause.message : '片段回放失败。');
    }
  };

  const removeAll = async (revoke: boolean) => {
    if (!window.confirm('删除萌宝精灵在此浏览器的待上传片段和笔记本硬盘上的全部片段？芽芽老师的短录音不受影响；移动硬盘备份副本需另行删除。')) return;
    sprite.stop();
    clearPlayback();
    setBusy(true);
    setLocalError('');
    await sprite.settle();
    if (revoke) onConsent(false);
    try {
      await deleteSpriteRecordingData();
    } catch (cause) {
      setLocalError(cause instanceof Error ? cause.message : '笔记本片段删除失败。');
    }
    setEvents(removeSpriteClipEvents());
    await load();
    setBusy(false);
  };

  const hasClips = pending > 0 || Boolean(catalog?.recordings.length) || events.some((event) => event.type === 'cry');

  return (
    <main className="sprite-page">
      <section className="sprite-hero" aria-labelledby="sprite-title">
        <div className="sprite-heading">
          <span className="sprite-mark"><Baby size={30} /></span>
          <div><span className="eyebrow">MENGBAO SPRITE</span><h1 id="sprite-title">萌宝精灵</h1><p>独立的本机前台声音提醒，与芽芽老师使用不同授权和开关。</p></div>
        </div>
        <button type="button" className="sprite-back" onClick={() => { sprite.stop(); clearPlayback(); onExit(); }}><ChevronLeft size={17} />返回芽芽老师</button>
      </section>

      <section className="sprite-foreground-notice" aria-label="前台使用限制">
        <Sun size={24} />
        <div><strong>本功能只在“应用在前台且屏幕常亮”时有效。</strong><p>iOS Safari 一离开标签页就停止麦克风和摄像头采集（track 可能静默且不抛错），锁屏或切后台时页面会挂起。页面隐藏会立即停止检测、释放麦克风，并记录“监控中断”；不会自动恢复。</p><p><strong>这不是安全保证，也不能替代看护。</strong>本地粗判可能误报或漏报，请家长始终自行照看孩子。</p></div>
      </section>

      <div className="sprite-layout">
        <section className="sprite-control-card" aria-label="萌宝精灵控制">
          <div className="setting-title-row"><div><h2>前台声音粗判</h2><p>默认关闭；授权本身不会开始采集，只有点击下方开关才请求权限。</p></div><span className={`sprite-state ${sprite.active ? 'active' : ''}`}>{sprite.active ? '前台运行中' : '已关闭'}</span></div>
          {!available && <p className="recording-warning">萌宝精灵只使用笔记本 Node 本机存储。请先配置家庭访问口令；云端 Functions 不保存这些片段。</p>}
          <p className="sprite-adult-notice"><CircleAlert size={17} />持续采集可能录到家里其他成人的声音，<strong>所有同住成人必须知情同意</strong>。未授权时不会请求麦克风、创建录音器或上传任何音频。</p>
          {consent && <p className="sprite-consent-fact">独立同意书记录：{new Date(consent.acceptedAt).toLocaleString()} · 文案版本 {consent.version} · 已确认同住成人知情</p>}
          <div className="sprite-status" role="status"><Mic size={19} /><span>{sprite.status}</span></div>
          {(sprite.error || localError) && <p className="recording-error" role="alert">{sprite.error || localError}</p>}
          {!sprite.active ? (
            <button type="button" className="sprite-primary" onClick={begin} disabled={!available || sprite.starting || busy} aria-label="萌宝精灵独立开关"><Mic size={20} />{sprite.starting ? '正在开启…' : consent ? '开启前台聆听' : '阅读独立同意书并开启'}</button>
          ) : (
            <button type="button" className="sprite-stop" onClick={sprite.stop}><Square size={18} fill="currentColor" />一键关闭</button>
          )}
          <div className="sprite-notification-note"><Bell size={17} /><p>前台检测到疑似哭声时会尝试发送系统通知。iOS 后台推送需先“添加到主屏幕”，并需另行实现推送服务；<strong>本阶段不提供后台推送或后台检测</strong>。拒绝通知权限不影响时间线记录。</p></div>
        </section>

        <section className="sprite-capabilities" aria-label="检测能力范围">
          <article><strong>疑似哭声</strong><p>仅用本机 Web Audio 的音量和频谱规则粗判，预留后续本地模型接口；本阶段不引入 TF.js。只有触发后的 10 秒进入 IndexedDB 队列，再保存到笔记本硬盘，原始连续流不上传。</p></article>
          <article><strong>疑似不当语言：本阶段留空</strong><p>尚未接入可验证的纯端上连续中文转写。为避免家庭对话的隐私风险，不使用云端连续转写，因此本阶段不会生成此类提醒。</p></article>
          <article><strong>摔倒：本阶段不做</strong><p>持续视频分析耗电大，需要摄像头始终对准孩子，且误报较多；本产品当前不请求摄像头，也不提供摔倒判断。</p></article>
        </section>
      </div>

      <section className="sprite-timeline" aria-label="萌宝精灵家长时间线">
        <div className="setting-title-row"><div><h2>家长时间线</h2><p>时间、类型与回放只给家长查看；待上传片段可从当前浏览器回放。</p></div><button type="button" className="preview-button" onClick={() => void load()} disabled={!available || busy}><RefreshCw size={14} />刷新</button></div>
        <div className="recording-summary"><span>待上传 <strong>{pending}</strong> 段</span><span>笔记本 <strong>{catalog?.recordings.length ?? '—'}</strong> 段</span><span>中断记录保留，不含音频</span></div>
        {catalog?.overLimit && <p className="recording-warning" role="alert">本机录音总量已超过 5 GiB，请检查并清理不需要的片段。</p>}
        {events.length ? (
          <ul className="sprite-event-list">
            {events.map((event) => (
              <li key={event.id}>
                <span className={`sprite-event-dot ${event.type}`} />
                <div><strong>{event.type === 'cry' ? `疑似哭声${event.durationMs ? ` · ${Math.round(event.durationMs / 1000)} 秒` : ''}` : '监控中断'}</strong><time dateTime={event.at}>{new Date(event.at).toLocaleString()}</time>{event.type === 'interrupted' && <small>页面隐藏、锁屏或常亮失效后已停止；需家长手动重新开启。</small>}</div>
                {event.type === 'cry' && <button type="button" onClick={() => void play(event)} aria-label={`回放疑似哭声 ${event.at}`}><Play size={15} />回放</button>}
              </li>
            ))}
          </ul>
        ) : <p className="parent-dashboard-empty">还没有片段或中断记录。</p>}
        {playback && <audio className="recording-player" controls autoPlay src={playback.url} aria-label="回放所选萌宝精灵片段" />}
        <div className="sprite-delete-actions">
          <button type="button" className="clear-learning-button" onClick={() => void removeAll(false)} disabled={busy || !available || !hasClips}><Trash2 size={14} />一键删除全部片段</button>
          {consent && <button type="button" className="clear-learning-button" onClick={() => void removeAll(true)} disabled={busy}>撤回独立授权并删除片段</button>}
        </div>
      </section>

      {promptOpen && (
        <div className="sprite-consent-backdrop">
          <section role="alertdialog" aria-modal="true" aria-labelledby="sprite-consent-title" className="sprite-consent-dialog">
            <span className="eyebrow">独立授权 · 不包含芽芽老师授权</span><h2 id="sprite-consent-title">开启萌宝精灵前，请所有同住成人知情</h2>
            <ul>
              <li><strong>采集内容：</strong>开启后在本机持续分析麦克风音量和频谱，可能录到孩子、家长及其他同住成人；疑似哭声触发后才保存随后 10 秒音频，不保存或上传原始连续流。</li>
              <li><strong>用途与位置：</strong>仅用于本机粗判、前台通知和家长时间线回放。片段先进入当前浏览器 IndexedDB，再保存到笔记本 <code>data/recordings/</code>，沿用 30 天自动清理。</li>
              <li><strong>平台边界：</strong>iOS Safari 离开标签页会停止麦克风和摄像头采集，锁屏或切后台会挂起页面；只有应用在前台且屏幕常亮时才有效。页面隐藏会停止并记录“监控中断”。</li>
              <li><strong>能力边界：</strong>不是安全保证，不能替代看护；可能误报或漏报。不做云端连续转写，本阶段不提供不当语言或摔倒检测。</li>
              <li><strong>关闭与删除：</strong>家长可一键关闭，也可一键删除当前浏览器队列和笔记本上的萌宝精灵片段；移动硬盘备份副本需另行删除。</li>
            </ul>
            <label className="sprite-adult-checkbox"><input type="checkbox" checked={adultsAcknowledged} onChange={(event) => setAdultsAcknowledged(event.target.checked)} /><span>我是家长或监护人，已向所有同住成人说明持续端上分析、10 秒片段保存与删除方式，并取得他们的知情同意。</span></label>
            <div className="recording-dialog-actions"><button type="button" onClick={() => setPromptOpen(false)}>取消</button><button type="button" className="primary-small-button" onClick={accept} disabled={!adultsAcknowledged}>同意并开启</button></div>
          </section>
        </div>
      )}
    </main>
  );
}
