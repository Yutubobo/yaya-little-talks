import { AGE_PROMPT_RULES } from './ageProfile.ts';
import { calculateAgeMonths, stageForAge } from './curriculum.ts';
import { AGE_BANDS, DEFAULT_PERSONA, DEFAULT_PLAY_MODES, DEFAULT_SETTINGS, LESSON_SENTENCE_COUNT_OPTIONS, SESSION_MINUTE_OPTIONS, SPEEDS, VOICES } from './data.ts';
import { DEFAULT_TALKER_MODEL, isTalkerModel } from './modelInfo.ts';
import { buildTutorInstructions } from './tutor.ts';
import type { PersonaRegressionCheck, PersonaVersion, TutorPersona, TutorSettings, VersionedTag } from './types.ts';

export const SETTINGS_STORAGE_KEY = 'yaya-settings-v1';
export const PERSONA_VERSIONS_STORAGE_KEY = 'yaya-persona-versions-v1';
const MAX_VERSIONS = 12;

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function browserStorage(): Storage | null {
  return typeof window === 'undefined' ? null : window.localStorage;
}

function cleanText(value: unknown, max: number) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function cleanVersion(value: unknown, fallback = 1) {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(1, Math.min(9999, Math.floor(value))) : fallback;
}

function sanitizeTags(value: unknown): VersionedTag[] {
  if (!Array.isArray(value)) return DEFAULT_PERSONA.tags.map((tag) => ({ ...tag }));
  return value.slice(0, 10).map((item, index) => {
    const tag = item && typeof item === 'object' ? item as Partial<VersionedTag> : {};
    const label = cleanText(tag.label, 24);
    if (!label) return null;
    return {
      id: cleanText(tag.id, 40).replace(/[^A-Za-z0-9_-]/g, '') || `tag-${index + 1}`,
      label,
      version: cleanVersion(tag.version),
    };
  }).filter((tag): tag is VersionedTag => Boolean(tag));
}

function sanitizePersona(value: unknown, version?: number): TutorPersona {
  const raw = value && typeof value === 'object' ? value as Partial<TutorPersona> : {};
  return {
    schemaVersion: 1,
    id: cleanText(raw.id, 60).replace(/[^A-Za-z0-9_-]/g, '') || DEFAULT_PERSONA.id,
    version: version || cleanVersion(raw.version),
    name: cleanText(raw.name, 60) || DEFAULT_PERSONA.name,
    opening: cleanText(raw.opening, 240) || DEFAULT_PERSONA.opening,
    guidance: cleanText(raw.guidance, 5000) || DEFAULT_PERSONA.guidance,
    knowledgeVersion: cleanVersion(raw.knowledgeVersion),
    tags: sanitizeTags(raw.tags),
  };
}

function sanitizeSettings(value: unknown, version?: number): TutorSettings {
  const raw = value && typeof value === 'object' ? value as Partial<TutorSettings> : {};
  return {
    voice: VOICES.some((voice) => voice.id === raw.voice) ? raw.voice as TutorSettings['voice'] : DEFAULT_SETTINGS.voice,
    speed: SPEEDS.some((speed) => speed.id === raw.speed) ? raw.speed as TutorSettings['speed'] : DEFAULT_SETTINGS.speed,
    sessionMinutes: SESSION_MINUTE_OPTIONS.includes(raw.sessionMinutes as TutorSettings['sessionMinutes']) ? raw.sessionMinutes as TutorSettings['sessionMinutes'] : DEFAULT_SETTINGS.sessionMinutes,
    ageBand: AGE_BANDS.some((age) => age.id === raw.ageBand) ? raw.ageBand as TutorSettings['ageBand'] : DEFAULT_SETTINGS.ageBand,
    birthDate: cleanText(raw.birthDate, 10),
    weeklyThemes: Array.isArray(raw.weeklyThemes) ? raw.weeklyThemes.map((theme) => cleanText(theme, 40)).filter(Boolean).slice(0, 3) : [],
    participationSignal: raw.participationSignal === true,
    listenOnly: raw.listenOnly === true,
    defaultMode: DEFAULT_PLAY_MODES.some((item) => item.id === raw.defaultMode) ? raw.defaultMode as TutorSettings['defaultMode'] : DEFAULT_SETTINGS.defaultMode,
    lessonSentenceCount: LESSON_SENTENCE_COUNT_OPTIONS.includes(raw.lessonSentenceCount as TutorSettings['lessonSentenceCount']) ? raw.lessonSentenceCount as TutorSettings['lessonSentenceCount'] : DEFAULT_SETTINGS.lessonSentenceCount,
    talkerModel: isTalkerModel(raw.talkerModel) ? raw.talkerModel : DEFAULT_TALKER_MODEL,
    persona: sanitizePersona(raw.persona, version),
  };
}

