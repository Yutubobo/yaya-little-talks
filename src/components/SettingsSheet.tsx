import { useEffect, useRef } from 'react';
import { Check, Database, Globe2, LockKeyhole, Plus, Share, ShieldCheck, Speaker, Trash2, X } from 'lucide-react';
import { SPEEDS, VOICES } from '../lib/data';
import type { AppConfig, SpeechSpeed, TutorSettings, VoiceId } from '../lib/types';

interface SettingsSheetProps {
  open: boolean;
  settings: TutorSettings;
  config: AppConfig | null;
  secure: boolean;
  speaking: boolean;
  learningCardCount: number;
  onClearLearning: () => void;
  onClose: () => void;
  onVoice: (voice: VoiceId) => void;
  onSpeed: (speed: SpeechSpeed) => void;
  onPreview: () => void;
}

export function SettingsSheet({ open, settings, config, secure, speaking, learningCardCount, onClearLearning, onClose, onVoice, onSpeed, onPreview }: SettingsSheetProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={dialogRef}
      className="settings-dialog"
      aria-labelledby="settings-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === dialogRef.current) onClose(); }}
    >
      <div className="settings-sheet">
        <header className="settings-header">
          <div><span className="eyebrow">GROWN-UPS' CORNER</span><h2 id="settings-title">家长小设置</h2><p>选一个宝贝听着舒服的声音。</p></div>
          <button type="button" className="close-button" onClick={onClose} aria-label="关闭设置"><X size={22} /></button>
        </header>

        <section className="settings-section">
          <div className="setting-title-row"><div><h3>芽芽的声音</h3><p>实时对话与点读使用同一音色</p></div>
            <button type="button" className="preview-button" onClick={onPreview} disabled={speaking}><Speaker size={17} />{speaking ? '正在试听' : '试听声音'}</button>
          </div>
          <div className="voice-grid">
            {VOICES.map((voice) => (
              <button type="button" key={voice.id} className={`voice-option ${settings.voice === voice.id ? 'selected' : ''}`} onClick={() => onVoice(voice.id)} aria-pressed={settings.voice === voice.id}>
                <span className={`voice-avatar voice-${voice.id.toLowerCase()}`}>{voice.name.slice(0, 1)}</span>
                <span><strong>{voice.name}</strong><small>{voice.description}</small></span>
                <i className="voice-check">{settings.voice === voice.id && <Check size={14} />}</i>
              </button>
            ))}
          </div>
        </section>

        <section className="settings-section">
          <div className="setting-title-row"><div><h3>英语示范语速</h3><p>点读同步降速；实时对话由芽芽控制节奏</p></div></div>
          <div className="speed-options">
            {SPEEDS.map((speed) => (
              <button type="button" key={speed.id} className={settings.speed === speed.id ? 'selected' : ''} onClick={() => onSpeed(speed.id)} aria-pressed={settings.speed === speed.id}>
                <span className="speed-bars"><i /><i /><i /></span><strong>{speed.name}</strong><small>{speed.description}</small>
              </button>
            ))}
          </div>
        </section>

        <section className="settings-section settings-info-section">
          <h3>设备与隐私</h3>
          <div className="info-row"><ShieldCheck size={20} /><div><strong>{secure ? '当前是安全连接' : '当前未启用 HTTPS'}</strong><p>{secure ? '摄像头与麦克风仅在你主动开始后使用，结束即停止。' : 'iPhone / iPad 真机需要 HTTPS 才能开启摄像头和麦克风。'}</p></div></div>
          <div className="info-row"><LockKeyhole size={20} /><div><strong>不在浏览器保存音视频</strong><p>实时画面和声音经服务端安全转发至阿里云百炼；API Key 不会发送到浏览器。</p></div></div>
          <div className="info-row"><Database size={20} /><div><strong>学习记忆仅在这台设备</strong><p>保存 {learningCardCount} 张物品卡和练习次数，不保存原始音视频或完整对话。</p><button type="button" className="clear-learning-button" onClick={onClearLearning} disabled={learningCardCount === 0}><Trash2 size={14} />清空学习记忆</button></div></div>
          <div className="info-row"><Plus size={20} /><div><strong>添加到 iPhone / iPad 主屏幕</strong><p className="inline-help">在 Safari 点 <Share size={15} /> 分享，再选“添加到主屏幕”。横屏、竖屏都可以使用。</p></div></div>
        </section>

        <footer className="settings-footer">
          <span><Globe2 size={15} />{config?.configured ? `百炼 · ${config.region}` : '未配置密钥 · 当前可体验演示'}</span>
          <button type="button" className="primary-small-button" onClick={onClose}>完成</button>
        </footer>
      </div>
    </dialog>
  );
}
