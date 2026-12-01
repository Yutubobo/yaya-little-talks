import { useState } from 'react';
import { AudioLines, CircleAlert, FileAudio, LoaderCircle, RefreshCw, Sparkles, Volume2, WandSparkles } from 'lucide-react';
import { apiUrl } from '../lib/api';

type TestOutcome = { ok: boolean; status: number; message: string };
type VoiceModel = {
  id: string;
  label: string;
  quality: string;
  supportsCustomization: boolean;
  voices: Array<{ id: string; name: string }>;
};

type VoiceAnalysis = { voicePrompt: string; instruction: string };

const MODELS: VoiceModel[] = [
  {
    id: 'qwen-audio-3.1-tts-plus', label: 'Qwen-Audio 3.1 TTS Plus', quality: '当前高音质优先 · 支持音色设计/复刻', supportsCustomization: true,
    voices: [
      { id: 'longanlingxin_v3.1', name: '龙安灵心 · 女声' },
      { id: 'longanhuan_v3.1', name: '龙安欢 · 女声' },
      { id: 'longanfengyue_v3.1', name: '龙安风悦 · 女声' },
      { id: 'xunanchuan_v3.1', name: '许南川 · 男声' },
    ],
  },
  {
    id: 'qwen-audio-3.1-tts-flash', label: 'Qwen-Audio 3.1 TTS Flash', quality: '当前低延迟优先 · 支持音色设计/复刻', supportsCustomization: true,
    voices: [
      { id: 'longanlingxin_v3.1', name: '龙安灵心 · 女声' },
      { id: 'longanhuan_v3.1', name: '龙安欢 · 女声' },
      { id: 'longanfengyue_v3.1', name: '龙安风悦 · 女声' },
      { id: 'xunanchuan_v3.1', name: '许南川 · 男声' },
    ],
  },
  {
    id: 'qwen3-tts-flash', label: 'Qwen3 TTS Flash', quality: '现有点读链路 · 仅系统音色，不支持设计/复刻', supportsCustomization: false,
    voices: [
      { id: 'Momo', name: 'Momo 茉兔 · 甜美女声' },
      { id: 'Serena', name: 'Serena 苏瑶 · 温柔女声' },
      { id: 'Jennifer', name: 'Jennifer · 美语女声' },
      { id: 'Aiden', name: 'Aiden · 美语男声' },
    ],
  },
];

const DEFAULT_TEXT = '你好呀，我是芽芽。这是苹果，apple。I eat an apple. 我吃一个苹果。轮到你了，跟着芽芽慢慢读，apple！';
const DEFAULT_INSTRUCTION = '用亲切温柔的幼儿双语教学语气朗读。中文自然清晰，英文放慢，句子短，词与词之间停顿清楚，最后留时间让孩子跟读。';

async function dataOf(response: Response) {
  return await response.json().catch(() => ({})) as Record<string, unknown>;
}

function errorOf(data: Record<string, unknown>, fallback: string) {
  return typeof data.error === 'string' ? data.error : fallback;
}

function readAudio(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result !== 'string') return reject(new Error('音频读取失败。'));
      const mime = /\.wav$/i.test(file.name) ? 'audio/wav' : /\.m4a$/i.test(file.name) ? 'audio/mp4' : /\.mp3$/i.test(file.name) ? 'audio/mpeg' : file.type;
      resolve(reader.result.replace(/^data:[^;]*;/, `data:${mime};`));
    };
    reader.onerror = () => reject(new Error('音频读取失败。'));
    reader.readAsDataURL(file);
  });
}