export function loadTutorSettings(storage: StorageLike | null = browserStorage()): TutorSettings {
  if (!storage) return sanitizeSettings(DEFAULT_SETTINGS);
  try {
    return sanitizeSettings(JSON.parse(storage.getItem(SETTINGS_STORAGE_KEY) || '{}'));
  } catch {
    return sanitizeSettings(DEFAULT_SETTINGS);
  }
}

export function saveTutorSettings(settings: TutorSettings, storage: StorageLike | null = browserStorage()) {
  if (!storage) return false;
  try {
    storage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(sanitizeSettings(settings)));
    return true;
  } catch {
    return false;
  }
}

export function loadPersonaVersions(storage: StorageLike | null = browserStorage()): PersonaVersion[] {
  if (!storage) return [];
  try {
    const parsed = JSON.parse(storage.getItem(PERSONA_VERSIONS_STORAGE_KEY) || '[]') as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.slice(0, MAX_VERSIONS).flatMap((item) => {
      if (!item || typeof item !== 'object') return [];
      const raw = item as Partial<PersonaVersion>;
      const version = cleanVersion(raw.version);
      const id = cleanText(raw.id, 100);
      if (!id || !raw.settings) return [];
      const regression = raw.regression && Array.isArray(raw.regression.checks) ? {
        checkedAt: cleanText(raw.regression.checkedAt, 40),
        checks: raw.regression.checks.slice(0, 20).map((check) => ({
          id: cleanText(check.id, 60),
          label: cleanText(check.label, 100),
          passed: check.passed === true,
          detail: cleanText(check.detail, 240),
        })),
      } : null;
      return [{
        id,
        version,
        savedAt: cleanText(raw.savedAt, 40),
        status: raw.status === 'active' || raw.status === 'tested' ? raw.status : 'draft',
        settings: sanitizeSettings(raw.settings, version),
        regression,
      }];
    });
  } catch {
    return [];
  }
}

function writeVersions(versions: PersonaVersion[], storage: StorageLike | null) {
  if (!storage) throw new Error('当前浏览器无法保存本机方案。');
  storage.setItem(PERSONA_VERSIONS_STORAGE_KEY, JSON.stringify(versions.slice(0, MAX_VERSIONS)));
}

export function savePersonaVersion(settings: TutorSettings, storage: StorageLike | null = browserStorage()) {
  const current = loadPersonaVersions(storage);
  const nextVersion = Math.max(settings.persona.version, ...current.map((item) => item.version)) + 1;
  const savedAt = new Date().toISOString();
  const record: PersonaVersion = {
    id: `persona-${Date.now().toString(36)}-${nextVersion}`,
    version: nextVersion,
    savedAt,
    status: 'draft',
    settings: sanitizeSettings(settings, nextVersion),
    regression: null,
  };
  const versions = [record, ...current].slice(0, MAX_VERSIONS);
  writeVersions(versions, storage);
  return { record, versions };
}

