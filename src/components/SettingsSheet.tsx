import { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Check, Database, Download, Globe2, Info, LockKeyhole, Plus, Search, Share, ShieldCheck, Speaker, Trash2, Upload, X } from 'lucide-react';
import { AGE_DESCRIPTION, AGE_LABEL } from '../lib/ageProfile';
import { SESSION_MINUTE_OPTIONS, SPEEDS, VOICES } from '../lib/data';
import { BOOK_PATTERNS } from '../lib/bookPatterns';
import type { BookEntry, BookPage } from '../lib/books';
import { flattenCourseActivities, type CoursePackage } from '../lib/coursePackage';
import type { ClassroomSummary } from '../lib/classroom';
import type { EvidenceSummary } from '../lib/evidence';
import { conceptDisplayName, knowledgeStatusLabel, type KnowledgeState } from '../lib/learningEvidence';
import type { SafetyEvent, SafetySignalKind } from '../lib/safety';
import type { AppConfig, SessionMinutes, SpeechSpeed, TutorSettings, VoiceId } from '../lib/types';
import type { CurriculumState } from '../lib/curriculum';
import { getCurrentUnit, stageForAge } from '../lib/curriculum';
import type { DailyPlan } from '../lib/dailyPlan';
import type { SessionRecord } from '../lib/sessions';
import type { LessonPlanRun, LessonPlanRunStatus, LessonPlanStepRunStatus } from '../lib/lessonPlanRun';
import { LESSON_EVIDENCE_LABELS } from '../lib/lessonPlan';
import { conceptById, type ConceptGraph, type LearningGoal } from '../lib/conceptGraph';
import { runKnowledgeAgents } from '../lib/knowledgeAgents';
import type { LearningReport } from '../lib/learningReport';
import { TextbookImportPanel } from './TextbookImportPanel';
import { ObsidianVaultPanel } from './ObsidianVaultPanel';
import { MemoryV2Panel } from './MemoryV2Panel';
import { TutorV2Panel, type TutorV2PanelProps } from './TutorV2Panel';
import { ParentReportV2Panel } from './ParentReportV2Panel';
import { AGENT_ROLES, getAgentTaskLog } from '../lib/agentRuntime';

const GUIDE_MODE_LABEL: Record<NonNullable<AppConfig['guideMode']>, string> = {
  js: '纯 JS 关键词检索',
  python: '本机 Python 向量检索',
  remote: '远程向量检索服务',
};

const PLAN_RUN_STATUS_LABEL: Record<LessonPlanRunStatus, string> = {
  created: '待开始',
  active: '进行中',
  paused: '已暂停',
  completed: '已完成',
  aborted: '已中止',
};

const PLAN_STEP_RUN_STATUS_LABEL: Record<LessonPlanStepRunStatus, string> = {
  pending: '待安排',
  ready: '下一步就绪',
  running: '正在执行',
  completed: '已完成',
  skipped: '已跳过',
  blocked: '未达标待重练',
  interrupted: '已中断',
};

const SAFETY_KIND_LABEL: Record<SafetySignalKind, string> = {
  possible_cry_like: '疑似持续哭闹样声音',
  loud_sound: '持续较大声',
  profanity_text: '转写出现成人不当用语',
};

