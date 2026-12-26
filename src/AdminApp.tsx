import { useCallback, useEffect, useState } from 'react';
import { Activity, ArrowLeft, CheckCircle2, CircleAlert, FlaskConical, Image as ImageIcon, LoaderCircle, LockKeyhole, LogOut, RefreshCw, ShieldCheck, Volume2, Wifi } from 'lucide-react';
import { apiUrl } from './lib/api';
import { appPassphraseHeaders, reportAppPassphraseRejected } from './lib/access';
import { VoiceLab } from './components/VoiceLab';
import { PersonaStudio } from './components/PersonaStudio';
import { VOICES } from './lib/data';
import { loadTutorSettings } from './lib/persona';
import { openRealtimeProbe } from './lib/realtimeProbe';
import { clearPerformanceRecords, getPerformanceRecords, PERFORMANCE_METRICS, summarizePerformance, type PerformanceMetric, type PerformanceRecord } from './lib/performance';
import { clearRealtimeUsageRecords, loadRealtimeUsageRecords, summarizeRealtimeUsageRecords, type RealtimeUsageRecord } from './lib/realtimeUsage';
import type { PersonaTrialResult, TutorSettings, VoiceId } from './lib/types';
import './admin.css';

type Session = {
  passwordConfigured: boolean;
  passwordIssue: string | null;
  authenticated: boolean;
};

type ProviderUsageCounts = {
  calls: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  cachedPromptTokens: number;
  reasoningTokens: number;
};

type RealtimeClientUsageSummary = {
  source: string;
  reportedBy?: string;
  verified: boolean;
  serverVerified?: boolean;
  estimated: boolean;
  billable?: boolean;
  note?: string;
  total: {
    calls: number;
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    cachedPromptTokens: number;
    reasoningTokens: number;
    textInputTokens: number;
    audioInputTokens: number;
    textOutputTokens: number;
    audioOutputTokens: number;
  };
  window: { maxSamples: number; sampleCount: number; droppedSamples: number; lastAt: string | null };
};

type LatencyStats = {
  samples: number;
  errorCount: number;
  p50Ms: number | null;
  p95Ms: number | null;
  maxMs: number | null;
  meanMs: number | null;
};

type Overview = {
  configured: boolean;
  configurationIssue: string | null;
  hasApiKey: boolean;
  apiKeyPrefixValid: boolean;
  hasWorkspaceId: boolean;
  workspaceIdFormatValid: boolean;
  region: string;
  regionValid: boolean;
  realtimeModel: string;
  visionModel: string;
  ttsModel: string;
  serverTime: string;
  v2Features?: Record<string, boolean>;
  providerUsage?: {
    source: string;
    estimated: boolean;
    total: ProviderUsageCounts;
    byRoute: Record<string, ProviderUsageCounts>;
    window: { maxSamples: number; sampleCount: number; droppedSamples: number; lastAt: string | null };
    persistence?: { mode: string; durable: boolean; sharedAcrossLocalProcesses?: boolean; writeErrors?: number };
  };
  serverLatency?: {
    source: string;
    unit: string;
    measured: boolean;
    totals: { samples: number; droppedSamples: number };
    stages?: { knowledge_search?: Record<string, { samples: number; p50Ms: number | null; p95Ms: number | null; maxMs: number | null; meanMs: number | null }> };
    window: {
      maxSamples: number;
      sampleCount: number;
      droppedSamples: number;
      lastAt: string | null;
      byRoute: Record<string, LatencyStats>;
    };
    persistence?: { mode: string; durable: boolean; sharedAcrossLocalProcesses?: boolean; writeErrors?: number };
  };
  realtimeClientUsage?: RealtimeClientUsageSummary;
};

type TestKind = 'identify' | 'speak' | 'realtime' | 'dialogue' | 'voice';
type TestOutcome = { ok: boolean; status: number; message: string };
type TestEntry = TestOutcome & { id: number; kind: TestKind; duration: number; time: string };

const testNames: Record<TestKind, string> = { identify: '识物', speak: 'TTS', realtime: '实时连接', dialogue: '中英试打', voice: '音色调试' };
const performanceNames: Record<PerformanceMetric, string> = {
  'media.permission': '摄像头/麦克风授权',
  'media.get_user_media': 'getUserMedia',
  'realtime.peer_connection': 'PC 建连总耗时',
  'realtime.ice_gathering': 'ICE gathering',
  'realtime.sdp': 'SDP 请求',
  'realtime.session_updated': '等待 session.updated',
  'realtime.first_text': '首个文本增量',
  'realtime.first_audio_event': '首个模型音频事件',
  'realtime.first_audio_playback': '首次实际播放事件',
  'vision.capture': '截图与 JPEG 编码',
  'vision.identify': '视觉识物端到端',
  'vision.teaching_dispatch': '识物结果到教学响应发出',
  'vision.result_to_audio': '识物结果到首个模型音频',
  'vision.result_to_playback': '识物结果到实际播放',
  'tts.synthesis': 'TTS 合成到 URL',
  'tts.playback': 'TTS 播放启动',
};

