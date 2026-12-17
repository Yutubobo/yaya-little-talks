import { useState } from 'react';
import { Check, CircleAlert, FlaskConical, Play, Plus, RotateCcw, Save, Trash2, Volume2 } from 'lucide-react';
import { AGE_DESCRIPTION, AGE_LABEL, AGE_MONTHS } from '../lib/ageProfile';
import { DEFAULT_SETTINGS, SPEEDS, VOICES } from '../lib/data';
import { activatePersonaVersion, loadPersonaVersions, runPersonaRegression, savePersonaRegression, savePersonaVersion } from '../lib/persona';
import { calculateAgeMonths, stageForAge } from '../lib/curriculum';
import type { PersonaTrialResult, PersonaVersion, SpeechSpeed, TutorSettings, VoiceId } from '../lib/types';

interface PersonaStudioProps {
  settings: TutorSettings;
  busy: boolean;
  trialing: boolean;
  trials: PersonaTrialResult[];
  onChange: (settings: TutorSettings) => void;
  onPreview: (settings: TutorSettings) => void;
  onTrial: () => void;
}

const statusNames = { draft: '草稿', tested: '已回归', active: '本机使用中' } as const;

export function PersonaStudio({ settings, busy, trialing, trials, onChange, onPreview, onTrial }: PersonaStudioProps) {
  const [versions, setVersions] = useState<PersonaVersion[]>(loadPersonaVersions);
  const [selectedId, setSelectedId] = useState('');
  const [notice, setNotice] = useState('先保存草稿，再运行本地规则回归；真实模型试打需单独验证。');
  const selected = versions.find((item) => item.id === selectedId) || null;
  const dirty = !selected || JSON.stringify(selected.settings) !== JSON.stringify(settings);
  const checks = selected?.regression?.checks || [];
  const canActivate = Boolean(selected && !dirty && selected.regression?.checks.length && selected.regression.checks.every((check) => check.passed));
  const ageMonths = calculateAgeMonths(settings.birthDate || null);
  const stage = stageForAge(ageMonths);
  const currentAge = settings.birthDate ? `${ageMonths} 个月 · ${stage.focus}` : `${AGE_LABEL} · ${AGE_DESCRIPTION}`;

  const updatePersona = (patch: Partial<TutorSettings['persona']>) => {
    onChange({ ...settings, persona: { ...settings.persona, ...patch } });
  };

  const restore = (version: PersonaVersion) => {
    setSelectedId(version.id);
    onChange(version.settings);
    setNotice(`已载入角色 v${version.version}，保存为新草稿不会覆盖历史版本。`);
  };

  const saveDraft = () => {
    try {
      const result = savePersonaVersion(settings);
      setVersions(result.versions);
      setSelectedId(result.record.id);
      onChange(result.record.settings);
      setNotice(`角色 v${result.record.version} 草稿已保存在这台设备。`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '草稿保存失败。');
    }
  };

  const regress = () => {
    if (!selected || dirty) {
      setNotice('请先保存当前修改，再对这个草稿运行回归。');
      return;
    }
    try {
      const result = savePersonaRegression(selected.id, runPersonaRegression(settings));
      setVersions(result.versions);
      const passed = result.record.regression?.checks.every((check) => check.passed);
      setNotice(passed ? '本地配置规则全部通过；这不代表真实模型、语音或苹果设备已经验收。' : '有规则未通过，请根据下方说明修改后重新保存和回归。');
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '本地回归失败。');
    }
  };

  const activate = () => {
    if (!selected || !canActivate) return;
    try {
      const result = activatePersonaVersion(selected.id);
      setVersions(result.versions);
      onChange(result.settings);
      setNotice(`角色 v${selected.version} 已应用到本机儿童端，新实时会话生效；没有发布网站。`);
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '方案应用失败。');
    }
  };

  const reset = () => {
    setSelectedId('');
    onChange({ ...DEFAULT_SETTINGS, persona: { ...DEFAULT_SETTINGS.persona, tags: DEFAULT_SETTINGS.persona.tags.map((tag) => ({ ...tag })) } });
    setNotice('已载入默认中英双语方案，保存草稿后才会进入版本历史。');
  };

  return (
    <section className="admin-panel admin-persona" aria-labelledby="persona-title">
      <div className="admin-panel-heading">
        <div><span className="admin-eyebrow">VERSIONED TUTOR</span><h2 id="persona-title">中英双语启蒙角色方案</h2></div>
        <span className="admin-persona-version">角色 v{settings.persona.version} · 知识 v{settings.persona.knowledgeVersion}</span>
      </div>
      <div className="admin-realtime-info"><FlaskConical size={18} /><span>流式回复、语义断句、插话取消和异步识物由提示词与实时事件代码共同执行。这里只编辑本机方案，不改变线上版本。</span></div>
      <div className="admin-realtime-info"><CircleAlert size={18} /><span>当前实时会话只朗读，人设引导语暂不参与对话：儿童端实时通道只做语音识别和朗读；开场白只作为本地欢迎语显示，引导语只用于这里的实时探针和本地回归。</span></div>

      <div className="admin-persona-grid">
        <label>方案名称<input value={settings.persona.name} maxLength={60} onChange={(event) => updatePersona({ name: event.target.value })} /></label>
        <label>实时音色<select value={settings.voice} onChange={(event) => onChange({ ...settings, voice: event.target.value as VoiceId })}>{VOICES.map((voice) => <option key={voice.id} value={voice.id}>{voice.name} · {voice.tone}</option>)}</select><small>此处只列当前 Omni Realtime 官方支持的系统音色；点读兼容性另行核对，设计或复刻音色不能跨模型使用。</small></label>
        <label>英文语速<select value={settings.speed} onChange={(event) => onChange({ ...settings, speed: event.target.value as SpeechSpeed })}>{SPEEDS.map((speed) => <option key={speed.id} value={speed.id}>{speed.name} · {speed.description}</option>)}</select><small>实时会话由教学指令控制节奏，不使用未经官方支持的数值语速参数。</small></label>
        <label>孩子月龄<input value={currentAge} readOnly /><small>{settings.birthDate ? '由儿童端出生日期计算，并按当前课程阶段调整。' : `未填写出生日期时按${AGE_MONTHS}个月；旧年龄段字段不再改变教学内容。`}</small></label>
        <label>知识版本<input type="number" min={1} max={9999} value={settings.persona.knowledgeVersion} onChange={(event) => updatePersona({ knowledgeVersion: Number(event.target.value) })} /></label>
      </div>
      <label>第一次开场白<textarea rows={3} maxLength={240} value={settings.persona.opening} onChange={(event) => updatePersona({ opening: event.target.value })} /></label>
      <label>教学风格引导<textarea rows={7} maxLength={5000} value={settings.persona.guidance} onChange={(event) => updatePersona({ guidance: event.target.value })} /><small>中文、英文、混合输入均可；当前月龄和课程短句规则始终优先，避免固定台词循环。</small></label>

      <fieldset className="admin-tag-editor">
        <legend>能力标签与版本</legend>
        {settings.persona.tags.map((tag, index) => (
          <div className="admin-tag-row" key={tag.id}>
            <input aria-label={`标签 ${index + 1} 名称`} value={tag.label} maxLength={24} onChange={(event) => updatePersona({ tags: settings.persona.tags.map((item) => item.id === tag.id ? { ...item, label: event.target.value } : item) })} />
            <input aria-label={`标签 ${index + 1} 版本`} type="number" min={1} max={9999} value={tag.version} onChange={(event) => updatePersona({ tags: settings.persona.tags.map((item) => item.id === tag.id ? { ...item, version: Number(event.target.value) } : item) })} />
            <button type="button" className="admin-icon-button" aria-label={`删除标签 ${index + 1}`} disabled={settings.persona.tags.length <= 1} onClick={() => updatePersona({ tags: settings.persona.tags.filter((item) => item.id !== tag.id) })}><Trash2 size={16} /></button>
          </div>
        ))}
        <button type="button" className="admin-secondary-button" disabled={settings.persona.tags.length >= 10} onClick={() => updatePersona({ tags: [...settings.persona.tags, { id: `tag-${Date.now()}`, label: '新能力', version: 1 }] })}><Plus size={15} />添加标签</button>
      </fieldset>

      <div className="admin-persona-actions">
        <button type="button" className="admin-primary-button" onClick={saveDraft}><Save size={16} />保存新草稿</button>
        <button type="button" className="admin-secondary-button" onClick={regress} disabled={!selected || dirty}><FlaskConical size={16} />运行本地回归</button>
        <button type="button" className="admin-secondary-button" onClick={() => onPreview(settings)} disabled={busy || !settings.persona.opening.trim()}><Volume2 size={16} />试听开场白</button>
        <button type="button" className="admin-secondary-button" onClick={onTrial} disabled={busy || trialing}><Play size={16} />{trialing ? '正在试打…' : '真实模型中英试打'}</button>
        <button type="button" className="admin-primary-button" onClick={activate} disabled={!canActivate}><Check size={16} />应用到本机儿童端</button>
        <button type="button" className="admin-secondary-button" onClick={reset}><RotateCcw size={16} />恢复默认草稿</button>
      </div>
      <p className="admin-persona-notice" role="status">{notice}</p>

      <div className="admin-persona-review">
        <div>
          <h3>本地规则回归</h3>
          {checks.length ? <ul className="admin-check-list">{checks.map((check) => <li key={check.id} className={check.passed ? 'ok' : 'bad'}>{check.passed ? <Check size={15} /> : <CircleAlert size={15} />}<div><strong>{check.label}</strong><small>{check.detail}</small></div></li>)}</ul> : <p className="admin-muted">当前草稿尚未保存回归结果。</p>}
        </div>
        <div>
          <h3>本机版本历史</h3>
          {versions.length ? <ul className="admin-version-list">{versions.map((version) => <li key={version.id}><button type="button" className={selectedId === version.id ? 'selected' : ''} onClick={() => restore(version)}><span>v{version.version} · {version.settings.persona.name}</span><small>{statusNames[version.status]} · {new Date(version.savedAt).toLocaleString('zh-CN')}</small></button></li>)}</ul> : <p className="admin-muted">最多保留 12 个本机版本；载入历史后另存，不覆盖旧记录。</p>}
        </div>
      </div>

      {trials.length > 0 && <div className="admin-trial-results"><h3>真实模型试打记录</h3>{trials.map((trial) => <article key={trial.id} className={trial.passed ? 'ok' : 'bad'}><strong>{trial.label} · {trial.passed ? '通过基础文本检查' : '需要复核'}</strong><p>孩子：{trial.input}</p><p>芽芽：{trial.output || '未收到文本回复'}</p><small>{trial.detail}</small></article>)}</div>}
    </section>
  );
}
