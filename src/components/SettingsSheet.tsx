import { useEffect, useRef, useState } from 'react';
import { BookOpen, Check, Database, Download, Globe2, LockKeyhole, Plus, Search, Server, Share, ShieldCheck, Speaker, Trash2, Upload, X } from 'lucide-react';
import { AGE_DESCRIPTION, AGE_LABEL } from '../lib/ageProfile';
import { DEFAULT_PLAY_MODES, LESSON_SENTENCE_COUNT_OPTIONS, SESSION_MINUTE_OPTIONS, SPEEDS, VOICES } from '../lib/data';
import { BOOK_PATTERNS } from '../lib/bookPatterns';
import { TALKER_MODEL_OPTIONS, describeModel, isTalkerModel } from '../lib/modelInfo';
import type { TalkerModel } from '../lib/modelInfo';
import type { BookEntry, BookPage } from '../lib/books';
import type { AppConfig, DefaultPlayMode, LessonSentenceCount, SessionMinutes, SpeechSpeed, TutorSettings, VoiceId } from '../lib/types';
import type { CurriculumState } from '../lib/curriculum';
import { getCurrentUnit, stageForAge } from '../lib/curriculum';
import type { DailyPlan } from '../lib/dailyPlan';
import { SESSION_MOVES, type SessionMode, type SessionMove, type SessionMoveCounts, type SessionRecord, type SpeakEventKind } from '../lib/sessions';
import { cumulativeMilestones, sevenDayTrend, summarizeToday, wordId } from '../lib/milestones';
import { getPerformanceRecords, talkFallbackStats, type PerformanceRecord } from '../lib/performance';
import { RecordingSettings } from './RecordingSettings';
import type { RecordingConsent } from '../lib/recordingPrivacy';

const GUIDE_MODE_LABEL: Record<NonNullable<AppConfig['guideMode']>, string> = {
  js: '纯 JS 关键词检索',
  python: '本机 Python 向量检索',
  remote: '远程向量检索服务',
};

const MOVE_LABEL: Record<SessionMove, string> = {
  ack: '接住孩子',
  model: '示范',
  recast: '重述',
  expand: '扩展',
  action: '动作回合',
  next: '换句',
  wait: '等待',
  end: '收尾',
};

const MODE_LABEL: Record<SessionMode, string> = { realtime: '实时对话', audio: '音频课' };
const SPEAK_KIND_LABEL: Record<SpeakEventKind, string> = { target: '目标词', other: '其他词', vocalized: '出声' };

// 只列出真正发生过的动作；线上没有独立产出的动作不占位。
function describeMoves(counts: SessionMoveCounts | undefined): string {
  if (!counts) return '';
  const safe: SessionMoveCounts = counts;
  return SESSION_MOVES.filter((move) => safe[move] > 0).map((move) => `${MOVE_LABEL[move]} ${safe[move]}`).join('、');
}

interface SettingsSheetProps {
  open: boolean;
  settings: TutorSettings;
  config: AppConfig | null;
  secure: boolean;
  speaking: boolean;
  learningCardCount: number;
  parentConsent: boolean;
  onParentConsent: (accepted: boolean) => void;
  recordingConsent: RecordingConsent | null;
  onRecordingConsent: (accepted: boolean) => boolean;
  onClearLearning: () => void;
  onClose: () => void;
  onVoice: (voice: VoiceId) => void;
  onSpeed: (speed: SpeechSpeed) => void;
  onSessionMinutes: (minutes: SessionMinutes) => void;
  onBirthDate: (birthDate: string) => void;
  onWeeklyThemes: (themes: string[]) => void;
  onParticipationSignal: (enabled: boolean) => void;
  onListenOnly: (enabled: boolean) => void;
  onDefaultMode: (mode: DefaultPlayMode) => void;
  onLessonSentenceCount: (count: LessonSentenceCount) => void;
  onTalkerModel: (model: TalkerModel) => void;
  bookOptions: readonly { book: BookEntry; pages: readonly BookPage[] }[];
  onOpenBook: (book: BookEntry, pageIndex: number) => void;
  books: readonly BookEntry[];
  curriculum: CurriculumState;
  dailyPlan: DailyPlan | null;
  sessions: readonly SessionRecord[];
  onReviseSpeech: (startedAt: string, eventId: string, action: 'remove' | 'vocalized') => void;
  onAddParentSpeech: () => void;
  onUndoSpeechCorrection: () => void;
  canUndoSpeechCorrection: boolean;
  ageMonths: number;
  onExportBackup: () => void;
  onImportBackup: (file: File) => void;
  onPreview: () => void;
}

