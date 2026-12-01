import { useCallback, useEffect, useState } from 'react';
import { Activity, ArrowLeft, CheckCircle2, CircleAlert, FlaskConical, Image as ImageIcon, LoaderCircle, LockKeyhole, LogOut, RefreshCw, ShieldCheck, Volume2, Wifi } from 'lucide-react';
import { apiUrl } from './lib/api';
import { VoiceLab } from './components/VoiceLab';
import { VOICES } from './lib/data';
import type { VoiceId } from './lib/types';
import './admin.css';

type Session = {
  passwordConfigured: boolean;
  passwordIssue: string | null;
  authenticated: boolean;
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
};

type TestKind = 'identify' | 'speak' | 'realtime' | 'voice';
type TestOutcome = { ok: boolean; status: number; message: string };
type TestEntry = TestOutcome & { id: number; kind: TestKind; duration: number; time: string };

const testNames: Record<TestKind, string> = { identify: '识物', speak: 'TTS', realtime: '实时连接', voice: '音色调试' };

async function responseData(response: Response): Promise<Record<string, unknown>> {
  return await response.json().catch(() => ({})) as Record<string, unknown>;
}

function responseError(data: Record<string, unknown>, fallback: string): string {
  return typeof data.error === 'string' ? data.error : fallback;
}

function waitForIceGathering(peer: RTCPeerConnection): Promise<void> {
  if (peer.iceGatheringState === 'complete') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => finish(new Error('ICE 收集超时，请检查网络。')), 15_000);
    const check = () => {
      if (peer.iceGatheringState === 'complete') finish();
    };
    const finish = (error?: Error) => {
      window.clearTimeout(timer);
      peer.removeEventListener('icegatheringstatechange', check);
      if (error) reject(error);
      else resolve();
    };
    peer.addEventListener('icegatheringstatechange', check);
  });
}

