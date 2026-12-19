import { useCallback, useEffect, useRef, useState } from 'react';
import { Mic, Play, RefreshCw, Trash2 } from 'lucide-react';
import type { AppConfig } from '../lib/types';
import type { RecordingConsent } from '../lib/recordingPrivacy';
import { fetchRecordingBlob, fetchRecordingCatalog, type RecordingCatalog, type RecordingEntry } from '../lib/recordingClient';
import { deleteAllRecordingData, recordingUploadQueue, retryRecordingsNow } from '../lib/recordingService';

interface RecordingSettingsProps {
  open: boolean;
  config: AppConfig | null;
  parentConsent: boolean;
  consent: RecordingConsent | null;
  onConsent: (accepted: boolean) => boolean;
}

export function RecordingSettings({ open, config, parentConsent, consent, onConsent }: RecordingSettingsProps) {
  const [promptOpen, setPromptOpen] = useState(false);
  const [catalog, setCatalog] = useState<RecordingCatalog | null>(null);
  const [pending, setPending] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [playback, setPlayback] = useState<{ key: string; url: string } | null>(null);
  const playbackUrlRef = useRef<string | null>(null);
  const local = config?.deploymentMode !== 'netlify';
  const available = local && config?.passphraseRequired === true;

  const clearPlayback = useCallback(() => {
    if (playbackUrlRef.current) URL.revokeObjectURL(playbackUrlRef.current);
    playbackUrlRef.current = null;
    setPlayback(null);
  }, []);

  const load = useCallback(async () => {
    if (!open || !available) return;
    try {
      const [nextCatalog, queued] = await Promise.all([fetchRecordingCatalog(), recordingUploadQueue.all()]);
      setCatalog(nextCatalog);
      setPending(queued.length);
      setError('');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '暂时无法读取录音。');
    }
  }, [available, open]);

  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (!open) clearPlayback(); }, [clearPlayback, open]);
  useEffect(() => () => {
    if (playbackUrlRef.current) URL.revokeObjectURL(playbackUrlRef.current);
  }, []);

  if (!local) return null;

  const play = async (entry: RecordingEntry) => {
    clearPlayback();
    setError('');
    try {
      const url = URL.createObjectURL(await fetchRecordingBlob(entry));
      playbackUrlRef.current = url;
      setPlayback({ key: entry.key, url });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '录音回放失败。');
    }
  };

  const removeAll = async (disable: boolean) => {
    if (!window.confirm(disable ? '关闭录音并删除浏览器待上传队列和笔记本硬盘上的全部录音？已备份到移动硬盘的副本不会自动删除。' : '删除浏览器待上传队列和笔记本硬盘上的全部录音？')) return;
    clearPlayback();
    setBusy(true);
    setError('');
    if (disable) onConsent(false);
    try {
      await deleteAllRecordingData();
      setCatalog({ recordings: [], totalBytes: 0, limitBytes: 5 * 1024 ** 3, overLimit: false });
      setPending(0);
    } catch (cause) {
      await recordingUploadQueue.clear().catch(() => undefined);
      setPending(0);
      setError(`${disable ? '录音已关闭，本机队列已清空；' : ''}${cause instanceof Error ? cause.message : '硬盘录音删除失败。'}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="settings-section recording-settings" aria-label="宝贝短录音">
      <div className="setting-title-row"><div><h3>宝贝短录音</h3><p>默认关闭；只保存检测到孩子出声前后各 5 秒的片段，不保存整场录音</p></div></div>
      {!available && <p className="recording-warning">请先在笔记本服务端配置家庭访问口令，才能开启、上传或回放录音。</p>}
      <label className="consent-row">
        <input
          type="checkbox"
          checked={Boolean(consent)}
          disabled={!parentConsent || !available || busy}
          onChange={(event) => {
            if (event.target.checked) setPromptOpen(true);
            else void removeAll(true);
          }}
        />
        <span><strong>保存宝贝短录音到笔记本硬盘</strong><p>{consent ? `已于 ${new Date(consent.acceptedAt).toLocaleString()} 同意，文案版本 ${consent.version}；新授权在下一场实时学习生效。` : '开启前会单独说明采集内容、用途、保留期限和删除方式。'}</p></span>
      </label>
      {available && (
        <>
          <div className="recording-summary">
            <span>待上传 <strong>{pending}</strong> 段</span>
            <span>硬盘 <strong>{catalog?.recordings.length ?? '—'}</strong> 段</span>
            <button type="button" onClick={() => void load()} disabled={busy}><RefreshCw size={15} />刷新</button>
            {pending > 0 && <button type="button" onClick={() => void retryRecordingsNow().then(load).catch((cause) => setError(cause instanceof Error ? cause.message : '重试失败。'))} disabled={busy}>立即重试上传</button>}
          </div>
          {catalog?.overLimit && <p className="recording-warning" role="alert">录音已超过 5 GiB（当前 {(catalog.totalBytes / 1024 ** 3).toFixed(2)} GiB），请回放后删除或备份。</p>}
          {error && <p className="recording-error" role="alert">{error}</p>}
          {catalog?.recordings.length ? (
            <ul className="recording-list">
              {[...catalog.recordings].reverse().map((entry) => (
                <li key={entry.key}>
                  <div><strong>{entry.date} · {entry.sessionId}</strong><small>{entry.clip} · {(entry.size / 1024).toFixed(0)} KiB</small></div>
                  <button type="button" onClick={() => void play(entry)} aria-label={`回放 ${entry.date} ${entry.clip}`}><Play size={15} />回放</button>
                </li>
              ))}
            </ul>
          ) : <p className="parent-dashboard-empty">笔记本硬盘上还没有录音。</p>}
          {playback && <audio className="recording-playback" controls autoPlay src={playback.url} aria-label="回放所选宝贝录音" />}
          <button type="button" className="clear-learning-button" onClick={() => void removeAll(false)} disabled={busy || (!catalog?.recordings.length && pending === 0)}><Trash2 size={14} />删除全部录音</button>
          <p className="consent-note">录音每天自动清理 30 天前的片段。删除全部会清空此浏览器的待上传队列和笔记本硬盘；移动硬盘备份副本需另行删除。</p>
        </>
      )}
      {promptOpen && (
        <div className="recording-consent-backdrop">
          <section role="alertdialog" aria-modal="true" aria-labelledby="recording-consent-title" className="recording-consent-dialog">
            <div className="setting-title-row"><Mic size={22} /><h3 id="recording-consent-title">允许保存孩子的短录音？</h3></div>
            <p><strong>采集内容：</strong>实时学习时，麦克风检测到出声前后各 5 秒的声音；可能包含孩子、家长或附近环境声，不保存整场录音，也不包含芽芽的朗读音轨。</p>
            <p><strong>用途：</strong>仅供家长在这台应用的家长页回听，不用于声纹识别、声音复刻或模型训练。</p>
            <p><strong>保存位置与期限：</strong>片段先进入此浏览器的 IndexedDB 待上传队列，再保存到笔记本 <code>data/recordings/</code>；硬盘片段最多保留 30 天并每天自动清理。移动硬盘备份副本由家长另行管理。</p>
            <p><strong>删除方式：</strong>随时取消勾选即可关闭录音，并删除此浏览器待上传队列和笔记本硬盘上的全部录音；已经备份到其他磁盘的副本不会自动删除。</p>
            <div className="recording-consent-actions">
              <button type="button" onClick={() => setPromptOpen(false)}>取消</button>
              <button type="button" className="primary-small-button" onClick={() => { if (onConsent(true)) setPromptOpen(false); else setError('授权记录保存失败，请检查浏览器存储权限。'); }}>同意并开启</button>
            </div>
          </section>
        </div>
      )}
    </section>
  );
}