export function SettingsSheet({ open, settings, config, secure, speaking, learningCardCount, parentConsent, onParentConsent, recordingConsent, onRecordingConsent, onClearLearning, onClose, onVoice, onSpeed, onSessionMinutes, onBirthDate, onWeeklyThemes, onParticipationSignal, onListenOnly, onDefaultMode, onLessonSentenceCount, onTalkerModel, bookOptions, onOpenBook, books, curriculum, dailyPlan, sessions, onReviseSpeech, onAddParentSpeech, onUndoSpeechCorrection, canUndoSpeechCorrection, ageMonths, onExportBackup, onImportBackup, onPreview }: SettingsSheetProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const [bookSlug, setBookSlug] = useState('');
  const [bookPage, setBookPage] = useState(0);
  const [creditsOpen, setCreditsOpen] = useState(false);
  const [performanceRecords, setPerformanceRecords] = useState<PerformanceRecord[]>([]);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);
  // 降级率来自本机性能采样，打开设置时读一次即可；家长页不给孩子看。
  useEffect(() => {
    if (open) setPerformanceRecords(getPerformanceRecords());
  }, [open]);

  const selectedBook = bookOptions.find((option) => option.book.slug === bookSlug) ?? bookOptions[0] ?? null;
  const selectedPageIndex = selectedBook ? Math.min(bookPage, selectedBook.pages.length - 1) : 0;

  const weekStart = new Date();
  weekStart.setHours(0, 0, 0, 0);
  weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));
  const weekStartTime = weekStart.getTime();
  const weekStartDate = weekStart.toISOString().slice(0, 10);
  const weekSessions = sessions.filter((session) => Date.parse(session.startedAt) >= weekStartTime);
  const childUtterances = weekSessions.reduce((total, session) => total + session.childUtterances, 0);
  const sessionDurationMs = weekSessions.reduce((total, session) => total + session.durationMs, 0);
  const recentSessions = [...sessions].slice(-10).reverse();
  const now = new Date();
  const today = summarizeToday(sessions, now);
  const trend = sevenDayTrend(sessions, now);
  const cumulative = cumulativeMilestones(sessions, curriculum.records, now);
  const maxTrendUtterances = Math.max(1, ...trend.map((day) => day.childUtterances));
  const wordLabels = new Map((dailyPlan?.coreWords || []).map((word) => [wordId(word.en), `${word.en} · ${word.zh}`]));
  const labelWord = (id: string) => wordLabels.get(id) || id.replaceAll('-', ' ');
  const wordChips = (ids: readonly string[], empty: string) => ids.length
    ? <div className="parent-word-chips">{ids.map((id) => <span key={id}>{labelWord(id)}</span>)}</div>
    : <p className="parent-dashboard-empty">{empty}</p>;
  const weekSentences = new Map(curriculum.records
    .filter((record) => record.heardDates.some((date) => date >= weekStartDate))
    .map((record) => [record.sentenceId, { en: record.en, zh: record.zh, exposureCount: record.exposureCount }]));
  if (dailyPlan && dailyPlan.date >= weekStartDate) {
    dailyPlan.sentences.forEach((sentence) => {
      if (!weekSentences.has(sentence.id)) weekSentences.set(sentence.id, { en: sentence.en, zh: sentence.zh, exposureCount: 0 });
    });
  }
  const milestones = [
    ['第一次主动发声', curriculum.milestones.firstUtteranceAt],
    ['第一次连续说两个词', curriculum.milestones.firstTwoWordUtteranceAt],
    ['累计曝光 100 次', curriculum.milestones.hundredExposuresAt],
    ['完成第一个单元', curriculum.milestones.firstUnitCompletedAt],
  ].filter((entry): entry is [string, string] => Boolean(entry[1]));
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
          <div className="setting-title-row"><div><h3>孩子出生日期</h3><p>{AGE_DESCRIPTION}，按实际回应温和调整节奏</p></div></div>
          <div className="speed-options age-options">
            <div className="fixed-age-profile"><strong>{AGE_LABEL}</strong><small>不填出生日期时按 23 个月；填写后在阶段边界自动切换</small></div>
          </div>
          <label className="birth-date-field">出生日期（可选）<input type="date" value={settings.birthDate} max="9999-12-31" onChange={(event) => onBirthDate(event.target.value)} /></label>
        </section>

        <section className="settings-section">
          <div className="setting-title-row"><div><h3>本周在读 / 在看</h3><p>最多 3 项；可选择内置绘本，也可以手写“动物”“洗澡”等主题词；想现在读一页，就从下面的绘本里选一页</p></div></div>
          <div className="weekly-theme-inputs">
            {[0, 1, 2].map((index) => (
              <input
                key={index}
                type="text"
                list="weekly-book-options"
                value={settings.weeklyThemes[index] || ''}
                maxLength={40}
                placeholder={`主题 ${index + 1}（可选）`}
                aria-label={`本周主题 ${index + 1}`}
                onChange={(event) => {
                  const next = [...settings.weeklyThemes];
                  next[index] = event.target.value;
                  onWeeklyThemes(next.filter((theme) => theme.trim()).slice(0, 3));
                }}
              />
            ))}
          </div>
          <datalist id="weekly-book-options">{BOOK_PATTERNS.map((book) => <option key={book.id} value={book.title} />)}</datalist>
          <div className="book-picker">
            <h4>读一页绘本</h4>
            {selectedBook ? (
              <>
                <label className="book-picker-field">
                  选一本书
                  <select
                    value={selectedBook.book.slug}
                    onChange={(event) => {
                      setBookSlug(event.target.value);
                      setBookPage(0);
                    }}
                  >
                    {bookOptions.map((option) => (
                      <option key={option.book.slug} value={option.book.slug}>{option.book.title} · {option.book.author} / {option.book.illustrator}</option>
                    ))}
                  </select>
                </label>
                <label className="book-picker-field">
                  选一页
                  <select value={selectedPageIndex} onChange={(event) => setBookPage(Number(event.target.value))}>
                    {selectedBook.pages.map((page, index) => (
                      <option key={page.image} value={index}>第 {index + 1} 页 · {page.en}</option>
                    ))}
                  </select>
                </label>
                <button type="button" className="primary-small-button" onClick={() => onOpenBook(selectedBook.book, selectedPageIndex)}>读这一页</button>
                <p className="book-picker-credit">{selectedBook.book.attribution}</p>
              </>
            ) : <p className="book-picker-credit">现在没有适合这个月龄的绘本页。</p>}
          </div>
        </section>

        <section className="settings-section parent-dashboard" aria-label="今日开口与学习里程碑">
          <div className="setting-title-row"><div><h3>今天开口与学习</h3><p>只给家长看；记录接触和开口事实，不代表掌握</p></div></div>
          <div className="today-progress-grid">
            <span><small>今天开口</small><strong>{today.childUtterances} 次</strong></span>
            <span><small>连续学习</small><strong>{cumulative.streakDays} 天</strong></span>
            <span><small>累计开口</small><strong>{cumulative.totalChildUtterances} 次</strong></span>
            <span><small>已进入复习的词</small><strong>{cumulative.reviewWordIds.length} 个</strong></span>
          </div>
          <div className="parent-word-summary">
            <div><strong>今天学的词</strong>{wordChips(today.words, '今天还没有完整播放中的目标词记录。')}</div>
            <div><strong>今天说出的词</strong>{wordChips(today.spokenWords, '今天还没有识别到可记录的英文词。')}</div>
            <div><strong>今天第一次说出的词</strong>{wordChips(today.firstSpoken, '今天还没有第一次说出的词。')}</div>
          </div>
          <div className="seven-day-progress">
            <strong>近 7 天开口与学习时长</strong>
            <div className="speech-trend">
              {trend.map((day) => (
                <div className="trend-day" key={day.date}>
                  <small>{day.date.slice(5).replace('-', '/')}</small>
                  <strong>{day.childUtterances} 次</strong>
                  <div className="trend-meter" aria-hidden="true"><i style={{ width: `${Math.max(day.childUtterances ? 8 : 0, day.childUtterances / maxTrendUtterances * 100)}%` }} /></div>
                  <span>{(day.durationMs / 60_000).toFixed(1)} 分钟</span>
                </div>
              ))}
            </div>
          </div>
          <p className="today-moves">今天的引导动作：{describeMoves(today.moveCounts) || '还没有对话动作记录'}</p>
          <div className="cumulative-first-words">
            <strong>累计首次说出的词</strong>
            {cumulative.firstSpoken.length ? (
              <ul>{cumulative.firstSpoken.slice(-8).reverse().map((item) => (
                <li key={item.wordId}><span>{labelWord(item.wordId)}</span><small>{new Date(item.at).toLocaleDateString()}</small></li>
              ))}</ul>
            ) : <p>有转写词后会在这里留下第一次说出的日期。</p>}
          </div>
          <details className="speech-corrections">
            <summary>修正今天的开口记录</summary>
            <p>自动记录宁多勿漏。误记可以移出，词认偏了可以只保留出声；也可补记漏掉的一次出声。修正会同步更新总数和首次说词。</p>
            <div className="speech-correction-actions">
              <button type="button" onClick={onAddParentSpeech} disabled={!today.hasSpeakEvents}>补记一次出声</button>
              <button type="button" onClick={onUndoSpeechCorrection} disabled={!canUndoSpeechCorrection}>撤销上次修正</button>
            </div>
            {today.speakEvents.length ? (
              <ul>
                {today.speakEvents.map(({ sessionStartedAt, event }) => (
                  <li key={`${sessionStartedAt}-${event.id}`}>
                    <div><strong>{new Date(event.at).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })} · {SPEAK_KIND_LABEL[event.kind]}</strong><span>{event.wordIds.map(labelWord).join('、') || '没有可辨认的词'}</span></div>
                    <div>
                      {event.wordIds.length > 0 && <button type="button" onClick={() => onReviseSpeech(sessionStartedAt, event.id, 'vocalized')}>只保留出声</button>}
                      <button type="button" onClick={() => onReviseSpeech(sessionStartedAt, event.id, 'remove')}>移出记录</button>
                    </div>
                  </li>
                ))}
              </ul>
            ) : <p className="parent-dashboard-empty">{today.childUtterances ? '旧记录只有开口总数，没有可逐条修正的事件。' : '今天还没有逐次开口事件。'}</p>}
            <small>只保存事件时间、类别和词 id，不保存孩子原话或完整对话。</small>
          </details>
        </section>

        <section className="settings-section learning-progress" aria-label="学习进度">
          <div className="setting-title-row"><div><h3>学习进度</h3><p>只记录接触与参与事实，不代表说对或掌握</p></div></div>
          <div className="progress-summary">
            <span><small>月龄</small><strong>{ageMonths} 个月</strong></span>
            <span><small>当前阶段</small><strong>{stageForAge(ageMonths).fromMonths}–{stageForAge(ageMonths).toMonths} 月</strong></span>
            <span><small>当前单元</small><strong>{getCurrentUnit(curriculum).theme}</strong></span>
          </div>
          <div className="week-progress-facts"><span>本周主动发声 <strong>{childUtterances}</strong> 次</span><span>总会话时长 <strong>{(sessionDurationMs / 60_000).toFixed(1)}</strong> 分钟</span></div>
          <div className="session-facts">
            <strong>每场会话（最近 10 场）</strong>
            {recentSessions.length ? (
              <ul>
                {recentSessions.map((session, index) => {
                  const talk = talkFallbackStats(performanceRecords, Date.parse(session.startedAt), session.durationMs);
                  const moves = describeMoves(session.moveCounts);
                  const voiceRate = session.turns ? Math.round(session.childUtterances / session.turns * 100) : null;
                  return (
                    <li key={`${session.startedAt}-${index}`}>
                      <div>
                        <strong>{new Date(session.startedAt).toLocaleString()}</strong>
                        <small>{session.mode ? MODE_LABEL[session.mode] : '未标记模式'} · {(session.durationMs / 60_000).toFixed(1)} 分钟</small>
                      </div>
                      <p>孩子出声 {session.childUtterances} 次 / 芽芽 {session.turns} 句{voiceRate === null ? '' : `（出声率 ${voiceRate}%）`}</p>
                      <p>{moves ? `用了动作：${moves}` : '用了动作：这场没有对话动作记录'}</p>
                      <p>{talk.decisions ? `模型降级 ${talk.fallbacks}/${talk.decisions} 次（${Math.round(talk.fallbacks / talk.decisions * 100)}%）` : '模型降级：这场没有决策记录'}</p>
                    </li>
                  );
                })}
              </ul>
            ) : <p>还没有会话记录。</p>}
            <p className="session-facts-note">只给家长看。降级 = 服务端走句卡兜底，或请求失败后改用句卡；旧会话没有动作和模式标记。</p>
          </div>
          {weekSentences.size ? (
            <ul className="progress-sentences">
              {[...weekSentences.entries()].map(([id, sentence]) => <li key={id}><div><strong>{sentence.en}</strong><p>{sentence.zh}</p></div><small>曝光 {sentence.exposureCount} 次</small></li>)}
            </ul>
          ) : <p>本周还没有句卡记录。</p>}
          <div className="milestone-list"><strong>已达成里程碑</strong>{milestones.length ? <ul>{milestones.map(([label, date]) => <li key={label}>{label}<small>{new Date(date).toLocaleDateString()}</small></li>)}</ul> : <p>尚未达成，会随真实使用自动记录。</p>}</div>
        </section>

        <section className="settings-section">
          <div className="setting-title-row"><div><h3>单次学习时长</h3><p>到点由芽芽说 Bye-bye! See you tomorrow.，再自动结束</p></div></div>
          <div className="speed-options session-duration-options">
            {SESSION_MINUTE_OPTIONS.map((minutes) => (
              <button type="button" key={minutes} className={settings.sessionMinutes === minutes ? 'selected' : ''} onClick={() => onSessionMinutes(minutes)} aria-pressed={settings.sessionMinutes === minutes}>
                <strong>{minutes} 分钟</strong><small>{minutes === 8 ? '默认时长' : minutes < 8 ? '短时练习' : '延长练习'}</small>
              </button>
            ))}
          </div>
        </section>

        <section className="settings-section">
          <div className="setting-title-row"><div><h3>芽芽的声音</h3><p>仅列当前实时模型与点读模型共同支持的系统音色</p></div>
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
          <div className="setting-title-row"><div><h3>英语示范语速</h3><p>实时由教学指令控速；普通点读和音频课用播放器降速并尽可能保持音高</p></div></div>
          <div className="speed-options">
            {SPEEDS.map((speed) => (
              <button type="button" key={speed.id} className={settings.speed === speed.id ? 'selected' : ''} onClick={() => onSpeed(speed.id)} aria-pressed={settings.speed === speed.id}>
                <span className="speed-bars"><i /><i /><i /></span><strong>{speed.name}</strong><small>{speed.description}</small>
              </button>
            ))}
          </div>
        </section>

        <section className="settings-section">
          <div className="setting-title-row"><div><h3>复习节奏与参与信号</h3><p>每次完整播放都会按间隔重复排程安排下次复习；默认不区分孩子有没有出声</p></div></div>
          <label className="consent-row">
            <input type="checkbox" checked={settings.participationSignal} onChange={(event) => onParticipationSignal(event.target.checked)} />
            <span><strong>播放后 4 秒内孩子有发声时，把这次播放的复习间隔排得更长</strong><p>这是参与信号，只表示孩子有出声，不代表说得对或掌握；关闭时所有完整播放的节奏完全一致。</p></span>
          </label>
        </section>

        <section className="settings-section">
          <div className="setting-title-row"><div><h3>只听模式</h3><p>只听模式适合屏幕朝下或锁屏前使用</p></div></div>
          <label className="consent-row">
            <input type="checkbox" checked={settings.listenOnly} onChange={(event) => onListenOnly(event.target.checked)} />
            <span><strong>整场会话只靠声音成立</strong><p>开启后英文朗读固定用慢速，句间停顿各加 1 秒，芽芽不再说需要孩子看屏幕的指物、展示类句子；结束并重新开始实时学习后生效。音频课本身只听不互动，不受这个开关影响。</p></span>
          </label>
        </section>

        <section className="settings-section">
          <div className="setting-title-row"><div><h3>默认播放方式</h3><p>打开应用时先进入哪种方式；之后随时可以在顶部手动切换</p></div></div>
          <div className="speed-options">
            {DEFAULT_PLAY_MODES.map((item) => (
              <button type="button" key={item.id} className={settings.defaultMode === item.id ? 'selected' : ''} onClick={() => onDefaultMode(item.id)} aria-pressed={settings.defaultMode === item.id}>
                <strong>{item.name}</strong><small>{item.description}</small>
              </button>
            ))}
          </div>
        </section>

        <section className="settings-section">
          <div className="setting-title-row"><div><h3>音频课句子数量</h3><p>一节音频课读几句；句卡不够时按顺序重复，语速沿用上面的英语示范语速</p></div></div>
          <div className="speed-options session-duration-options">
            {LESSON_SENTENCE_COUNT_OPTIONS.map((count) => (
              <button type="button" key={count} className={settings.lessonSentenceCount === count ? 'selected' : ''} onClick={() => onLessonSentenceCount(count)} aria-pressed={settings.lessonSentenceCount === count}>
                <strong>{count} 句</strong><small>{count === 12 ? '默认句数' : count < 12 ? '短课' : '长课'}</small>
              </button>
            ))}
          </div>
        </section>

        <section className="settings-section">
          <div className="setting-title-row"><div><h3>每轮决策模型</h3><p>芽芽每说一句之前，用这个模型决定下一句；切换后下一句立即生效，不用重新开始</p></div></div>
          <label className="book-picker-field">
            选择每轮决策模型
            <select
              aria-label="每轮决策模型"
              value={settings.talkerModel}
              onChange={(event) => {
                const value = event.target.value;
                if (isTalkerModel(value)) onTalkerModel(value);
              }}
            >
              {TALKER_MODEL_OPTIONS.map((model) => <option key={model} value={model}>{model}</option>)}
            </select>
          </label>
          <p className="book-picker-credit">{describeModel('talker', settings.talkerModel)}</p>
        </section>

        <RecordingSettings open={open} config={config} parentConsent={parentConsent} consent={recordingConsent} onConsent={onRecordingConsent} />

        <section className="settings-section backup-section">
          <div className="setting-title-row"><div><h3>本机数据备份</h3><p>包含设置、句卡、课程和会话汇总；不包含原始音视频或完整对话</p></div></div>
          <div className="backup-actions">
            <button type="button" onClick={onExportBackup}><Download size={17} />导出备份</button>
            <button type="button" onClick={() => importInputRef.current?.click()}><Upload size={17} />导入恢复</button>
            <input
              ref={importInputRef}
              type="file"
              accept="application/json,.json"
              hidden
              onChange={(event) => {
                const file = event.target.files?.[0];
                event.target.value = '';
                if (file) onImportBackup(file);
              }}
            />
          </div>
        </section>

        <section className="settings-section settings-info-section">
          <h3>家长授权与隐私</h3>
          <label className="consent-row">
            <input type="checkbox" checked={parentConsent} onChange={(event) => onParentConsent(event.target.checked)} />
            <span><strong>我是家长或监护人，同意为孩子开启实时学习</strong><p>摄像头用于拍摄孩子主动展示的物品，麦克风用于实时对话和跟读。未勾选时不会请求这些设备权限；撤销授权会结束当前实时学习。</p></span>
          </label>
          <div className="info-row"><ShieldCheck size={20} /><div><strong>{secure ? '当前是安全连接' : '当前未启用 HTTPS'}</strong><p>{secure ? '结束学习会停止本设备的摄像头、麦克风采集和实时发送。' : 'iPhone / iPad 真机需要 HTTPS 才能开启摄像头和麦克风。'}</p></div></div>
          <div className="info-row"><LockKeyhole size={20} /><div><strong>原始媒体会发送给阿里云百炼处理</strong><p>识物图片经服务端转发，实时音频通过 WebRTC 链路处理。未单独开启“宝贝短录音”时，本应用不把儿童原始音视频保存到笔记本；开启后仅按上方授权保存出声前后各 5 秒的片段。百炼与托管平台的处理和留存以其政策为准，不承诺“数据绝不留存”。API Key 不会发送到浏览器。</p></div></div>
          <div className="info-row"><Database size={20} /><div><strong>文字学习记忆仅在这台设备</strong><p>浏览器 localStorage 最多保存 60 张物品卡、播放次数和学习状态；当前有 {learningCardCount} 张，不保存完整对话。经单独授权的短录音使用 IndexedDB 队列和笔记本硬盘，不写入文字学习记忆。</p><button type="button" className="clear-learning-button" onClick={onClearLearning} disabled={learningCardCount === 0}><Trash2 size={14} />清空学习记忆</button></div></div>
          <p className="consent-note">这里的授权不包含儿童声纹识别或声音复刻；这些敏感功能需要单独明确授权。</p>
          <div className="info-row"><Plus size={20} /><div><strong>添加到 iPhone / iPad 主屏幕</strong><p className="inline-help">在 Safari 点 <Share size={15} /> 分享，再选“添加到主屏幕”。横屏、竖屏都可以使用。</p></div></div>
          <div className="info-row"><Search size={20} /><div><strong>当前检索模式：{config?.guideMode ? GUIDE_MODE_LABEL[config.guideMode] : '未知'}</strong></div></div>
          <div className="info-row"><Server size={20} /><div><strong>当前使用的模型</strong><p>{describeModel('planner', config?.plannerModel)}；{describeModel('talker', settings.talkerModel)}；{describeModel('realtime', config?.realtimeModel)}</p></div></div>
        </section>

        <section className="settings-section">
          <div className="setting-title-row">
            <div><h3>开源内容与许可</h3><p>绘本图片来自 Book Dash，按 CC BY 4.0 署名使用，共 {books.length} 本</p></div>
            <button type="button" className="preview-button" onClick={() => setCreditsOpen((value) => !value)} aria-expanded={creditsOpen}>
              <BookOpen size={17} />{creditsOpen ? '收起署名' : '查看绘本署名'}
            </button>
          </div>
          {creditsOpen && (
            <div className="book-credits">
              {books.length ? books.map((book) => (
                <article key={book.slug} className="book-credit">
                  <strong>{book.title}</strong>
                  <p>{book.attribution}</p>
                  <p className="book-credit-links">
                    <a href={book.source} target="_blank" rel="noreferrer">来源：bookdash.org</a>
                    <a href={book.licenseUrl} target="_blank" rel="noreferrer">{book.license}</a>
                  </p>
                </article>
              )) : <p className="book-picker-credit">这台设备上现在没有可展示的绘本。</p>}
              <p className="book-picker-credit">每本书只选取了 4–6 页，图片缩小并重新压缩到 200KB 以内，中文释义为本应用自行翻译；Book Dash logo 仅用于标明来源。</p>
            </div>
          )}
        </section>

        <footer className="settings-footer">
          <span><Globe2 size={15} />{config?.configured ? `百炼 · ${config.region}` : '未配置密钥 · 当前可体验演示'}</span>
          <button type="button" className="primary-small-button" onClick={onClose}>完成</button>
        </footer>
      </div>
    </dialog>
  );
}
