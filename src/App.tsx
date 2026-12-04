import { useCallback, useEffect, useRef, useState } from 'react';
import { Camera, Check, FlaskConical, Info, LibraryBig, LoaderCircle, Mic, MicOff, ScanLine, Settings2, Square, Volume2, Wrench, X } from 'lucide-react';
import { Brand } from './components/Brand';
import { ChatPanel } from './components/ChatPanel';
import { LearningStage } from './components/LearningStage';
import { SettingsSheet } from './components/SettingsSheet';
import { WordCardPanel } from './components/WordCardPanel';
import { useRealtimeTutor } from './hooks/useRealtimeTutor';
import { useSpeech } from './hooks/useSpeech';
import { AGE_BANDS, DEMO_OBJECTS, INITIAL_MESSAGE, type DemoObject } from './lib/data';
import { apiUrl } from './lib/api';
import { captureVisibleFrame } from './lib/media';
import { httpPerformanceErrorCode, performanceErrorCode, recordPerformance, serverTimingDuration } from './lib/performance';
import { loadTutorSettings, saveTutorSettings } from './lib/persona';
import { loadParentConsent, saveParentConsent } from './lib/privacy';
import { containsPraise, parseWordCard } from './lib/tutor';
import { clearLearningProfile, learningSummary, loadLearningProfile, lookupLearningObject, recentLearningCards, recordIdentification, recordPractice, saveLearningProfile, startLearningSession } from './lib/learning';
import { objectKnowledgeResult } from './lib/objectLibrary';
import { VisionTaskManager } from './lib/visionTasks';
import type { AppConfig, BoundingBox, ChatMessage, Identification, IdentificationToolResult, IdentificationTrigger, LearningProfile, Point, SpeechSpeed, TutorSettings, VoiceId, VisionTaskIdentity, WordCard } from './lib/types';
import './styles.css';

function practiceInvitation(ageBand: TutorSettings['ageBand'], english: string) {
  if (ageBand === '2-3') return `再听一遍，${english}。`;
  if (ageBand === '3-4') return `愿意的话，也可以跟着说 ${english}。`;
  return `也可以试着用 ${english} 说一句生活里的话。`;
}