function formatDuration(value: number | null): string {
  if (value === null) return '—';
  if (value >= 1000) return `${(value / 1000).toFixed(2)} s`;
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ms`;
}

async function responseData(response: Response): Promise<Record<string, unknown>> {
  return await response.json().catch(() => ({})) as Record<string, unknown>;
}

function responseError(data: Record<string, unknown>, fallback: string): string {
  return typeof data.error === 'string' ? data.error : fallback;
}

async function imageForTest(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1280 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(bitmap.width * scale));
  canvas.height = Math.max(1, Math.round(bitmap.height * scale));
  const context = canvas.getContext('2d');
  if (!context) {
    bitmap.close();
    throw new Error('当前浏览器无法处理这张图片。');
  }
  context.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return canvas.toDataURL('image/jpeg', 0.82);
}

function ConfigRow({ label, ok, value, detail }: { label: string; ok: boolean; value: string; detail: string }) {
  return (
    <div className="admin-config-row">
      <span className={`admin-status-icon ${ok ? 'ok' : 'bad'}`}>{ok ? <CheckCircle2 size={17} /> : <CircleAlert size={17} />}</span>
      <div><strong>{label}</strong><small>{detail}</small></div>
      <span className={`admin-status-value ${ok ? 'ok' : 'bad'}`}>{value}</span>
    </div>
  );
}

export default function AdminApp() {
  const [session, setSession] = useState<Session | null>(null);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [pageError, setPageError] = useState('');
  const [running, setRunning] = useState<TestKind | null>(null);
  const [entries, setEntries] = useState<TestEntry[]>([]);
  const [text, setText] = useState('apple，苹果。跟着芽芽慢慢读。');
  const [voice, setVoice] = useState<VoiceId>('Momo');
  const [personaSettings, setPersonaSettings] = useState<TutorSettings>(loadTutorSettings);
  const [trials, setTrials] = useState<PersonaTrialResult[]>([]);
  const [audioUrl, setAudioUrl] = useState('');
  const [image, setImage] = useState('');
  const [imageBusy, setImageBusy] = useState(false);
  const [identification, setIdentification] = useState<Record<string, unknown> | null>(null);
  const [performanceRecords, setPerformanceRecords] = useState<PerformanceRecord[]>([]);
  const [realtimeUsageRecords, setRealtimeUsageRecords] = useState<RealtimeUsageRecord[]>(() => loadRealtimeUsageRecords());

  const refreshPerformance = useCallback(() => {
    setPerformanceRecords(getPerformanceRecords());
  }, []);

  const clearPerformance = () => {
    if (!window.confirm('确定清空这台设备上的性能样本吗？此操作无法撤销。')) return;
    clearPerformanceRecords();
    setPerformanceRecords([]);
  };

  const loadOverview = useCallback(async () => {
    const response = await fetch(apiUrl('/admin/overview'));
    const data = await responseData(response);
    if (response.status === 401) {
      setSession((current) => current ? { ...current, authenticated: false } : current);
      throw new Error('登录已过期，请重新登录。');
    }
    if (!response.ok) throw new Error(responseError(data, '配置状态读取失败。'));
    setOverview(data as unknown as Overview);
  }, []);

  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch(apiUrl('/admin/session'));
        const data = await responseData(response);
        if (!response.ok) throw new Error(responseError(data, '后台状态读取失败。'));
        if (cancelled) return;
        setSession(data as unknown as Session);
        if (data.authenticated) await loadOverview();
      } catch (error) {
        if (!cancelled) setPageError(error instanceof Error ? error.message : '后台暂时不可用。');
      }
    })();
    return () => { cancelled = true; };
  }, [loadOverview]);

  useEffect(() => {
    if (session?.authenticated) refreshPerformance();
  }, [refreshPerformance, session?.authenticated]);

  async function login(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setPageError('');
    try {
      const response = await fetch(apiUrl('/admin/login'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      const data = await responseData(response);
      if (!response.ok) throw new Error(responseError(data, '登录失败。'));
      setPassword('');
      setSession({ passwordConfigured: true, passwordIssue: null, authenticated: true });
      await loadOverview();
    } catch (error) {
      setPageError(error instanceof Error ? error.message : '登录失败。');
    } finally {
      setBusy(false);
    }
  }

  async function logout() {
    await fetch(apiUrl('/admin/logout'), { method: 'POST' }).catch(() => undefined);
    setSession({ passwordConfigured: true, passwordIssue: null, authenticated: false });
    setOverview(null);
    setEntries([]);
    setAudioUrl('');
    setIdentification(null);
  }

  async function refreshOverview() {
    setBusy(true);
    setPageError('');
    try {
      await loadOverview();
    } catch (error) {
      setPageError(error instanceof Error ? error.message : '配置状态读取失败。');
    } finally {
      setBusy(false);
    }
  }

  async function execute(kind: TestKind, operation: () => Promise<TestOutcome>) {
    setRunning(kind);
    setPageError('');
    const started = performance.now();
    try {
      const outcome = await operation();
      setEntries((current) => [{ ...outcome, id: Date.now(), kind, duration: Math.round(performance.now() - started), time: new Date().toLocaleTimeString('zh-CN') }, ...current].slice(0, 10));
    } catch (error) {
      const status = error instanceof Error && 'status' in error && typeof error.status === 'number' ? error.status : 0;
      setEntries((current) => [{ ok: false, status, message: error instanceof Error ? error.message : '测试请求失败。', id: Date.now(), kind, duration: Math.round(performance.now() - started), time: new Date().toLocaleTimeString('zh-CN') }, ...current].slice(0, 10));
    } finally {
      setRunning(null);
    }
  }

  async function testSpeak(textValue = text, selectedVoice = voice) {
    await execute('speak', async () => {
      const response = await fetch(apiUrl('/speak'), {
        method: 'POST',
        headers: appPassphraseHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ text: textValue, voice: selectedVoice }),
      });
      reportAppPassphraseRejected(response);
      const data = await responseData(response);
      if (!response.ok) return { ok: false, status: response.status, message: responseError(data, '语音合成失败。') };
      if (typeof data.audioUrl !== 'string') return { ok: false, status: 502, message: '接口未返回音频地址。' };
      setAudioUrl(data.audioUrl);
      return { ok: true, status: response.status, message: `${selectedVoice} 合成成功，已获得 HTTPS 音频。` };
    });
  }

  async function selectImage(file: File | undefined) {
    if (!file) return;
    setImageBusy(true);
    setPageError('');
    try {
      setImage(await imageForTest(file));
      setIdentification(null);
    } catch (error) {
      setPageError(error instanceof Error ? error.message : '图片处理失败。');
    } finally {
      setImageBusy(false);
    }
  }

  async function testIdentify() {
    await execute('identify', async () => {
      const response = await fetch(apiUrl('/identify'), {
        method: 'POST',
        headers: appPassphraseHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ image, point: null }),
      });
      reportAppPassphraseRejected(response);
      const data = await responseData(response);
      if (!response.ok) return { ok: false, status: response.status, message: responseError(data, '识物请求失败。') };
      setIdentification(data);
      return { ok: true, status: response.status, message: `识别成功：${String(data.chinese || '')} / ${String(data.english || '')}` };
    });
  }

  async function testRealtime() {
    await execute('realtime', async () => {
      const probe = await openRealtimeProbe(personaSettings, () => undefined);
      probe.close();
      return { ok: true, status: 200, message: `角色 v${personaSettings.persona.version} · ${personaSettings.voice}：SDP 和 session.updated 成功；未开启摄像头或麦克风。` };
    });
  }

  async function testDialogue() {
    setTrials([]);
    await execute('dialogue', async () => {
      const scenarios = [
        { id: 'chinese', label: '中文输入', input: '你好，芽芽。我们今天可以聊什么？' },
        { id: 'english', label: '英文输入', input: 'Hello, Yaya! I like red apples. What about you?' },
        { id: 'mixed', label: '中英混合输入', input: '我想玩 ball，你可以问我一个 English 问题吗？' },
      ];
      let activeTurn: {
        responseId: string;
        text: string;
        resolve: (text: string) => void;
        reject: (error: Error) => void;
        timer: number;
      } | null = null;
      const probe = await openRealtimeProbe(personaSettings, (message) => {
        const type = String(message.type || '');
        if ((type === 'error' || type === 'session.error') && activeTurn) {
          const error = message.error as { message?: string } | undefined;
          activeTurn.reject(new Error(error?.message || '真实模型试打失败。'));
          return;
        }
        if (!activeTurn) return;
        if (type === 'response.created') {
          const response = message.response as { id?: string } | undefined;
          activeTurn.responseId = String(response?.id || message.response_id || 'current');
          return;
        }
        if (type === 'response.output_audio_transcript.delta' || type === 'response.audio_transcript.delta' || type === 'response.text.delta') {
          const responseId = String(message.response_id || 'current');
          if (activeTurn.responseId && activeTurn.responseId !== responseId) return;
          activeTurn.responseId = responseId;
          activeTurn.text += String(message.delta || '');
          return;
        }
        if (type === 'response.done') {
          const response = message.response as { id?: string; output?: Array<{ content?: Array<{ transcript?: string; text?: string }> }> } | undefined;
          const responseId = String(response?.id || message.response_id || 'current');
          if (activeTurn.responseId && activeTurn.responseId !== responseId) return;
          const output = response?.output?.flatMap((item) => item.content || []).map((item) => item.transcript || item.text || '').join(' ') || '';
          window.clearTimeout(activeTurn.timer);
          activeTurn.resolve((activeTurn.text || output).trim());
        }
      });
      try {
        const results: PersonaTrialResult[] = [];
        for (const scenario of scenarios) {
          const output = await new Promise<string>((resolve, reject) => {
            const timer = window.setTimeout(() => reject(new Error(`${scenario.label}等待回复超时。`)), 45_000);
            activeTurn = { responseId: '', text: '', resolve, reject, timer };
            try {
              probe.send({
                type: 'conversation.item.create',
                item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: scenario.input }] },
              });
              probe.send({ type: 'response.create' });
            } catch (error) {
              window.clearTimeout(timer);
              reject(error instanceof Error ? error : new Error('试打事件发送失败。'));
            }
          });
          activeTurn = null;
          const hasChinese = /\p{Script=Han}/u.test(output);
          const hasEnglish = /[A-Za-z]/.test(output);
          const passed = scenario.id === 'chinese'
            ? hasChinese && hasEnglish
            : scenario.id === 'english' ? hasEnglish : hasEnglish && /ball/i.test(output);
          const result = {
            ...scenario,
            output,
            passed,
            detail: scenario.id === 'chinese'
              ? '基础文本检查：中文回应并带出相关英文；实际语义和语音仍需人工复核。'
              : scenario.id === 'english'
                ? '基础文本检查：检测到英文回应；实际语义、语速和发音仍需人工复核。'
                : '基础文本检查：混合输入后围绕 ball 给出英文回应；实际语义仍需人工复核。',
          };
          results.push(result);
          setTrials([...results]);
        }
        const passed = results.every((result) => result.passed);
        return { ok: passed, status: 200, message: `真实模型完成 ${results.length} 轮中英试打，基础文本检查 ${results.filter((result) => result.passed).length}/${results.length}；不等于儿童语音或苹果真机验收。` };
      } finally {
        activeTurn = null;
        probe.close();
      }
    });
  }

  const performanceSummary = summarizePerformance(performanceRecords);
  const realtimeUsageSummary = summarizeRealtimeUsageRecords(realtimeUsageRecords);
  const realtimeClientUsage = overview?.realtimeClientUsage;
  const providerUsageRoutes = Object.entries(overview?.providerUsage?.byRoute || {});
  const serverLatencyRoutes = Object.entries(overview?.serverLatency?.window?.byRoute || {});
  const ragStageRows = Object.entries(overview?.serverLatency?.stages?.knowledge_search || {})
    .filter(([, value]) => value.samples > 0);
  const durableObservability = overview?.providerUsage?.persistence?.mode === 'sqlite_local'
    || overview?.serverLatency?.persistence?.mode === 'sqlite_local';
  const ragStageLabels: Record<string, string> = {
    lexical: '词面 FTS', embedding: '查询 embedding', vectorSql: '向量 SQL', rerank: 'rerank', total: '本地服务 total',
  };

  if (!session) {
    return <main className="admin-loading"><LoaderCircle className="spin" size={28} /><p>{pageError || '正在读取后台状态…'}</p></main>;
  }

  if (!session.authenticated) {
    return (
      <main className="admin-login-page">
        <section className="admin-login-card" aria-labelledby="admin-login-title">
          <a href="/" className="admin-back-link"><ArrowLeft size={16} />返回儿童端</a>
          <div className="admin-login-mark"><LockKeyhole size={28} /></div>
          <span className="admin-eyebrow">YAYA CONSOLE</span>
          <h1 id="admin-login-title">芽芽调试台</h1>
          <p>仅用于管理员诊断配置和云端接口。</p>
          {!session.passwordConfigured && (
            <div className="admin-setup-notice">
              <strong>后台尚未启用</strong>
              <p>请在托管平台的服务端环境变量中设置 <code>ADMIN_PASSWORD</code>，密码至少 12 位。不要把它写进前端或发送到聊天中。</p>
              {session.passwordIssue === 'invalid-length' && <small>当前密码长度不符合要求，请设置为 12–256 位。</small>}
              {session.passwordIssue === 'placeholder' && <small>当前仍是示例占位密码，请改成只有你知道的长随机密码（12–256 位）并重启服务。</small>}
            </div>
          )}
          <form onSubmit={login} className="admin-login-form">
            <label htmlFor="admin-password">管理员密码</label>
            <input id="admin-password" type="password" value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password" autoFocus disabled={!session.passwordConfigured || busy} />
            <button type="submit" disabled={!session.passwordConfigured || busy || !password}>
              {busy ? <LoaderCircle className="spin" size={18} /> : <LockKeyhole size={18} />}登录调试台
            </button>
          </form>
          {pageError && <p className="admin-error" role="alert">{pageError}</p>}
          <div className="admin-privacy"><ShieldCheck size={16} /><span>签名会话有效期 2 小时；HttpOnly Cookie；不保存密码。</span></div>
        </section>
      </main>
    );
  }

  return (
    <div className="admin-shell">
      <header className="admin-header">
        <div><span className="admin-eyebrow">YAYA CONSOLE</span><h1>芽芽调试台</h1></div>
        <nav><a href="/"><ArrowLeft size={16} />儿童端</a><button type="button" onClick={logout}><LogOut size={16} />退出</button></nav>
      </header>
      <main className="admin-main">
        <div className="admin-notice"><ShieldCheck size={18} /><span>密钥只显示“是否配置”，不会回显。下方记录仅保存在当前页面，不是云端历史日志。</span></div>
        {pageError && <p className="admin-error" role="alert">{pageError}</p>}
        <section className="admin-panel">
          <div className="admin-panel-heading"><div><span className="admin-eyebrow">CONFIGURATION</span><h2>百炼配置状态</h2></div><button type="button" className="admin-secondary-button" onClick={refreshOverview} disabled={busy}><RefreshCw size={16} className={busy ? 'spin' : ''} />刷新</button></div>
          {overview ? (
            <div className="admin-config-layout">
              <div>
                <ConfigRow label="DASHSCOPE_API_KEY" ok={overview.hasApiKey && overview.apiKeyPrefixValid} value={overview.hasApiKey ? '已配置' : '缺失'} detail={overview.hasApiKey ? (overview.apiKeyPrefixValid ? '密钥已隐藏；sk- 前缀正常' : '未检测到 sk- 前缀') : '需要在服务端环境变量中配置'} />
                <ConfigRow label="DASHSCOPE_WORKSPACE_ID" ok={overview.hasWorkspaceId && overview.workspaceIdFormatValid} value={overview.hasWorkspaceId ? '已配置' : '缺失'} detail={overview.hasWorkspaceId ? (overview.workspaceIdFormatValid ? '业务空间 ID 已隐藏；格式正常' : '格式需要检查') : '需要在服务端环境变量中配置'} />
                <ConfigRow label="服务地域" ok={overview.regionValid} value={overview.region} detail={overview.regionValid ? '地域配置可用' : '仅支持 cn-beijing 或 ap-southeast-1'} />
              </div>
              <div className="admin-model-list">
                <div><span>识物模型</span><code>{overview.visionModel}</code></div>
                <div><span>点读模型</span><code>{overview.ttsModel}</code></div>
                <div><span>实时模型</span><code>{overview.realtimeModel}</code></div>
                <small>状态读取时间：{new Date(overview.serverTime).toLocaleString('zh-CN')}</small>
              </div>
            </div>
          ) : <p className="admin-muted">正在读取配置…</p>}
        </section>

        {overview?.v2Features?.adminObservability && (
          <section className="admin-panel" aria-labelledby="observability-title" data-testid="admin-observability">
            <div className="admin-panel-heading">
              <div><span className="admin-eyebrow">OBSERVABILITY</span><h2 id="observability-title">Provider 真实用量与观测（V2 管理员）</h2></div>
            </div>
            <div className="admin-realtime-info">
              <Activity size={18} />
              <span>Provider Usage 来自上游真实 token usage（四文本路由/vision/TTS/声音实验，缺失不估算；Realtime 客户端上报单列为未核验，不并入 Provider Usage/账单）；{durableObservability ? '本地 SQLite 持久化已启用：同机共享同一数据库的 Node 进程聚合、重启不清零；仍非跨主机/云端聚合，不是账单。' : '每进程或 isolate 内存、冷启动清零、不跨实例、不是账单。'}serverLatency 仅本机 knowledge_search 与 tutor_v2_turn handler 耗时，不是客户端或语音首响应。账本不保存 prompt、原话、图片、音频或 ID。</span>
            </div>
            <div className="admin-panel-heading"><div><h3>Provider Usage</h3></div></div>
            {providerUsageRoutes.length > 0 ? (
              <div className="admin-performance-table-wrap">
                <table className="admin-performance-table">
                  <caption>{durableObservability ? '本地 SQLite 持久化账本累计的真实 token 计数（同机共享 DB；样本窗口有界）；缺失 usage 的调用不记录。' : '当前进程/isolate 内存账本累计的真实 token 计数；缺失 usage 的调用不记录。'}</caption>
                  <thead><tr><th scope="col">路由</th><th scope="col">调用</th><th scope="col">输入 tokens</th><th scope="col">输出 tokens</th><th scope="col">总 tokens</th><th scope="col">缓存</th><th scope="col">推理</th></tr></thead>
                  <tbody>{providerUsageRoutes.map(([route, value]) => (
                    <tr key={route}>
                      <th scope="row">{route}</th>
                      <td>{value.calls}</td>
                      <td>{value.promptTokens}</td>
                      <td>{value.completionTokens}</td>
                      <td>{value.totalTokens}</td>
                      <td>{value.cachedPromptTokens}</td>
                      <td>{value.reasoningTokens}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            ) : <p className="admin-muted">还没有真实 token usage 样本；缺失 usage 不估算。</p>}
            {overview.v2Features?.realtimeUsage && (
              <>
                <div className="admin-panel-heading">
                  <div><h3>Realtime 本机捕获（浏览器本地）</h3></div>
                  <button type="button" className="admin-secondary-button" onClick={() => { clearRealtimeUsageRecords(); setRealtimeUsageRecords([]); }} disabled={!realtimeUsageRecords.length}>清空本机样本</button>
                </div>
                <p className="admin-muted">{realtimeClientUsage
                  ? '仅本浏览器在 Realtime `response.done.response.usage` 出现时原样记 token 计数；本地记录成功后的新样本会把仅 token 计数发送到当前 Node 本地服务端的未核验汇聚。仍不验证、不跨浏览器/设备、不是账单，也不代表完整会话用量。'
                  : '仅本浏览器在 Realtime `response.done.response.usage` 出现时原样记 token 计数；缺失不记、不估算、不上传、不验证、不跨浏览器/设备、不是账单，也不代表完整会话用量。'}</p>
                {realtimeUsageRecords.length > 0 ? (
                  <>
                    <div className="admin-performance-table-wrap">
                      <table className="admin-performance-table" data-testid="admin-realtime-usage">
                        <caption>最后一条样本时间：{new Date(realtimeUsageRecords[realtimeUsageRecords.length - 1].at).toLocaleString('zh-CN')}；本机仅保留最近 100 条。</caption>
                        <thead><tr><th scope="col">调用</th><th scope="col">输入 tokens</th><th scope="col">输出 tokens</th><th scope="col">总 tokens</th><th scope="col">缓存</th><th scope="col">音频输入</th><th scope="col">音频输出</th></tr></thead>
                        <tbody><tr>
                          <td>{realtimeUsageSummary.calls}</td>
                          <td>{realtimeUsageSummary.promptTokens}</td>
                          <td>{realtimeUsageSummary.completionTokens}</td>
                          <td>{realtimeUsageSummary.totalTokens}</td>
                          <td>{realtimeUsageSummary.cachedPromptTokens}</td>
                          <td>{realtimeUsageSummary.audioInputTokens}</td>
                          <td>{realtimeUsageSummary.audioOutputTokens}</td>
                        </tr></tbody>
                      </table>
                    </div>
                  </>
                ) : <p className="admin-muted">当前浏览器还没有捕获到 Realtime response.usage。</p>}
              </>
            )}
            {realtimeClientUsage && (
              <>
                <div className="admin-panel-heading"><div><h3>Realtime 客户端上报汇聚（未核验）</h3></div></div>
                <p className="admin-muted">由同源浏览器在本地记录成功后主动 POST 仅 token 计数到 Node 本地；客户端自报、未向供应商核验，可能重复、遗漏或伪造。缺失不估算，不并入 Provider Usage、不是账单或完整会话用量；不含 responseId/原话/音频/转写。仅当前 Node 进程内存窗口，冷启动清零，不随本机可观测 SQLite 持久化。</p>
                {realtimeClientUsage.total.calls > 0 ? (
                  <div className="admin-performance-table-wrap">
                    <table className="admin-performance-table" data-testid="admin-realtime-client-usage">
                      <caption>{realtimeClientUsage.window.lastAt ? `最后一条服务端接收时间：${new Date(realtimeClientUsage.window.lastAt).toLocaleString('zh-CN')}；` : ''}当前进程窗口保留 {realtimeClientUsage.window.sampleCount} 条（最多 {realtimeClientUsage.window.maxSamples} 条，丢弃 {realtimeClientUsage.window.droppedSamples} 条）。</caption>
                      <thead><tr><th scope="col">调用</th><th scope="col">输入 tokens</th><th scope="col">输出 tokens</th><th scope="col">总 tokens</th><th scope="col">缓存</th><th scope="col">推理</th><th scope="col">音频输入</th><th scope="col">音频输出</th></tr></thead>
                      <tbody><tr>
                        <td>{realtimeClientUsage.total.calls}</td>
                        <td>{realtimeClientUsage.total.promptTokens}</td>
                        <td>{realtimeClientUsage.total.completionTokens}</td>
                        <td>{realtimeClientUsage.total.totalTokens}</td>
                        <td>{realtimeClientUsage.total.cachedPromptTokens}</td>
                        <td>{realtimeClientUsage.total.reasoningTokens}</td>
                        <td>{realtimeClientUsage.total.audioInputTokens}</td>
                        <td>{realtimeClientUsage.total.audioOutputTokens}</td>
                      </tr></tbody>
                    </table>
                  </div>
                ) : <p className="admin-muted">已开启上报汇聚，但当前 Node 进程还没有收到客户端样本；缺失不估算。</p>}
              </>
            )}
            <div className="admin-panel-heading"><div><h3>服务端 handler 延迟</h3></div></div>
            {serverLatencyRoutes.length > 0 ? (
              <div className="admin-performance-table-wrap">
                <table className="admin-performance-table">
                  <caption>{durableObservability ? '本地 SQLite 持久化窗口的 handler wall-clock nearest-rank P50/P95；仅本地 Node 服务，重启不清零。' : '本机 handler wall-clock 当前窗口的 nearest-rank P50/P95；仅本地 Node 服务提供，冷启动清零。'}</caption>
                  <thead><tr><th scope="col">路由</th><th scope="col">样本</th><th scope="col">P50</th><th scope="col">P95</th><th scope="col">最大</th><th scope="col">5xx</th></tr></thead>
                  <tbody>{serverLatencyRoutes.map(([route, value]) => (
                    <tr key={route}>
                      <th scope="row">{route}</th>
                      <td>{value.samples}</td>
                      <td>{formatDuration(value.p50Ms)}</td>
                      <td>{formatDuration(value.p95Ms)}</td>
                      <td>{formatDuration(value.maxMs)}</td>
                      <td className={value.errorCount ? 'bad' : ''}>{value.errorCount}</td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
            ) : <p className="admin-muted">当前入口/进程暂无 serverLatency 样本（仅本地 Node 服务提供）。</p>}
            {ragStageRows.length > 0 && (
              <>
                <div className="admin-panel-heading"><div><h3>RAG 内部阶段（本地服务真实 timing_ms）</h3></div></div>
                <div className="admin-performance-table-wrap">
                  <table className="admin-performance-table" data-testid="admin-rag-stages">
                    <caption>仅复制本地 RAG 服务返回的非负阶段耗时，缺失阶段不补零/不估算；{durableObservability ? '本地 SQLite 持久化窗口' : '当前内存窗口'}，不代表 GPU 调度、显存或生产延迟。</caption>
                    <thead><tr><th scope="col">阶段</th><th scope="col">样本</th><th scope="col">P50</th><th scope="col">P95</th><th scope="col">最大</th><th scope="col">均值</th></tr></thead>
                    <tbody>{ragStageRows.map(([stage, value]) => (
                      <tr key={stage}>
                        <th scope="row">{ragStageLabels[stage] || stage}</th>
                        <td>{value.samples}</td>
                        <td>{formatDuration(value.p50Ms)}</td>
                        <td>{formatDuration(value.p95Ms)}</td>
                        <td>{formatDuration(value.maxMs)}</td>
                        <td>{formatDuration(value.meanMs)}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
              </>
            )}
          </section>
        )}

        <section className="admin-panel" aria-labelledby="performance-title">
          <div className="admin-panel-heading">
            <div><span className="admin-eyebrow">LOCAL PERFORMANCE</span><h2 id="performance-title">本机性能样本</h2></div>
            <div className="admin-performance-actions">
              <button type="button" className="admin-secondary-button" onClick={refreshPerformance}><RefreshCw size={15} />刷新样本</button>
              <button type="button" className="admin-secondary-button" onClick={clearPerformance} disabled={!performanceRecords.length}>清空样本</button>
            </div>
          </div>
          <div className="admin-realtime-info"><Activity size={18} /><span>仅保留本机最近 240 条固定指标、耗时、通用错误码及关联 ID；不保存密钥、原始音视频、图片或完整对话。数据不上传，也不代表云端多实例的全局 P95。</span></div>
          {performanceRecords.length === 0 ? <p className="admin-muted">还没有性能样本。请先在儿童端完成一次实时连接、识物或 TTS 点读，再回来刷新。</p> : (
            <div className="admin-performance-table-wrap">
              <table className="admin-performance-table">
                <caption>首响从 speech_stopped 或 response.create 起算；文本、模型音频事件和播放事件分别统计。PC 总耗时到远端 SDP 就绪，包含 ICE 与 SDP 子阶段。云端列为单次请求 Server-Timing 的本机汇总。</caption>
                <thead><tr><th scope="col">阶段</th><th scope="col">样本</th><th scope="col">P50</th><th scope="col">P95</th><th scope="col">失败</th><th scope="col">错误率</th></tr></thead>
                <tbody>{PERFORMANCE_METRICS.map((metric) => {
                  const summary = performanceSummary[metric];
                  return <tr key={metric}>
                    <th scope="row">{performanceNames[metric]}{summary.serverSamples > 0 && <small>云端 P50 {formatDuration(summary.serverP50Ms)} · P95 {formatDuration(summary.serverP95Ms)}</small>}</th>
                    <td>{summary.samples}</td>
                    <td>{formatDuration(summary.p50Ms)}</td>
                    <td>{formatDuration(summary.p95Ms)}</td>
                    <td className={summary.failures ? 'bad' : ''}>{summary.failures}</td>
                    <td>{summary.samples ? `${summary.errorRate.toFixed(1)}%` : '—'}</td>
                  </tr>;
                })}</tbody>
              </table>
            </div>
          )}
        </section>

        <PersonaStudio
          settings={personaSettings}
          busy={running !== null}
          trialing={running === 'dialogue'}
          trials={trials}
          onChange={setPersonaSettings}
          onPreview={(next) => {
            setVoice(next.voice);
            setText(next.persona.opening);
            void testSpeak(next.persona.opening, next.voice);
          }}
          onTrial={() => void testDialogue()}
        />

        <VoiceLab busy={running !== null} working={running === 'voice'} execute={(operation) => execute('voice', operation)} />

        <div className="admin-test-grid">
          <section className="admin-panel admin-test-panel">
            <div className="admin-test-title"><Volume2 size={22} /><div><h2>TTS 点读测试</h2><p>测试文字转语音与音色。</p></div></div>
            <label>测试文字<textarea value={text} onChange={(event) => setText(event.target.value)} maxLength={500} rows={3} /></label>
            <label>音色<select value={voice} onChange={(event) => setVoice(event.target.value as VoiceId)}>{VOICES.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.tone}</option>)}</select></label>
            <button type="button" className="admin-primary-button" onClick={() => void testSpeak()} disabled={running !== null || !text.trim()}>{running === 'speak' ? <LoaderCircle className="spin" size={17} /> : <Volume2 size={17} />}开始 TTS 测试</button>
            {audioUrl && <audio className="admin-audio" controls src={audioUrl}>当前浏览器不支持音频播放。</audio>}
          </section>

          <section className="admin-panel admin-test-panel">
            <div className="admin-test-title"><ImageIcon size={22} /><div><h2>识物接口测试</h2><p>上传图片，检查视觉模型返回。</p></div></div>
            <label className="admin-file-button">{imageBusy ? <LoaderCircle className="spin" size={17} /> : <ImageIcon size={17} />}{image ? '更换测试图片' : '选择测试图片'}<input type="file" accept="image/*" onChange={(event) => void selectImage(event.target.files?.[0])} disabled={imageBusy} /></label>
            {image && <img className="admin-image-preview" src={image} alt="待识别测试图" />}
            <button type="button" className="admin-primary-button" onClick={testIdentify} disabled={running !== null || !image || imageBusy}>{running === 'identify' ? <LoaderCircle className="spin" size={17} /> : <FlaskConical size={17} />}开始识物测试</button>
            {identification && <pre className="admin-json">{JSON.stringify(identification, null, 2)}</pre>}
          </section>

          <section className="admin-panel admin-test-panel">
            <div className="admin-test-title"><Wifi size={22} /><div><h2>实时连接测试</h2><p>验证 SDP 和会话初始化，不开启摄像头或麦克风。</p></div></div>
            <div className="admin-realtime-info"><Activity size={18} /><span>测试只协商音频和事件通道，并等待 session.updated；识物使用独立图片接口。通过不代表实体设备上的语音、权限和听感已验收。</span></div>
            <button type="button" className="admin-primary-button" onClick={testRealtime} disabled={running !== null}>{running === 'realtime' ? <LoaderCircle className="spin" size={17} /> : <Wifi size={17} />}开始实时连接测试</button>
          </section>
        </div>

        <section className="admin-panel">
          <div className="admin-panel-heading"><div><span className="admin-eyebrow">LOCAL DIAGNOSTICS</span><h2>本次测试结果</h2></div>{entries.length > 0 && <button type="button" className="admin-secondary-button" onClick={() => setEntries([])}>清空</button>}</div>
          {entries.length === 0 ? <p className="admin-muted">还没有测试记录。请选择上方一项开始调试。</p> : (
            <ol className="admin-result-list" aria-live="polite">
              {entries.map((entry) => <li key={entry.id} className={entry.ok ? 'ok' : 'bad'}><span className="admin-result-kind">{testNames[entry.kind]}</span><div><strong>{entry.message}</strong><small>{entry.time} · HTTP {entry.status || '网络错误'} · {entry.duration} ms</small></div><span>{entry.ok ? '通过' : '失败'}</span></li>)}
            </ol>
          )}
        </section>
      </main>
    </div>
  );
}