function localDateLabel(value: string): string {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return value.slice(0, 10);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

interface SettingsSheetProps {
  open: boolean;
  settings: TutorSettings;
  config: AppConfig | null;
  secure: boolean;
  speaking: boolean;
  learningCardCount: number;
  hasLearningData: boolean;
  learningReport: LearningReport;
  goals: readonly LearningGoal[];
  selectedGoalId: string | null;
  applicableGoalIds: readonly string[];
  actionableGoalIds: readonly string[];
  onSelectGoal: (goalId: string | null) => void;
  notice: string | null;
  storageWarning: string | null;
  onDismissStorageWarning: () => void;
  parentConsent: boolean;
  onParentConsent: (accepted: boolean) => void;
  onClearLearning: () => void;
  onClearAllData: () => void;
  onClose: () => void;
  onVoice: (voice: VoiceId) => void;
  onSpeed: (speed: SpeechSpeed) => void;
  onSessionMinutes: (minutes: SessionMinutes) => void;
  onBirthDate: (birthDate: string) => void;
  onWeeklyThemes: (themes: string[]) => void;
  onParticipationSignal: (enabled: boolean) => void;
  bookOptions: readonly { book: BookEntry; pages: readonly BookPage[] }[];
  onOpenBook: (book: BookEntry, pageIndex: number, mode?: 'free' | 'guided') => void;
  books: readonly BookEntry[];
  coursePackage: CoursePackage;
  coursePackages: readonly CoursePackage[];
  classroom: ClassroomSummary;
  evidence: EvidenceSummary;
  knowledgeStates: readonly KnowledgeState[];
  conceptGraph?: ConceptGraph;
  onSpeakText?: (text: string) => void;
  onStopSpeech?: () => void;
  knowledgePreviewDisabled?: boolean;
  lessonPlanRuns: readonly LessonPlanRun[];
  soundSafetyMonitoring: boolean;
  safetyEvents: readonly SafetyEvent[];
  onSoundSafety: (enabled: boolean) => void;
  onVoiceOnlyMode: (enabled: boolean) => void;
  onActivateCourse: (id: string) => void;
  onImportCourse: (file: File) => void;
  onImportTextbook: (packageValue: CoursePackage) => boolean;
  onExportCourseTemplate: () => void;
  curriculum: CurriculumState;
  dailyPlan: DailyPlan | null;
  sessions: readonly SessionRecord[];
  ageMonths: number;
  onExportBackup: () => void;
  onImportBackup: (file: File) => void;
  onPreview: () => void;
  tutorV2?: TutorV2PanelProps | null;
}

export function SettingsSheet({ open, settings, config, secure, speaking, learningCardCount, hasLearningData, learningReport, goals, selectedGoalId, applicableGoalIds, actionableGoalIds, onSelectGoal, notice, storageWarning, onDismissStorageWarning, parentConsent, onParentConsent, onClearLearning, onClearAllData, onClose, onVoice, onSpeed, onSessionMinutes, onBirthDate, onWeeklyThemes, onParticipationSignal, bookOptions, onOpenBook, books, coursePackage, coursePackages, classroom, evidence, knowledgeStates, conceptGraph, onSpeakText, onStopSpeech, knowledgePreviewDisabled, lessonPlanRuns, soundSafetyMonitoring, safetyEvents, onSoundSafety, onVoiceOnlyMode, onActivateCourse, onImportCourse, onImportTextbook, onExportCourseTemplate, curriculum, dailyPlan, sessions, ageMonths, onExportBackup, onImportBackup, onPreview, tutorV2 }: SettingsSheetProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  const importInputRef = useRef<HTMLInputElement>(null);
  const courseImportRef = useRef<HTMLInputElement>(null);
  const [bookSlug, setBookSlug] = useState('');
  const [bookPage, setBookPage] = useState(0);
  const [creditsOpen, setCreditsOpen] = useState(false);
  const [knowledgeConceptId, setKnowledgeConceptId] = useState('');
  const [knowledgeSpokenId, setKnowledgeSpokenId] = useState<string | null>(null);
  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  useEffect(() => {
    if (!conceptGraph) return;
    if (conceptGraph.concepts.some((concept) => concept.conceptId === knowledgeConceptId)) return;
    setKnowledgeConceptId(conceptGraph.concepts.find((concept) => concept.kind === 'word')?.conceptId
      || conceptGraph.concepts[0]?.conceptId || '');
  }, [conceptGraph, knowledgeConceptId]);

  useEffect(() => {
    // 存储失败横幅在设置页顶部；若在页底触发，自动滚回顶部让家长看见。
    if (open && storageWarning) sheetRef.current?.scrollTo({ top: 0 });
  }, [open, storageWarning]);

  const knowledgeResult = useMemo(() => (
    conceptGraph && knowledgeConceptId
      ? runKnowledgeAgents(conceptGraph, { conceptId: knowledgeConceptId, course: coursePackage })
      : null
  ), [conceptGraph, knowledgeConceptId, coursePackage]);

  const selectedBook = bookOptions.find((option) => option.book.slug === bookSlug) ?? bookOptions[0] ?? null;
  const selectedPageIndex = selectedBook ? Math.min(bookPage, selectedBook.pages.length - 1) : 0;
  const selectedHasGuidedReading = selectedBook
    ? flattenCourseActivities(coursePackage).some((ref) => ref.activity.type === 'guided_reading'
      && ref.activity.prompts.some((prompt) => prompt.bookSlug === selectedBook.book.slug))
    : false;

  const weekStart = new Date();
  weekStart.setHours(0, 0, 0, 0);
  weekStart.setDate(weekStart.getDate() - ((weekStart.getDay() + 6) % 7));
  const weekStartTime = weekStart.getTime();
  const weekStartDate = weekStart.toISOString().slice(0, 10);
  const weekSessions = sessions.filter((session) => Date.parse(session.startedAt) >= weekStartTime);
  const childUtterances = weekSessions.reduce((total, session) => total + session.childUtterances, 0);
  const sessionDurationMs = weekSessions.reduce((total, session) => total + session.durationMs, 0);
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
    ['历史单元播放里程碑（旧规则）', curriculum.milestones.firstUnitCompletedAt],
  ].filter((entry): entry is [string, string] => Boolean(entry[1]));
  const selectedReportGoalApplicable = learningReport.goal ? applicableGoalIds.includes(learningReport.goal.goalId) : true;
  const selectedReportGoalActionable = learningReport.goal ? actionableGoalIds.includes(learningReport.goal.goalId) : true;
  const selectedReportGoalNote = !selectedReportGoalApplicable
    ? '当前月龄没有覆盖该目标概念的适用活动，目标暂不生效（回退规则顺序）。'
    : !selectedReportGoalActionable
      ? '覆盖该目标概念的适用活动都已完成，目标暂不生效（回退规则顺序）。'
      : '';
  return (
    <dialog
      ref={dialogRef}
      className="settings-dialog"
      aria-labelledby="settings-title"
      onCancel={(event) => { event.preventDefault(); onClose(); }}
      onClick={(event) => { if (event.target === dialogRef.current) onClose(); }}
    >
      <div className="settings-sheet" ref={sheetRef}>
        <header className="settings-header">
          <div><span className="eyebrow">GROWN-UPS' CORNER</span><h2 id="settings-title">家长小设置</h2><p>选一个宝贝听着舒服的声音。</p></div>
          <button type="button" className="close-button" onClick={onClose} aria-label="关闭设置"><X size={22} /></button>
        </header>
        {storageWarning && (
          <div className="safety-alert-banner settings-inline-alert" role="alert" aria-label="设置页存储提醒">
            <Info size={18} />
            <div><strong>本机存储写入失败</strong><p>{storageWarning}</p></div>
            <button type="button" onClick={onDismissStorageWarning}>知道了</button>
          </div>
        )}
        {notice && <div className="settings-inline-notice" role="status">{notice}</div>}

        <section className="settings-section">
          <div className="setting-title-row"><div><h3>孩子出生日期</h3><p>{AGE_DESCRIPTION}，按实际回应温和调整节奏</p></div></div>
          <div className="speed-options age-options">
            <div className="fixed-age-profile"><strong>{AGE_LABEL}</strong><small>不填出生日期时按 23 个月；填写后在阶段边界自动切换</small></div>
          </div>
          <label className="birth-date-field">出生日期（可选）<input type="date" value={settings.birthDate} max="9999-12-31" onChange={(event) => onBirthDate(event.target.value)} /></label>
        </section>

        <section className="settings-section agent-diagnostics-section" aria-label="Agent 职责与任务诊断">
              <div className="setting-title-row"><div><h3>Agent 职责与任务诊断</h3><p>六类职责如实登记；Knowledge Analyst / Voice Script / Assessment / Learning Analyst 已接入统一任务运行时（规则、无模型）；Learning Planner 受限模型候选选择已接入 hybrid 任务（ADR 0038）；Teaching Tutor 的 chat 回合已接入 AgentTask（ADR 0048），实时传输/cards 仍既有服务；不虚构自由协作</p></div></div>
          <details className="agent-role-registry">
            <summary>查看六类职责（{AGENT_ROLES.length}）</summary>
            <ul>
              {AGENT_ROLES.map((role) => (
                <li key={role.role}>
                  <strong>{role.title}</strong>
                  <small> · {role.implementationLabel} · {role.usesModel === 'none' ? '无模型' : role.usesModel === 'constrained_choice' ? '模型仅选合法候选' : '实时模型'} · 可独立调用：{role.callableModule ? '是' : '否'} · 输出 {role.outputSchema}</small>
                  <p>{role.boundary}</p>
                </li>
              ))}
            </ul>
          </details>
          <details className="agent-task-log">
            <summary>本会话 Agent 任务（{getAgentTaskLog().length}；仅内存，最多 80 条）</summary>
            {getAgentTaskLog().length ? (
              <ul>
                {getAgentTaskLog().slice(-8).reverse().map((entry, index) => (
                  <li key={`${entry.taskId}-${index}`}>
                    <code>{entry.role}</code> · {entry.action} · {entry.status} · {entry.mode} · 尝试 {entry.attempts} · {entry.durationMs}ms · 证据 {entry.evidenceIds.length} · 来源 {entry.sourceRefCount}{entry.fallbackUsed ? ' · 已回退规则' : ''}{entry.errorCode ? ` · ${entry.errorCode}` : ''}
                  </li>
                ))}
              </ul>
            ) : <p>还没有任务记录；打开知识点解析/语音脚本后会显示摘要。</p>}
            <p>只记录摘要与关联 ID（最多 80 条，仅本会话内存）；不记录儿童原文/转写/模型输出文本，不写入 localStorage，刷新后清空。</p>
          </details>
        </section>

        {tutorV2 && <TutorV2Panel {...tutorV2} />}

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
                <div className="book-picker-actions">
                  <button type="button" className="primary-small-button" onClick={() => onOpenBook(selectedBook.book, selectedPageIndex, 'free')}>自由翻读</button>
                  <button type="button" className="preview-button" disabled={!selectedHasGuidedReading} onClick={() => onOpenBook(selectedBook.book, selectedPageIndex, 'guided')}>引导共读</button>
                </div>
                <p className="book-picker-credit">{selectedBook.book.attribution}</p>
                {!selectedHasGuidedReading && <p className="book-picker-credit">当前课程包没有这本书的引导共读脚本，仍可自由翻读。</p>}
              </>
            ) : <p className="book-picker-credit">现在没有适合这个月龄的绘本页。</p>}
          </div>
        </section>

        <section className="settings-section course-package-section" aria-label="教材与课程包">
          <div className="setting-title-row"><div><h3>教材与课程包</h3><p>教材 → 单元 → 课 → 活动；实时课、导学小课堂和绘本共读共用一份进度</p></div></div>
          <div className="course-package-box">
            <label className="book-picker-field">
              当前教材
              <select value={coursePackage.id} onChange={(event) => onActivateCourse(event.target.value)}>
                {coursePackages.map((item) => <option key={item.id} value={item.id}>{item.title} · r{item.revision}</option>)}
              </select>
            </label>
            <p className="course-package-status"><strong>{coursePackage.title}</strong><span>课程包 r{coursePackage.revision} · {coursePackage.units.length} 个单元</span></p>
            <p className="course-package-status"><span>当前学习位置</span><strong>{classroom.activeRef ? `${classroom.activeRef.unitTitle} · ${classroom.activeRef.lessonTitle} · ${classroom.activeRef.activity.title}` : '全部活动已体验，可自由复习'}</strong></p>
            <p className="course-package-status"><span>活动进度</span><strong>已体验 {classroom.completedActivities} / {classroom.totalActivities}（不代表掌握）</strong></p>
            <p className="book-picker-credit">许可：{coursePackage.license.name} · 权利人/署名：{coursePackage.license.attribution}</p>
            {coursePackage.credits.length > 0 && <p className="book-picker-credit">已保留 {coursePackage.credits.length} 条第三方素材署名；引用随包绘本页时会校验对应署名和许可。</p>}
            <div className="course-package-actions">
              <button type="button" className="preview-button" onClick={onExportCourseTemplate}><Download size={15} />下载示例课程包</button>
              <button type="button" className="primary-small-button" onClick={() => courseImportRef.current?.click()}><Upload size={15} />导入课程包</button>
              <input
                ref={courseImportRef}
                type="file"
                accept="application/json,.json"
                hidden
                aria-label="导入课程包文件"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  event.target.value = '';
                  if (file) onImportCourse(file);
                }}
              />
            </div>
            <p className="book-picker-credit">导入只读取 JSON 文本并校验结构、版本、许可、署名和随包资源引用，不执行其中内容；许可是对声明的检查，不替代法律审查。导入/解析在本机完成，不上传到公共教材库；导入后的句卡会在实时课堂/规划请求中按最小必要发送给百炼处理。</p>
          </div>
          <TextbookImportPanel onImportTextbook={onImportTextbook} />
        </section>

        {config?.v2Features?.obsidian && <ObsidianVaultPanel open={open} />}
        {config?.v2Features?.memory && <MemoryV2Panel open={open} />}

        <section className="settings-section learning-progress" aria-label="学习进度">
          <div className="setting-title-row"><div><h3>学习进度</h3><p>只记录接触与参与事实，不代表说对或掌握</p></div></div>
          <div className="progress-summary">
            <span><small>月龄</small><strong>{ageMonths} 个月</strong></span>
            <span><small>当前阶段</small><strong>{stageForAge(ageMonths).fromMonths}–{stageForAge(ageMonths).toMonths} 月</strong></span>
            <span><small>历史课程单元</small><strong>{getCurrentUnit(curriculum).theme}</strong></span>
          </div>
          <div className="week-progress-facts"><span>本周主动发声 <strong>{childUtterances}</strong> 次</span><span>总会话时长 <strong>{(sessionDurationMs / 60_000).toFixed(1)}</strong> 分钟</span></div>
          <div className="evidence-breakdown" aria-label="分账证据">
            <div><small>听过 · 完整播放</small><strong>{evidence.exposures}</strong><span>只表示接触量</span></div>
            <div><small>出过声 · 语音活动</small><strong>{evidence.vocalizations}</strong><span>不代表说对</span></div>
            <div><small>点选尝试</small><strong>{evidence.selections}</strong><span>独立命中 {evidence.independentSelectionHits} · 提示后 {evidence.supportedSelectionHits} · 揭示 {evidence.revealedSelections}</span></div>
            <div><small>转写样本</small><strong>{evidence.speechSamples}</strong><span>含目标词 {evidence.targetSpeechHits} · 部分重合 {evidence.partialSpeechHits} · 其他 {evidence.otherSpeechSamples}</span></div>
          </div>
          <p className="evidence-note">四类证据分账保存，不保存原始转写或音视频；任何一类单独出现都不等于掌握。</p>
          <div className="knowledge-state-box" aria-label="知识点状态">
            <strong>知识点证据状态（规则估计）</strong>
            {knowledgeStates.length ? (
              <ul className="knowledge-state-list">
                {knowledgeStates.slice(0, 6).map((state) => (
                  <li key={state.conceptId} data-status={state.status}>
                    <span><strong>{conceptDisplayName(state.conceptId)}</strong><small>理解成功 {state.comprehensionEvidenceCount} · 候选表达 {state.productionEvidenceCount} · 共 {state.evidenceCount} 条{state.nextReviewAt ? ` · 下次复习 ${localDateLabel(state.nextReviewAt)}` : ''}</small></span>
                    <em>{knowledgeStatusLabel(state.status)}</em>
                  </li>
                ))}
              </ul>
            ) : <p>完成听词点图或更多互动后，这里会显示基于本机证据的保守状态。</p>}
            <p>曝光不会提升为“证据较充分”；需要跨活动、跨日期的多次独立理解证据，且不把 ASR 文字命中当作发音或掌握。规则版本 {knowledgeStates[0]?.policyVersion || 'yaya-learning-policy-v1'}。</p>
          </div>
          {weekSentences.size ? (
            <ul className="progress-sentences">
              {[...weekSentences.entries()].map(([id, sentence]) => <li key={id}><div><strong>{sentence.en}</strong><p>{sentence.zh}</p></div><small>曝光 {sentence.exposureCount} 次</small></li>)}
            </ul>
          ) : <p>本周还没有句卡记录。</p>}
          <div className="milestone-list"><strong>已达成里程碑</strong>{milestones.length ? <ul>{milestones.map(([label, date]) => <li key={label}>{label}<small>{new Date(date).toLocaleDateString()}</small></li>)}</ul> : <p>尚未达成，会随真实使用自动记录。</p>}</div>
        </section>

        <section className="settings-section learning-report-section" aria-label="学习报告">
          <div className="setting-title-row"><div><h3>学习报告（规则评估）</h3><p>阶段计数=最近 {learningReport.windowDays} 天；评估/薄弱点/复习建议=本机全部保留证据（非仅 7 天）；只读派生</p></div></div>
          <div className="report-goal-row">
            <label>本阶段学习目标
              <select value={selectedGoalId ?? ''} onChange={(event) => onSelectGoal(event.target.value || null)}>
                <option value="">自动（规则优先）</option>
                {goals.map((goal) => {
                  const applicable = applicableGoalIds.includes(goal.goalId);
                  const actionable = actionableGoalIds.includes(goal.goalId);
                  const note = !applicable
                    ? '（当前月龄无适用活动，暂不生效）'
                    : !actionable ? '（目标相关活动已完成，暂不生效）' : '';
                  return <option key={goal.goalId} value={goal.goalId}>{goal.title}{note}</option>;
                })}
              </select>
            </label>
            <p>{learningReport.goal ? `已选「${learningReport.goal.title}」：只在自然顺序中优先覆盖该目标的活动；需要再复习/到期复习仍然优先；当前目标概念有证据 ${learningReport.goal.coveredConceptIds.length}/${learningReport.goal.conceptIds.length}。${selectedReportGoalNote}` : '跟随规则优先：需要再复习 → 到期复习 → 当前/下一项适龄活动。'}</p>
          </div>
          <div className="week-progress-facts"><span>近 {learningReport.windowDays} 天学习 <strong>{learningReport.period.activeDays}</strong> 天</span><span>会话 <strong>{learningReport.period.sessionCount}</strong> 次 · <strong>{learningReport.period.sessionMinutes.toFixed(1)}</strong> 分钟</span></div>
          <p className="evidence-note">阶段计数：曝光 {learningReport.period.exposureCount} · 发声 {learningReport.period.vocalizationCount} · 独立理解命中 {learningReport.period.independentSelectionHits} · 目标词转写命中 {learningReport.period.targetSpeechHits}（曝光/发声只代表接触或参与，不是掌握）。</p>
          <div className="report-block" aria-label="评估汇总">
            <strong>评估汇总 · 策略 {learningReport.assessment.policyVersion}</strong>
            <ul>
              <li>证据较充分 {learningReport.assessment.counts.likely_mastered} · 正在积累 {learningReport.assessment.counts.developing} · 需要再复习 {learningReport.assessment.counts.needs_review} · 已接触 {learningReport.assessment.counts.introduced}</li>
              <li>证据引用 {learningReport.assessment.evidenceIds.length} 条原始证据 ID；只由本机证据确定性规则生成，不写回、不调用模型。</li>
            </ul>
          </div>
          <div className="report-block" aria-label="薄弱点">
            <strong>薄弱点 / 待加强</strong>
            {learningReport.weakPoints.length ? <ul>{learningReport.weakPoints.map((item) => <li key={item.conceptId}><strong>{item.label}</strong>（{knowledgeStatusLabel(item.status)}）：{item.reason} 建议：{item.suggestion}<small> 证据 {item.evidenceIds.length} 条{item.nextReviewAt ? ` · 下次复习 ${localDateLabel(item.nextReviewAt)}` : ''}</small></li>)}</ul> : <p>{learningReport.assessment.counts.likely_mastered || learningReport.assessment.counts.introduced ? '目前没有达到“薄弱点”规则阈值的概念；证据不足时不贴标签。' : '还没有足够证据；先完成一次活动或复习后再看。'}</p>}
          </div>
          <div className="report-block" aria-label="复习建议">
            <strong>复习建议（当前到期 {learningReport.dueReviewCount}）</strong>
            {learningReport.reviews.length ? <ul>{learningReport.reviews.map((item) => <li key={item.conceptId}><strong>{item.label}</strong>：{item.due ? '已到期，建议先复习' : '尚未到期'} · {localDateLabel(item.nextReviewAt)}<small> · 证据 {item.evidenceIds.length} 条</small></li>)}</ul> : <p>还没有 FSRS 复习排期；完成一次独立理解证据后会生成。</p>}
          </div>
          <div className="report-block" aria-label="下一步建议">
            <strong>下一步（来自当前下一课计划）</strong>
            {learningReport.nextSteps.length ? <ol>{learningReport.nextSteps.map((step) => <li key={step.stepId} data-activity-key={step.activityKey}>{step.title}：{step.reason}<small>（期望证据：{step.expectedEvidence.map((item) => LESSON_EVIDENCE_LABELS[item as keyof typeof LESSON_EVIDENCE_LABELS] || item).join('/')}）</small></li>)}</ol> : <p>当前没有可用的下一步计划；回到主界面重新生成。</p>}
          </div>
          <details className="report-evidence-refs"><summary>评估依据（{learningReport.assessment.evidenceIds.length} 条原始证据 ID）</summary><code>{learningReport.assessment.evidenceIds.slice(0, 24).join('、') || '暂无'}{learningReport.assessment.evidenceIds.length > 24 ? '…' : ''}</code></details>
          <p className="evidence-note">{learningReport.caveats.join(' ')}</p>
        </section>

        {config?.v2Features?.parentReport && (
          <ParentReportV2Panel report={learningReport} evidence={evidence} />
        )}

        <section className="settings-section lesson-timeline-section" aria-label="教学执行时间线">
          <div className="setting-title-row"><div><h3>教学执行时间线</h3><p>计划 → 步骤 → 决策 → 结果 → 证据；只读，本机记录</p></div></div>
          {lessonPlanRuns.length ? (
            <ol className="lesson-run-list">
              {lessonPlanRuns.map((run) => {
                const done = run.steps.filter((step) => step.status === 'completed' || step.status === 'skipped').length;
                const runningStep = run.steps.find((step) => step.status === 'running');
                const lastOutcomeStep = [...run.steps].reverse().find((step) => step.outcomeStatus);
                const focusStep = runningStep || lastOutcomeStep || run.steps[0];
                const next = runningStep || run.steps.find((step) => step.status === 'ready');
                return (
                  <li key={run.id} className="lesson-run-item" data-status={run.status}>
                    <div className="lesson-run-heading">
                      <div><strong>{focusStep?.activityTitle || '下一课计划'}</strong><small title={run.planId}>计划 {run.planId.slice(0, 24)}{run.planId.length > 24 ? '…' : ''}</small></div>
                      <em>{PLAN_RUN_STATUS_LABEL[run.status]}</em>
                    </div>
                    <small className="lesson-run-meta">{done}/{run.steps.length} 步完成{next ? ` · ${next.status === 'running' ? '当前' : '下一步'}：${next.order}. ${next.activityTitle}` : run.status === 'completed' ? ' · 全部步骤结束' : ''}</small>
                    <ol className="lesson-run-steps">
                      {run.steps.map((step) => (
                        <li key={step.id} data-status={step.status}>
                          <div><strong>{step.order}. {step.activityTitle}</strong><em>{PLAN_STEP_RUN_STATUS_LABEL[step.status]}</em></div>
                          <small>{step.outcomeStatus === 'completed' ? '结果：已完成' : step.outcomeStatus === 'incomplete' ? '结果：未全部达标' : step.outcomeStatus === 'interrupted' ? '结果：已中断' : '尚未回写结果'} · 证据 {step.evidenceIds.length} 条{step.decisionId ? ` · 决策 ${step.decisionId}` : ' · 尚未绑定决策'}</small>
                          {step.resultSummary && <p>{step.resultSummary}</p>}
                          {step.evidenceIds.length > 0 && (
                            <details><summary>查看证据 ID</summary><code>{step.evidenceIds.join('、')}</code></details>
                          )}
                        </li>
                      ))}
                    </ol>
                  </li>
                );
              })}
            </ol>
          ) : <p className="lesson-timeline-empty">开始一次实时或导学课后，这里会显示计划步骤、决策、结果与证据；当前覆盖实时课和听词点图导学。</p>}
          <p className="evidence-note">时间线只是本机执行记录，不代表掌握；绘本引导共读已接入，独立听词点图仍是练习工具、不在同一决策链。</p>
        </section>

        <section className="settings-section knowledge-analysis-section" aria-label="知识点解析与语音脚本">
          <div className="setting-title-row">
            <div><h3>知识点解析与语音脚本</h3><p>基于概念图与课程来源的规则模板；只读，不写学习状态</p></div>
          </div>
          {conceptGraph && conceptGraph.concepts.length > 0 ? (
            <>
              <label className="knowledge-concept-picker">
                <span>选择知识点</span>
                <select
                  value={knowledgeConceptId}
                  onChange={(event) => {
                    if (speaking) onStopSpeech?.();
                    setKnowledgeConceptId(event.target.value);
                    setKnowledgeSpokenId(null);
                  }}
                  aria-label="选择知识点"
                >
                  {([
                    ['word', '词汇'],
                    ['sentence', '句子'],
                    ['reading', '共读页'],
                  ] as const).map(([kind, label]) => (
                    <optgroup key={kind} label={label}>
                      {conceptGraph.concepts.filter((concept) => concept.kind === kind).map((concept) => (
                        <option key={concept.conceptId} value={concept.conceptId}>{concept.title}（{concept.conceptId}）</option>
                      ))}
                    </optgroup>
                  ))}
                </select>
              </label>
              {knowledgeResult?.analysis ? (
                <div className="knowledge-analysis" data-concept-id={knowledgeResult.analysis.conceptId} data-model-version={knowledgeResult.analysis.modelVersion}>
                  <div className="knowledge-analysis-heading">
                    <strong>{knowledgeResult.analysis.title}</strong>
                    <small>{knowledgeResult.analysis.conceptId}</small>
                  </div>
                  <p>{knowledgeResult.analysis.plainExplanation}</p>
                  <div className="knowledge-meta">
                    <span>规则模板 · 0 次模型调用</span>
                    <span>{knowledgeResult.analysis.modelVersion}</span>
                    <span>{knowledgeResult.analysis.promptVersion}</span>
                    <span>confidence {knowledgeResult.analysis.confidence}</span>
                    <span>来源 {knowledgeResult.analysis.sourceRefs.length} 条</span>
                  </div>
                  {knowledgeResult.analysis.prerequisites.length > 0 && (
                    <div className="knowledge-block">
                      <strong>直接先备（课程文本派生，非研究验证的学习顺序）</strong>
                      <ul>
                        {knowledgeResult.analysis.prerequisites.map((conceptId) => (
                          <li key={conceptId}>{conceptById(conceptGraph, conceptId)?.title || conceptId} <small>{conceptId}</small></li>
                        ))}
                      </ul>
                    </div>
                  )}
                  <div className="knowledge-block">
                    <strong>要点</strong>
                    <ul>
                      {knowledgeResult.analysis.keyPoints.map((item, index) => (
                        <li key={`${item.point}-${index}`}><b>{item.point}</b>：{item.explanation}</li>
                      ))}
                    </ul>
                  </div>
                  <div className="knowledge-block">
                    <strong>例子</strong>
                    <ul>
                      {knowledgeResult.analysis.examples.map((item, index) => (
                        <li key={`${item.context}-${index}`}><b>{item.context}</b>：{item.example}</li>
                      ))}
                    </ul>
                  </div>
                  <div className="knowledge-block">
                    <strong>容易混淆 / 相关概念</strong>
                    <ul>
                      {knowledgeResult.analysis.commonConfusions.map((item, index) => (
                        <li key={`${item.correction.slice(0, 20)}-${index}`}><b>{item.confusion}</b> {item.correction}</li>
                      ))}
                    </ul>
                  </div>
                  <p className="knowledge-age">{knowledgeResult.analysis.ageAdaptation}</p>
                  <details className="knowledge-sources">
                    <summary>查看来源（{knowledgeResult.analysis.sourceRefs.length}）</summary>
                    <ul>
                      {knowledgeResult.analysis.sourceRefs.map((source) => (
                        <li key={`${source.chunkId}-${source.quoteHash}`}>
                          <code>{source.documentId}</code> · <code>{source.chunkId}</code>
                          {source.page ? ` · 第 ${source.page} 页` : ''} · <code>{source.quoteHash}</code>
                        </li>
                      ))}
                    </ul>
                  </details>
                  <div className="knowledge-voice">
                    <div className="knowledge-voice-head">
                      <strong>分段语音脚本</strong>
                      <small>逐段试听；听过只代表听过，不代表掌握</small>
                    </div>
                    <ol>
                      {knowledgeResult.voiceScripts.map((script) => (
                        <li key={script.id} data-segment={script.segmentIndex}>
                          <div><strong>{script.title}</strong><small>{script.estimatedSeconds} 秒 · {script.language} · 预留停顿 {script.pauseAfterMs}ms</small></div>
                          <p>{script.text}</p>
                          <button
                            type="button"
                            className="preview-button"
                            onClick={() => { setKnowledgeSpokenId(script.id); onSpeakText?.(script.text); }}
                            disabled={!onSpeakText || speaking || knowledgePreviewDisabled}
                            aria-label={`试听本段：${script.title}`}
                          >
                            <Speaker size={15} />{knowledgeSpokenId === script.id && speaking ? '正在试听' : '试听本段'}
                          </button>
                        </li>
                      ))}
                    </ol>
                    {knowledgePreviewDisabled && (
                      <p className="evidence-note">实时课堂进行中：知识脚本试听已暂停，不会把脚本发送给实时模型；请结束实时对话后再试听。</p>
                    )}
                    {speaking && onStopSpeech && (
                      <button type="button" className="preview-button" onClick={() => { setKnowledgeSpokenId(null); onStopSpeech(); }}>停止试听</button>
                    )}
                  </div>
                  <details className="knowledge-agent-runs">
                    <summary>查看 AgentRun（{knowledgeResult.agentRuns.length}）</summary>
                    <ul>
                      {knowledgeResult.agentRuns.map((run) => (
                        <li key={run.agentRunId}>
                          <code>{run.agent}</code> · {run.status} · {run.mode} · {run.modelVersion} · {run.promptVersion}
                          {' '}· schema {run.schemaVersion} · 来源 {run.sourceRefKeys.length} · confidence {run.confidence ?? '—'} · {run.durationMs}ms
                        </li>
                      ))}
                    </ul>
                  </details>
                  <p className="evidence-note">Agent 只读概念图与课程来源，不写证据、知识状态或掌握；confidence 只表示来源/结构完整度，不是儿童掌握概率。语音脚本是规则模板，不是教材原文；试听只代表听过。</p>
                </div>
              ) : <p className="lesson-timeline-empty">没有找到这个知识点的解析。</p>}
            </>
          ) : <p className="lesson-timeline-empty">当前课程包没有可解析的概念。</p>}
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
          <div className="setting-title-row"><div><h3>英语示范语速</h3><p>实时由教学指令控速；普通点读用播放器降速并尽可能保持音高</p></div></div>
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

        <section className="settings-section" aria-label="实时媒体模式">
          <div className="setting-title-row"><div><h3>实时媒体模式</h3><p>实时学习默认请求摄像头和麦克风；也可以只用麦克风</p></div></div>
          <label className="consent-row">
            <input type="checkbox" checked={settings.voiceOnlyMode} onChange={(event) => onVoiceOnlyMode(event.target.checked)} />
            <span>
              <strong>纯语音模式（不启用摄像头）</strong>
              <p>开启后，下次开始实时对话只请求麦克风，不请求摄像头、不显示或发送视频画面；自动抓拍与“点选识物”在实时中不可用，仍可正常实时对话、跟芽芽上课、听词点图与绘本共读。关闭后下次实时恢复摄像头+麦克风。该选项不替代家长授权；设置只保存在本机，随备份保存。</p>
            </span>
          </label>
        </section>

        <section className="settings-section safety-agent-section" aria-label="声音守护">
          <div className="setting-title-row"><div><h3>声音守护（本机独立代理）</h3><p>仅在实时学习且麦克风开启时分析；不录音、不上传音频、不替家长作判断</p></div></div>
          <label className="consent-row">
            <input type="checkbox" checked={settings.soundSafetyEnabled} onChange={(event) => onSoundSafety(event.target.checked)} />
            <span>
              <strong>提醒疑似持续哭闹样声音、持续较大声与转写中的成人不当用语</strong>
              <p>启用后，本机用音量、频谱与保守词表给出提示：疑似哭闹样声音或不当转写会暂停课堂并提醒家长，较大声只提醒。它是近似信号，可能漏报/误报，不能确认是谁、不能说孩子或家长“做错了”。{soundSafetyMonitoring ? ' 当前正在分析本机麦克风。' : ' 当前未在分析麦克风。'}</p>
            </span>
          </label>
          {safetyEvents.length > 0 && (
            <ul className="safety-history-list">
              {[...safetyEvents].slice(-4).reverse().map((event) => (
                <li key={event.id}><span>{SAFETY_KIND_LABEL[event.kind]}</span><small>{new Date(event.at).toLocaleTimeString()}{event.acknowledged ? ' · 已确认' : ' · 待查看'}</small></li>
              ))}
            </ul>
          )}
        </section>

        <section className="settings-section backup-section">
          <div className="setting-title-row"><div><h3>本机数据备份</h3><p>包含设置、物品卡、证据、课堂进度、决策/计划、会话、安全提醒、课程包与导入来源；不包含访问口令、家长授权、原始音视频或完整对话。备份为明文 JSON，含出生日期与教材来源，请妥善保管。</p></div></div>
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
          <div className="info-row"><LockKeyhole size={20} /><div><strong>原始媒体会发送给阿里云百炼处理</strong><p>识物图片经服务端转发，实时音频通过 WebRTC 链路处理；开启摄像头且连续 3 次对话失败、约 2 分钟无新语音后会自动抓拍一帧识物（可关闭摄像头），导入教材的句卡会作为实时课堂/规划上下文发送。本应用不主动把儿童原始音视频保存到自有数据库；百炼与托管平台的处理和留存以其政策为准，不承诺“数据绝不留存”。API Key 不会发送到浏览器。</p></div></div>
          <div className="info-row"><Database size={20} /><div><strong>文字学习记忆仅在这台设备</strong><p>浏览器 localStorage 保存物品卡、证据、课堂进度、决策/计划、会话、安全提醒、设置、课程包与导入来源；不保存原始音视频或完整转写。当前物品卡 {learningCardCount} 张；{hasLearningData ? '存在本机学习记录' : '还没有本机学习记录'}。</p><button type="button" className="clear-learning-button" onClick={onClearLearning} disabled={!hasLearningData}><Trash2 size={14} />清空学习记忆</button><p>清空物品卡、证据、课堂进度、决策/计划、会话、安全提醒与今日句卡；保留设置、课程包、授权与口令。</p></div></div>
          <div className="info-row"><Trash2 size={20} /><div><strong>清除全部本机数据</strong><p>删除这台设备上的全部 yaya-* 数据（含设置、课程包、导入来源、物品卡、学习记录、家长授权、访问口令与云档案 outbox）。重载后会恢复默认空状态，需重新配置与授权；此操作无法撤销，建议先导出备份。</p><button type="button" className="clear-learning-button" onClick={onClearAllData}>清除全部本机数据</button></div></div>
          <p className="consent-note">这里的授权不包含儿童声纹识别或声音复刻；这些敏感功能需要单独明确授权。</p>
          <div className="info-row"><Plus size={20} /><div><strong>添加到 iPhone / iPad 主屏幕</strong><p className="inline-help">在 Safari 点 <Share size={15} /> 分享，再选“添加到主屏幕”。横屏、竖屏都可以使用。</p></div></div>
          <div className="info-row"><Search size={20} /><div><strong>当前检索模式：{config?.guideMode ? GUIDE_MODE_LABEL[config.guideMode] : '未知'}</strong></div></div>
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