export default function App() {
  const [config, setConfig] = useState<AppConfig | null>(null);
  const [mode, setMode] = useState<'live' | 'demo'>('demo');
  const [settings, setSettings] = useState<TutorSettings>(loadTutorSettings);
  const [parentConsent, setParentConsent] = useState(loadParentConsent);
  const [learningProfile, setLearningProfile] = useState<LearningProfile>(loadLearningProfile);
  const learningProfileRef = useRef(learningProfile);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [messages, setMessages] = useState<ChatMessage[]>([{ id: 'welcome', role: 'assistant', text: INITIAL_MESSAGE }]);
  const pendingAssistantMessagesRef = useRef(new Map<string, { text: string; pending: boolean }>());
  const assistantFrameRef = useRef<number | null>(null);
  const [word, setWord] = useState<WordCard | null>(null);
  const [point, setPoint] = useState<Point | null>(null);
  const [bbox, setBbox] = useState<BoundingBox | null>(null);
  const [identifying, setIdentifying] = useState(false);
  const visionTasksRef = useRef(new VisionTaskManager());
  const knowledgeCacheRef = useRef(new Map<string, Record<string, unknown>>());
  const [celebrating, setCelebrating] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const micBeforeSpeechRef = useRef(false);
  const celebrationTimerRef = useRef<number | null>(null);
  const bboxTimerRef = useRef<number | null>(null);

  const showToast = useCallback((message: string) => setToast(message), []);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(null), 4800);
    return () => window.clearTimeout(timer);
  }, [toast]);

  useEffect(() => {
    let cancelled = false;
    fetch(apiUrl('/config'))
      .then(async (response) => {
        if (!response.ok) throw new Error('config unavailable');
        return await response.json() as AppConfig;
      })
      .then((value) => {
        if (cancelled) return;
        setConfig(value);
        if (value.configured) setMode('live');
      })
      .catch(() => {
        if (!cancelled) setConfig({ configured: false, region: 'cn-beijing', realtimeModel: '', visionModel: '', ttsModel: '' });
      });
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    saveTutorSettings(settings);
  }, [settings]);

  const commitLearningProfile = useCallback((next: LearningProfile) => {
    knowledgeCacheRef.current.clear();
    learningProfileRef.current = next;
    setLearningProfile(next);
  }, []);

  useEffect(() => {
    saveLearningProfile(learningProfile);
  }, [learningProfile]);

  const celebrateIfPraised = useCallback((text: string) => {
    if (!containsPraise(text)) return;
    setCelebrating(true);
    if (celebrationTimerRef.current) window.clearTimeout(celebrationTimerRef.current);
    celebrationTimerRef.current = window.setTimeout(() => setCelebrating(false), 3600);
  }, []);

  const cancelPendingIdentification = useCallback((sessionId?: string) => {
    if (sessionId) visionTasksRef.current.cancelSession(sessionId);
    else visionTasksRef.current.cancelAll();
    setIdentifying(visionTasksRef.current.hasActive());
  }, []);

  const flushAssistantMessages = useCallback(() => {
    if (assistantFrameRef.current !== null) window.cancelAnimationFrame(assistantFrameRef.current);
    assistantFrameRef.current = null;
    const pending = pendingAssistantMessagesRef.current;
    if (!pending.size) return;
    const updates = [...pending];
    pending.clear();
    setMessages((current) => {
      const next = [...current];
      for (const [responseId, update] of updates) {
        const id = `assistant-${responseId}`;
        const cleanText = parseWordCard(update.text).cleanText;
        const index = next.findIndex((message) => message.id === id);
        if (index < 0) next.push({ id, role: 'assistant', text: cleanText, pending: update.pending });
        else next[index] = { ...next[index], text: cleanText, pending: update.pending };
      }
      return next;
    });
  }, []);

  const clearPendingAssistantMessages = useCallback(() => {
    if (assistantFrameRef.current !== null) window.cancelAnimationFrame(assistantFrameRef.current);
    assistantFrameRef.current = null;
    pendingAssistantMessagesRef.current.clear();
  }, []);

  const realtime = useRealtimeTutor({
    onChildTranscript: (text) => {
      setMessages((current) => [...current, { id: `child-${Date.now()}`, role: 'child', text }]);
      const profile = learningProfileRef.current;
      const currentCard = profile.cards.find((card) => card.id === profile.currentCardId);
      if (currentCard && text.toLowerCase().includes(currentCard.english.toLowerCase())) {
        commitLearningProfile(recordPractice(profile, currentCard.id, true));
      }
    },
    onAssistantDelta: (responseId, text) => {
      pendingAssistantMessagesRef.current.set(responseId, { text, pending: true });
      if (assistantFrameRef.current !== null) return;
      assistantFrameRef.current = window.requestAnimationFrame(flushAssistantMessages);
    },
    onAssistantDone: (responseId, text) => {
      pendingAssistantMessagesRef.current.set(responseId, { text, pending: false });
      flushAssistantMessages();
      celebrateIfPraised(parseWordCard(text).cleanText);
    },
    onChildSpeechStart: () => stopSpeech(),
    onIdentifyRequest: (trigger, task) => identifyLiveObject(trigger, task),
    onVisionSessionEnd: cancelPendingIdentification,
    onLookupObject: (query) => {
      const key = query.trim().toLowerCase();
      const cached = knowledgeCacheRef.current.get(key);
      if (cached) return cached;
      const result = objectKnowledgeResult(lookupLearningObject(learningProfileRef.current, query));
      if (knowledgeCacheRef.current.size >= 40) {
        const oldest = knowledgeCacheRef.current.keys().next().value;
        if (oldest !== undefined) knowledgeCacheRef.current.delete(oldest);
      }
      knowledgeCacheRef.current.set(key, result);
      return result;
    },
    onError: showToast,
    onPlaybackBlocked: () => showToast('请点一下“听一听”开启声音，或检查设备静音开关。'),
  });
  const { speak, stop: stopSpeech, speaking } = useSpeech();

  useEffect(() => () => {
    clearPendingAssistantMessages();
    if (celebrationTimerRef.current) window.clearTimeout(celebrationTimerRef.current);
    if (bboxTimerRef.current) window.clearTimeout(bboxTimerRef.current);
    cancelPendingIdentification();
  }, [cancelPendingIdentification, clearPendingAssistantMessages]);

  const playbackChange = useCallback((playing: boolean) => {
    if (!realtime.active) return;
    if (playing) {
      micBeforeSpeechRef.current = realtime.muted;
      realtime.setMicrophoneMuted(true);
    } else {
      realtime.setMicrophoneMuted(micBeforeSpeechRef.current);
    }
  }, [realtime.active, realtime.muted, realtime.setMicrophoneMuted]);

  const speakText = useCallback(async (text: string) => {
    if (realtime.active && realtime.narrate(text)) return;
    try {
      await speak({ text, voice: settings.voice, speed: settings.speed, configured: Boolean(config?.configured), onPlaybackChange: playbackChange });
    } catch (error) {
      showToast(error instanceof Error ? error.message : '语音暂时没有播放成功，请再试一次。');
    }
  }, [config?.configured, playbackChange, realtime.active, realtime.narrate, settings, showToast, speak]);

  const selectDemoObject = useCallback((object: DemoObject) => {
    clearPendingAssistantMessages();
    cancelPendingIdentification();
    realtime.stop();
    setMode('demo');
    setWord(object);
    setBbox(null);
    setPoint(null);
    setCelebrating(false);
    const childMessage: ChatMessage = { id: `demo-child-${Date.now()}`, role: 'child', text: '这是什么？' };
    const answer = `这是${object.chinese}，${object.english}。${object.example} ${object.exampleChinese} ${practiceInvitation(settings.ageBand, object.english)}`;
    const assistantMessage: ChatMessage = { id: `demo-assistant-${Date.now()}`, role: 'assistant', text: answer };
    setMessages((current) => [...current.slice(-5), childMessage, assistantMessage]);
    void speakText(answer);
  }, [cancelPendingIdentification, clearPendingAssistantMessages, realtime.stop, settings.ageBand, speakText]);

  const startLive = async () => {
    if (!parentConsent) {
      setSettingsOpen(true);
      showToast('请家长先阅读隐私说明并勾选授权，再开始实时学习。');
      return;
    }
    cancelPendingIdentification();
    stopSpeech();
    clearPendingAssistantMessages();
    setBbox(null);
    setPoint(null);
    setMessages([{ id: `welcome-${Date.now()}`, role: 'assistant', text: settings.persona.opening }]);
    setWord(null);
    try {
      const nextProfile = startLearningSession(learningProfileRef.current);
      commitLearningProfile(nextProfile);
      await realtime.start(settings, learningSummary(nextProfile));
    } catch (error) {
      showToast(error instanceof Error ? error.message : '启动失败，请再试一次。');
    }
  };

  const repeatWord = () => {
    if (!word) return;
    void speakText(`这是${word.chinese}，${word.english}。${word.example}。${word.exampleChinese}。${practiceInvitation(settings.ageBand, word.english)}`);
  };

  async function identifyLiveObject(trigger: IdentificationTrigger, identity: VisionTaskIdentity): Promise<IdentificationToolResult> {
    const requestId = identity.taskId;
    const startedAt = performance.now();
    let serverMs: number | undefined;
    let failureCode: string | undefined;
    let identifyRecorded = false;
    const recordVision = (status: 'ok' | 'error', error?: unknown) => {
      if (identifyRecorded) return;
      identifyRecorded = true;
      recordPerformance({
        metric: 'vision.identify',
        durationMs: performance.now() - startedAt,
        status,
        ...(status === 'error' ? { errorCode: failureCode || performanceErrorCode(error) } : {}),
        requestId,
        sessionId: identity.sessionId,
        ...(serverMs === undefined ? {} : { serverMs }),
      });
    };
    const video = realtime.videoRef.current;
    if (!video || !realtime.active) {
      failureCode = 'invalid_state';
      recordVision('error');
      return { status: 'error', taskStatus: 'failed', ...identity, requestId, message: '请先开始实时对话并开启摄像头。' };
    }
    const manager = visionTasksRef.current;
    const task = manager.begin(identity);
    const cancelled = (): IdentificationToolResult => ({
      status: 'error',
      taskStatus: manager.getStatus(task.taskId) || 'cancelled',
      ...identity,
      requestId,
      cancelled: true,
    });
    if (!manager.markProcessing(task)) return cancelled();
    task.timeoutId = window.setTimeout(() => {
      task.controller.abort(new DOMException('芽芽看得有点久，这次超时了，请再试一次。', 'TimeoutError'));
    }, 50_000);
    setIdentifying(true);
    if (bboxTimerRef.current) window.clearTimeout(bboxTimerRef.current);
    bboxTimerRef.current = null;
    setBbox(null);
    const profile = learningProfileRef.current;
    const excludeEnglish = trigger === 'automatic_timeout'
      ? recentLearningCards(profile).map((card) => card.english).slice(0, 8)
      : [];
    try {
      const captureStartedAt = performance.now();
      let image: string;
      try {
        image = captureVisibleFrame(video);
        recordPerformance({ metric: 'vision.capture', durationMs: performance.now() - captureStartedAt, status: 'ok', requestId, sessionId: identity.sessionId });
      } catch (error) {
        recordPerformance({ metric: 'vision.capture', durationMs: performance.now() - captureStartedAt, status: 'error', errorCode: performanceErrorCode(error), requestId, sessionId: identity.sessionId });
        throw error;
      }
      const response = await fetch(apiUrl('/identify'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Request-Id': requestId },
        body: JSON.stringify({ image, point: trigger === 'manual' ? point : null, excludeEnglish, ...identity }),
        signal: task.controller.signal,
      });
      serverMs = serverTimingDuration(response);
      const result = await response.json() as Identification & Partial<VisionTaskIdentity> & { error?: string };
      if (!manager.isCurrent(task)) return cancelled();
      if (!response.ok) {
        failureCode = httpPerformanceErrorCode(response.status);
        throw new Error(result.error || '这次没有看清楚，请再试一次。');
      }
      if (result.taskId !== identity.taskId || result.sessionId !== identity.sessionId || result.captureSeq !== identity.captureSeq) {
        failureCode = 'identity_mismatch';
        throw new Error('识物结果与当前画面不匹配，请再试一次。');
      }
      recordVision('ok');
      if (result.status !== 'ok') {
        if (!manager.finish(task, 'completed')) return cancelled();
        return { status: 'unclear', taskStatus: 'completed', ...identity, requestId, message: result.message || '我还看不清，请让小手稳一稳，再靠近一点。' };
      }
      if (excludeEnglish.some((english) => english.toLowerCase() === result.english.toLowerCase())) {
        if (!manager.finish(task, 'completed')) return cancelled();
        return { status: 'unclear', taskStatus: 'completed', ...identity, requestId, message: '我还是只看到刚才的物品，请换一个物品再让我看看。' };
      }
      const recorded = recordIdentification(learningProfileRef.current, result);
      if (!recorded.card) {
        if (!manager.finish(task, 'completed')) return cancelled();
        return { status: 'unclear', taskStatus: 'completed', ...identity, requestId, message: '这次还没有看清楚，请再试一次。' };
      }
      if (!manager.finish(task, 'completed')) return cancelled();
      commitLearningProfile(recorded.profile);
      setWord(recorded.card);
      setBbox(result.bbox || null);
      setPoint(null);
      if (bboxTimerRef.current) window.clearTimeout(bboxTimerRef.current);
      bboxTimerRef.current = window.setTimeout(() => setBbox(null), 6000);
      const answer = `这是${result.chinese}，${result.english}。${result.example} ${result.exampleChinese} ${practiceInvitation(settings.ageBand, result.english)}`;
      return { status: 'ok', taskStatus: 'completed', ...identity, requestId, card: recorded.card, answer };
    } catch (error) {
      const taskStatus = manager.getStatus(task.taskId);
      if (taskStatus === 'expired') {
        failureCode = 'timeout';
        recordVision('error', error);
        return cancelled();
      }
      if (taskStatus === 'cancelled' || !manager.isCurrent(task)) return cancelled();
      recordVision('error', error);
      const timedOut = error instanceof DOMException && error.name === 'TimeoutError';
      const message = timedOut
        ? '芽芽看得有点久，这次超时了，请再试一次。'
        : error instanceof Error ? error.message : '识物失败，请再试一次。';
      manager.finish(task, 'failed');
      if (trigger === 'manual') showToast(message);
      return { status: 'error', taskStatus: 'failed', ...identity, requestId, message };
    } finally {
      setIdentifying(manager.hasActive());
    }
  }

  const identify = () => {
    if (mode === 'live') {
      realtime.requestIdentification('manual');
      return;
    }
    const demo = DEMO_OBJECTS.find((object) => object.english === word?.english) || DEMO_OBJECTS[0];
    selectDemoObject(demo);
  };

  const identifyStablePoint = useCallback(() => {
    realtime.requestIdentification('manual');
  }, [realtime.requestIdentification]);

  const toggleCamera = useCallback(() => {
    setPoint(null);
    setBbox(null);
    realtime.toggleCamera();
  }, [realtime.toggleCamera]);

  const changeMode = (next: 'live' | 'demo') => {
    if (next === mode) return;
    clearPendingAssistantMessages();
    cancelPendingIdentification();
    realtime.stop();
    stopSpeech();
    setMode(next);
    setWord(null);
    setPoint(null);
    setBbox(null);
    setMessages([{ id: `mode-${Date.now()}`, role: 'assistant', text: next === 'live' ? '准备好你发现的物品，开始后指给芽芽看吧！' : INITIAL_MESSAGE }]);
  };

  const primaryAction = () => {
    if (mode === 'demo') {
      if (word) repeatWord();
      else selectDemoObject(DEMO_OBJECTS[0]);
    } else if (realtime.active) {
      realtime.setMicrophoneMuted(!realtime.muted);
    } else {
      void startLive();
    }
  };

  const updateAgeBand = (ageBand: TutorSettings['ageBand']) => {
    setSettings((current) => ({ ...current, ageBand }));
    if (realtime.active) showToast('新年龄段已保存，请结束并重新开始实时学习后生效。');
  };
  const updateVoice = (voice: VoiceId) => {
    setSettings((current) => ({ ...current, voice }));
    if (realtime.active) showToast('实时音色需要重新建立连接：当前对话和实时点读都会在结束并重新开始后更换。');
  };
  const updateSpeed = (speed: SpeechSpeed) => {
    setSettings((current) => ({ ...current, speed }));
    if (realtime.active) showToast('新语速已保存，当前实时会话会在结束并重新开始后更新教学节奏。');
  };
  const updateParentConsent = (accepted: boolean) => {
    setParentConsent(accepted);
    saveParentConsent(accepted);
    if (accepted) return;
    clearPendingAssistantMessages();
    cancelPendingIdentification();
    realtime.stop();
    stopSpeech();
    setMode('demo');
    showToast('已撤销实时学习授权，摄像头和麦克风已停止。');
  };

  const clearLearning = () => {
    if (!window.confirm('确定清空这台设备上的物品卡、练习次数和最近学习状态吗？此操作无法撤销。')) return;
    clearPendingAssistantMessages();
    cancelPendingIdentification();
    realtime.stop();
    stopSpeech();
    commitLearningProfile(clearLearningProfile());
    setMode('demo');
    setWord(null);
    setPoint(null);
    setBbox(null);
    setMessages([{ id: `cleared-${Date.now()}`, role: 'assistant', text: INITIAL_MESSAGE }]);
    showToast('这台设备上的学习记忆已清空。');
  };

  const libraryCards = recentLearningCards(learningProfile);
  const starting = realtime.phase === 'requesting' || realtime.phase === 'connecting';
  const liveVisible = mode === 'live' && realtime.phase !== 'idle';
  const primaryLabel = starting
    ? '正在连接…'
    : mode === 'demo'
      ? word ? '跟芽芽读一遍' : '点一个物品开始吧'
      : realtime.active
        ? realtime.muted ? '点一下继续说话' : '我在听，直接说'
        : '开始和芽芽对话';

  return (
    <div className="app-shell">
      <header className="app-header">
        <Brand />
        <div className="header-actions">
          {config?.configured && (
            <div className="mode-switch" aria-label="学习模式">
              <button type="button" className={mode === 'demo' ? 'selected' : ''} onClick={() => changeMode('demo')}><FlaskConical size={15} />演示</button>
              <button type="button" className={mode === 'live' ? 'selected' : ''} onClick={() => changeMode('live')}><Camera size={15} />实时</button>
            </div>
          )}
          <span className={`connection-pill ${realtime.active ? 'is-connected' : ''}`}>
            {mode === 'demo' ? <FlaskConical size={14} /> : <i />}
            {mode === 'demo' ? '体验演示' : realtime.active ? '实时对话中' : config ? '百炼已就绪' : '检查配置中'}
          </span>
          <a href="/admin" className="parent-settings-button" aria-label="打开调试后台" title="打开调试后台"><Wrench size={19} /><span>调试后台</span></a>
          <button type="button" className="parent-settings-button" onClick={() => setSettingsOpen(true)} aria-label="家长设置"><Settings2 size={19} /><span>家长设置</span></button>
        </div>
      </header>

      <main className="app-main">
        <section className="discovery-column">
          <div className="section-heading">
            <div><span className="eyebrow">LOOK · POINT · SAY</span><h1>小小世界，<em>一起说</em></h1></div>
            <span className="age-badge">{AGE_BANDS.find((age) => age.id === settings.ageBand)?.name || '2–6 岁'} 双语启蒙</span>
          </div>
          <LearningStage
            videoRef={realtime.videoRef}
            liveActive={liveVisible}
            cameraEnabled={realtime.cameraEnabled}
            identifying={identifying}
            point={point}
            bbox={bbox}
            recognizedLabel={word ? `${word.chinese} · ${word.english}` : ''}
            onToggleCamera={toggleCamera}
            onPoint={setPoint}
            onStablePoint={identifyStablePoint}
            onDemoSelect={selectDemoObject}
          />
          <div className="learning-controls">
            <button type="button" className={`primary-learning-button ${realtime.active && !realtime.muted ? 'is-listening' : ''}`} onClick={primaryAction} disabled={starting || (mode === 'live' && !realtime.active && !config?.configured)}>
              {starting ? <LoaderCircle className="spin" size={24} /> : mode === 'demo' ? <Volume2 size={24} /> : realtime.active && realtime.muted ? <MicOff size={24} /> : <Mic size={24} />}
              <span>{primaryLabel}</span>
              {realtime.active && !realtime.muted && <span className="listening-waves"><i /><i /><i /></span>}
            </button>
            <button type="button" className="identify-button" onClick={identify} disabled={mode === 'live' && !realtime.active}>
              {identifying ? <LoaderCircle className="spin" size={22} /> : <ScanLine size={22} />}
              <span>{identifying ? '重新识物' : mode === 'live' ? '点选识物' : '这是什么？'}</span>
            </button>
            {(starting || realtime.active) && (
              <button type="button" className="stop-button" onClick={() => { flushAssistantMessages(); cancelPendingIdentification(); realtime.stop(); stopSpeech(); }} aria-label="结束学习"><Square size={18} fill="currentColor" /><span>结束</span></button>
            )}
          </div>
          <p className="control-caption"><Info size={14} />{mode === 'demo' ? '演示使用内置示例，不会打开摄像头或调用识别模型。' : '点选后只在本机检查取景框是否稳定，触发时才发送一张图片识别；也可直接按“点选识物”。'}</p>
        </section>

        <aside className="learning-sidebar">
          <WordCardPanel word={word} speaking={speaking} celebrating={celebrating} onSpeak={repeatWord} />
          <section className="object-library-summary" aria-label="本机物品库">
            <div><LibraryBig size={16} /><strong>本机物品库</strong><span>{learningProfile.cards.length} 张</span></div>
            {libraryCards.length > 0 ? (
              <ul>{libraryCards.slice(0, 3).map((card) => <li key={card.id}><span>{card.chinese} · {card.english}</span><small>见过 {card.seenCount} 次</small></li>)}</ul>
            ) : <p>识别成功后自动生成卡片，只保存在这台设备。</p>}
          </section>
          <ChatPanel messages={messages} phase={mode === 'demo' ? 'idle' : realtime.phase} liveActive={realtime.active} />
          <div className="kind-note"><Check size={14} /><span>每一次尝试，都值得鼓励</span></div>
        </aside>
      </main>

      <footer className="app-footer"><span>芽芽 · 让好奇心开出语言的小芽</span><span>AI 也会看错，请陪孩子一起确认</span></footer>
      <audio ref={realtime.audioRef} autoPlay playsInline aria-hidden="true" />

      <SettingsSheet
        open={settingsOpen}
        settings={settings}
        config={config}
        secure={window.isSecureContext}
        speaking={speaking}
        learningCardCount={learningProfile.cards.length}
        parentConsent={parentConsent}
        onParentConsent={updateParentConsent}
        onClearLearning={clearLearning}
        onClose={() => setSettingsOpen(false)}
        onAgeBand={updateAgeBand}
        onVoice={updateVoice}
        onSpeed={updateSpeed}
        onPreview={() => void speakText('Hello！我是芽芽。我们一起，慢慢说英语。')}
      />

      {toast && <div className="toast" role="status"><Info size={19} /><span>{toast}</span><button type="button" onClick={() => setToast(null)} aria-label="关闭提示"><X size={17} /></button></div>}
    </div>
  );
}