function normalizeAnswerSdp(sdp: string): string {
  return `${sdp.trim().replace(/\r?\n/g, '\r\n')}\r\n`;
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
  const [audioUrl, setAudioUrl] = useState('');
  const [image, setImage] = useState('');
  const [imageBusy, setImageBusy] = useState(false);
  const [identification, setIdentification] = useState<Record<string, unknown> | null>(null);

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
      setEntries((current) => [{ ok: false, status: 0, message: error instanceof Error ? error.message : '测试请求失败。', id: Date.now(), kind, duration: Math.round(performance.now() - started), time: new Date().toLocaleTimeString('zh-CN') }, ...current].slice(0, 10));
    } finally {
      setRunning(null);
    }
  }

  async function testSpeak() {
    await execute('speak', async () => {
      const response = await fetch(apiUrl('/speak'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, voice }),
      });
      const data = await responseData(response);
      if (!response.ok) return { ok: false, status: response.status, message: responseError(data, '语音合成失败。') };
      if (typeof data.audioUrl !== 'string') return { ok: false, status: 502, message: '接口未返回音频地址。' };
      setAudioUrl(data.audioUrl);
      return { ok: true, status: response.status, message: `${voice} 合成成功，已获得 HTTPS 音频。` };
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
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ image, point: null }),
      });
      const data = await responseData(response);
      if (!response.ok) return { ok: false, status: response.status, message: responseError(data, '识物请求失败。') };
      setIdentification(data);
      return { ok: true, status: response.status, message: `识别成功：${String(data.chinese || '')} / ${String(data.english || '')}` };
    });
  }

  async function testRealtime() {
    await execute('realtime', async () => {
      const peer = new RTCPeerConnection({ iceServers: [] });
      const channels = new Set<RTCDataChannel>();
      let eventChannel: RTCDataChannel | null = null;
      let sessionCreated = false;
      let updateSent = false;
      let readyTimer = 0;
      let finishReady: (result: { ok: boolean; message: string }) => void = () => undefined;
      const ready = new Promise<{ ok: boolean; message: string }>((resolve) => {
        finishReady = resolve;
      });
      const tryInitialize = () => {
        if (updateSent || !sessionCreated || peer.connectionState !== 'connected' || eventChannel?.readyState !== 'open') return;
        updateSent = true;
        eventChannel.send(JSON.stringify({
          event_id: `admin_${Date.now()}`,
          type: 'session.update',
          session: {
            modalities: ['text', 'audio'],
            audio: {
              input: { format: { type: 'pcm', sample_rate: 16000 } },
              output: { voice: 'Momo', format: { type: 'pcm', sample_rate: 24000 } },
            },
            turn_detection: {
              type: 'semantic_vad',
              threshold: 0.1,
              prefix_padding_ms: 500,
              silence_duration_ms: 1100,
            },
          },
        }));
      };
      const bindChannel = (channel: RTCDataChannel) => {
        channels.add(channel);
        channel.onopen = tryInitialize;
        channel.onmessage = (event) => {
          let message: Record<string, unknown>;
          try {
            message = JSON.parse(event.data) as Record<string, unknown>;
          } catch {
            return;
          }
          if (message.type === 'session.created') {
            eventChannel = channel;
            sessionCreated = true;
            tryInitialize();
          } else if (message.type === 'session.updated' && updateSent) {
            finishReady({ ok: true, message: 'SDP 握手和 session.updated 均成功；未开启摄像头或麦克风。' });
          } else if (message.type === 'error' || message.type === 'session.error') {
            const error = message.error as { message?: string } | undefined;
            finishReady({ ok: false, message: `SDP 成功，但会话初始化失败：${error?.message || '未知模型错误'}` });
          }
        };
      };
      peer.ondatachannel = (event) => bindChannel(event.channel);
      peer.onconnectionstatechange = () => {
        if (peer.connectionState === 'connected') tryInitialize();
        if (peer.connectionState === 'failed' || peer.connectionState === 'disconnected') {
          finishReady({ ok: false, message: 'SDP 成功，但 WebRTC 媒体连接未建立。' });
        }
      };
      try {
        peer.addTransceiver('audio', { direction: 'sendrecv' });
        bindChannel(peer.createDataChannel('oai-events'));
        await peer.setLocalDescription(await peer.createOffer());
        await waitForIceGathering(peer);
        const sdp = peer.localDescription?.sdp;
        if (!sdp) return { ok: false, status: 0, message: '浏览器没有生成 SDP。' };
        const response = await fetch(apiUrl('/realtime/offer'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/sdp' },
          body: sdp,
        });
        if (!response.ok) {
          const data = await responseData(response);
          return { ok: false, status: response.status, message: responseError(data, '实时连接失败。') };
        }
        const answer = normalizeAnswerSdp(await response.text());
        await peer.setRemoteDescription({ type: 'answer', sdp: answer });
        const result = await Promise.race([
          ready,
          new Promise<{ ok: boolean; message: string }>((resolve) => {
            readyTimer = window.setTimeout(() => resolve({ ok: false, message: 'SDP 成功，但等待 session.updated 超时。' }), 20_000);
          }),
        ]);
        return { ok: result.ok, status: response.status, message: result.message };
      } finally {
        if (readyTimer) window.clearTimeout(readyTimer);
        channels.forEach((channel) => channel.close());
        peer.close();
      }
    });
  }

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

        <VoiceLab busy={running !== null} working={running === 'voice'} execute={(operation) => execute('voice', operation)} />

        <div className="admin-test-grid">
          <section className="admin-panel admin-test-panel">
            <div className="admin-test-title"><Volume2 size={22} /><div><h2>TTS 点读测试</h2><p>测试文字转语音与音色。</p></div></div>
            <label>测试文字<textarea value={text} onChange={(event) => setText(event.target.value)} maxLength={500} rows={3} /></label>
            <label>音色<select value={voice} onChange={(event) => setVoice(event.target.value as VoiceId)}>{VOICES.map((item) => <option key={item.id} value={item.id}>{item.name} · {item.tone}</option>)}</select></label>
            <button type="button" className="admin-primary-button" onClick={testSpeak} disabled={running !== null || !text.trim()}>{running === 'speak' ? <LoaderCircle className="spin" size={17} /> : <Volume2 size={17} />}开始 TTS 测试</button>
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