export function VoiceLab({ busy, working, execute }: { busy: boolean; working: boolean; execute: (operation: () => Promise<TestOutcome>) => Promise<void> }) {
  const [modelId, setModelId] = useState(MODELS[0].id);
  const [mode, setMode] = useState<'design' | 'clone'>('design');
  const [prompt, setPrompt] = useState('甜美、温柔、清晰的成年女声，亲切但不幼稚，中文舒缓自然，英文发音清楚并放慢，适合 3–6 岁幼儿双语启蒙。');
  const [text, setText] = useState(DEFAULT_TEXT);
  const [instruction, setInstruction] = useState(DEFAULT_INSTRUCTION);
  const [analysis, setAnalysis] = useState<VoiceAnalysis | null>(null);
  const [sample, setSample] = useState<File | null>(null);
  const [rightsConfirmed, setRightsConfirmed] = useState(false);
  const [voiceId, setVoiceId] = useState('');
  const [voiceStatus, setVoiceStatus] = useState('');
  const [targetModel, setTargetModel] = useState('');
  const [source, setSource] = useState<'system' | 'custom'>('system');
  const [systemVoice, setSystemVoice] = useState(MODELS[0].voices[0].id);
  const [audioUrl, setAudioUrl] = useState('');
  const [formError, setFormError] = useState('');
  const model = MODELS.find((item) => item.id === modelId) || MODELS[0];

  function changeModel(nextId: string) {
    const next = MODELS.find((item) => item.id === nextId) || MODELS[0];
    setModelId(next.id);
    setSystemVoice(next.voices[0].id);
    setSource('system');
    setAudioUrl('');
    setTargetModel('');
  }

  async function selectSample(file: File | undefined) {
    if (!file) return;
    if (file.size > 10 * 1024 * 1024) throw new Error('音频样本不能超过 10 MB。');
    if (!/\.(wav|mp3|m4a)$/i.test(file.name) && !/^audio\/(wav|x-wav|mpeg|mp3|mp4|m4a|x-m4a)$/i.test(file.type)) {
      throw new Error('请选择 WAV、MP3 或 M4A 音频。');
    }
    setSample(file);
    setFormError('');
  }

  async function createVoice() {
    await execute(async () => {
      if (!model.supportsCustomization) return { ok: false, status: 400, message: 'Qwen3 TTS 不支持设计或复刻，请切换到 Qwen-Audio 3.1。' };
      if (mode === 'clone' && (!sample || !rightsConfirmed)) return { ok: false, status: 400, message: '请选择授权音频样本并确认使用权。' };
      const audio = mode === 'clone' && sample ? await readAudio(sample) : undefined;
      const response = await fetch(apiUrl('/admin/voice/create'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode, model: model.id, prompt, previewText: text, audio, rightsConfirmed }),
      });
      const data = await dataOf(response);
      if (!response.ok) return { ok: false, status: response.status, message: errorOf(data, '音色生成失败。') };
      const nextVoiceId = typeof data.voiceId === 'string' ? data.voiceId : '';
      const nextAnalysis = data.analysis as VoiceAnalysis | undefined;
      setVoiceId(nextVoiceId);
      setVoiceStatus(typeof data.status === 'string' ? data.status : 'DEPLOYING');
      setTargetModel(typeof data.targetModel === 'string' ? data.targetModel : model.id);
      if (nextAnalysis) {
        setAnalysis(nextAnalysis);
        setInstruction(nextAnalysis.instruction);
      }
      if (typeof data.previewAudioUrl === 'string') setAudioUrl(data.previewAudioUrl);
      else setAudioUrl('');
      setSource('custom');
      return { ok: true, status: response.status, message: `${typeof data.message === 'string' ? data.message : '音色已提交。'} 音色 ID：${nextVoiceId}` };
    });
  }

  async function queryStatus() {
    await execute(async () => {
      const response = await fetch(apiUrl('/admin/voice/status'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ voiceId }),
      });
      const data = await dataOf(response);
      if (!response.ok) return { ok: false, status: response.status, message: errorOf(data, '音色状态查询失败。') };
      const status = typeof data.status === 'string' ? data.status : 'UNKNOWN';
      setVoiceStatus(status);
      setTargetModel(typeof data.targetModel === 'string' ? data.targetModel : '');
      return { ok: true, status: response.status, message: `音色状态：${status}${data.targetModel ? ` · 绑定 ${String(data.targetModel)}` : ''}` };
    });
  }

  async function previewVoice() {
    await execute(async () => {
      const custom = source === 'custom';
      const voice = custom ? voiceId : systemVoice;
      const response = await fetch(apiUrl('/admin/voice/preview'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model: model.id, voice, custom, text, instruction }),
      });
      const data = await dataOf(response);
      if (!response.ok) return { ok: false, status: response.status, message: errorOf(data, '试听合成失败。') };
      if (typeof data.audioUrl !== 'string') return { ok: false, status: 502, message: '接口未返回音频地址。' };
      setAudioUrl(data.audioUrl);
      return { ok: true, status: response.status, message: `${model.label} 已合成教学对话，请播放并检查中文亲和力、英文速度与停顿。` };
    });
  }

  return (
    <section className="admin-panel admin-voice-lab" aria-labelledby="voice-lab-title">
      <div className="admin-panel-heading">
        <div><span className="admin-eyebrow">VOICE STUDIO</span><h2 id="voice-lab-title">顶级音色设计与教学试听</h2></div>
        <span className="admin-voice-badge"><Sparkles size={14} />模型白名单</span>
      </div>
      <div className="admin-notice"><AudioLines size={18} /><span>Plus 用于当前高音质优先调试，Flash 用于低延迟对比。模型权限、生成质量和苹果设备听感仍需真实验收；文字描述生成的是“音色设计”，不是真人复刻。</span></div>
      {formError && <p className="admin-error" role="alert">{formError}</p>}

      <div className="admin-voice-layout">
        <div className="admin-voice-form">
          <label>调试模型<select value={modelId} onChange={(event) => changeModel(event.target.value)} disabled={busy}>{MODELS.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}</select></label>
          <p className="admin-field-help">{model.quality}</p>
          <div className="admin-segmented" aria-label="音色生成方式">
            <button type="button" className={mode === 'design' ? 'selected' : ''} onClick={() => setMode('design')} aria-pressed={mode === 'design'} disabled={!model.supportsCustomization || busy}><WandSparkles size={15} />文字音色设计</button>
            <button type="button" className={mode === 'clone' ? 'selected' : ''} onClick={() => setMode('clone')} aria-pressed={mode === 'clone'} disabled={!model.supportsCustomization || busy}><FileAudio size={15} />授权音频复刻</button>
          </div>
          <label>你的音色要求<textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} maxLength={1000} rows={4} placeholder="例如：甜美温柔的成年女声，中文亲切，英文清楚放慢……" disabled={!model.supportsCustomization || busy} /></label>
          <p className="admin-field-help">提交后先由识物模型分析为规范 voice_prompt 和教学 instruction，再调用音色接口。</p>
          {mode === 'clone' && model.supportsCustomization && (
            <div className="admin-clone-box">
              <label className="admin-file-button"><FileAudio size={17} />{sample ? sample.name : '选择 10–20 秒清晰授权录音'}<input type="file" accept=".wav,.mp3,.m4a,audio/wav,audio/mpeg,audio/mp4,audio/x-m4a" onChange={(event) => { void selectSample(event.target.files?.[0]).catch((error) => { setSample(null); setFormError(error instanceof Error ? error.message : '音频读取失败。'); }); }} disabled={busy} /></label>
              <small>支持 WAV、MP3、M4A，最长 60 秒、不超过 10 MB；至少 5 秒连续清晰朗读，不要背景音乐或其他人声。</small>
              <label className="admin-consent"><input type="checkbox" checked={rightsConfirmed} onChange={(event) => setRightsConfirmed(event.target.checked)} disabled={busy} /><span>我确认有权使用这段录音进行音色复刻，不冒充他人。</span></label>
            </div>
          )}
          <button type="button" className="admin-primary-button" onClick={createVoice} disabled={busy || !model.supportsCustomization || prompt.trim().length < 4 || (mode === 'clone' && (!sample || !rightsConfirmed))}><WandSparkles size={17} />{working ? '正在分析与生成…' : mode === 'design' ? '分析要求并生成设计音色' : '分析要求并提交复刻'}</button>
          {analysis && <div className="admin-analysis"><strong>自动分析结果</strong><span>voice_prompt</span><p>{analysis.voicePrompt}</p><span>教学 instruction（可继续修改）</span><textarea value={instruction} onChange={(event) => setInstruction(event.target.value)} maxLength={400} rows={3} /></div>}
        </div>

        <div className="admin-voice-form">
          <label>幼儿教学试听内容<textarea value={text} onChange={(event) => setText(event.target.value)} maxLength={200} rows={5} disabled={busy} /></label>
          <p className="admin-field-help">生成设计音色时使用 15–200 字，系统与自定义音色试听沿用同一段内容。</p>
          <label>教学朗读指令<textarea value={instruction} onChange={(event) => setInstruction(event.target.value)} maxLength={400} rows={3} disabled={busy || model.id === 'qwen3-tts-flash'} /></label>
          <div className="admin-segmented" aria-label="试听音色来源">
            <button type="button" className={source === 'system' ? 'selected' : ''} onClick={() => setSource('system')} aria-pressed={source === 'system'} disabled={busy}>系统音色</button>
            <button type="button" className={source === 'custom' ? 'selected' : ''} onClick={() => setSource('custom')} aria-pressed={source === 'custom'} disabled={busy || !model.supportsCustomization}>自定义音色</button>
          </div>
          {source === 'system' ? (
            <label>当前模型系统音色<select value={systemVoice} onChange={(event) => setSystemVoice(event.target.value)} disabled={busy}>{model.voices.map((voice) => <option key={voice.id} value={voice.id}>{voice.name}</option>)}</select></label>
          ) : (
            <label>自定义音色 ID<input value={voiceId} onChange={(event) => setVoiceId(event.target.value.trim())} placeholder="生成后自动填入" disabled={busy} /></label>
          )}
          {voiceId && <div className="admin-voice-state"><div><span>状态</span><strong className={voiceStatus === 'OK' ? 'ok' : ''}>{voiceStatus || '待查询'}</strong></div>{targetModel && <small>绑定模型：{targetModel}</small>}<button type="button" className="admin-secondary-button" onClick={queryStatus} disabled={busy || !voiceId}><RefreshCw size={14} />查询状态</button></div>}
          {source === 'custom' && <p className="admin-field-help">试听前会查询音色，只有状态 OK 且 target_model 与当前模型一致才允许合成。</p>}
          <button type="button" className="admin-primary-button" onClick={previewVoice} disabled={busy || !text.trim() || (source === 'custom' && !voiceId)}><Volume2 size={17} />合成当前教学对话</button>
          {audioUrl && <audio className="admin-audio" controls src={audioUrl}>当前浏览器不支持音频播放。</audio>}
          {voiceStatus && voiceStatus !== 'OK' && <div className="admin-realtime-info"><CircleAlert size={17} /><span>DEPLOYING 表示处理中或审核中；UNDEPLOYED 表示审核未通过。请查询状态，不要把已提交当作可试听。</span></div>}
        </div>
      </div>
      <p className="admin-muted">测试图片、音频样本和试听记录不写入云端历史；生成的自定义音色 ID 会占用你的百炼账号音色配额，并与目标模型绑定。</p>
      {working && <span className="admin-voice-working"><LoaderCircle className="spin" size={14} />正在等待百炼响应，请勿重复提交。</span>}
    </section>
  );
}