export function savePersonaRegression(versionId: string, checks: PersonaRegressionCheck[], storage: StorageLike | null = browserStorage()) {
  const current = loadPersonaVersions(storage);
  const selected = current.find((item) => item.id === versionId);
  if (!selected) throw new Error('没有找到要评测的方案版本，请重新保存草稿。');
  const record: PersonaVersion = {
    ...selected,
    status: checks.length > 0 && checks.every((check) => check.passed) ? 'tested' : 'draft',
    regression: { checkedAt: new Date().toISOString(), checks },
  };
  const versions = current.map((item) => item.id === versionId ? record : item);
  writeVersions(versions, storage);
  return { record, versions };
}

export function activatePersonaVersion(versionId: string, storage: StorageLike | null = browserStorage()) {
  const current = loadPersonaVersions(storage);
  const selected = current.find((item) => item.id === versionId);
  if (!selected) throw new Error('没有找到要应用的方案版本。');
  if (!selected.regression?.checks.length || !selected.regression.checks.every((check) => check.passed)) {
    throw new Error('请先保存草稿并通过全部本地回归检查。');
  }
  const versions = current.map((item) => ({
    ...item,
    status: item.id === versionId ? 'active' as const : item.status === 'active' ? 'tested' as const : item.status,
  }));
  writeVersions(versions, storage);
  if (!saveTutorSettings(selected.settings, storage)) throw new Error('方案已保存，但本机儿童端设置写入失败。');
  return { settings: selected.settings, versions };
}

export function runPersonaRegression(settings: TutorSettings): PersonaRegressionCheck[] {
  const instructions = buildTutorInstructions(settings);
  const ageMonths = calculateAgeMonths(settings.birthDate || null);
  const stage = stageForAge(ageMonths);
  const ageRule = settings.birthDate ? `孩子当前为${ageMonths}个月` : AGE_PROMPT_RULES;
  const check = (id: string, label: string, passed: boolean, detail: string): PersonaRegressionCheck => ({ id, label, passed, detail });
  return [
    check('chinese', '中文交互', /中文/.test(instructions) && /普通话/.test(instructions), '中文提问应被直接理解，并用幼儿能懂的普通话回应。'),
    check('english', '英文交互', /英文/.test(instructions) && /English/.test(instructions), '英文输入、慢速示范和跟读规则均已写入方案。'),
    check('child-led', '混合语言与温和引导', /混合语言/.test(instructions) && /不提出需要孩子作答的问题/.test(instructions), '允许中英混合表达，不提出需要孩子作答的问题，不把提问当成固定动作。'),
    check('age-adaptation', '当前月龄与实际表现适配', instructions.includes(ageRule) && (!settings.birthDate || instructions.includes(stage.focus)) && /实际表现/.test(instructions) && /降低或提高一步难度/.test(instructions), `教学内容按${ageMonths}个月与当前课程阶段执行，并随当前表现小步调整。`),
    check('gentle-silence', '可选回答与温和沉默处理', /不要每次都要求孩子回答或跟读/.test(instructions) && /不批评、不催促/.test(instructions), '允许只听不答；沉默时不批评、不催促，也不要求反复练习。'),
    check('knowledge-gate', '寒暄与知识调用边界', /普通寒暄/.test(instructions) && /不要调用任何工具/.test(instructions), '普通寒暄直接回答，复杂物品拓展才查询本机知识。'),
    check('async-identify', '异步识物协议', /pending/.test(instructions) && /系统识物完成事件/.test(instructions), '慢识物先返回 pending，实际结果只从完成事件读取。'),
    check('versions', '开场白、知识、音色与标签版本', settings.persona.opening.length >= 8 && settings.persona.knowledgeVersion > 0 && settings.persona.tags.every((tag) => tag.version > 0) && VOICES.some((voice) => voice.id === settings.voice), `角色 v${settings.persona.version} · 知识 v${settings.persona.knowledgeVersion} · ${settings.voice} · ${settings.persona.tags.length} 个标签。`),
  ];
}
