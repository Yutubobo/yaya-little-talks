export const SAFETY_STORAGE_KEY = 'yaya-safety-v1';
export const SAFETY_VERSION = 1 as const;
export const MAX_SAFETY_EVENTS = 60;
export const SAFETY_POLICY_VERSION = 'local-safety-v1';

export type SafetySignalKind = 'possible_cry_like' | 'loud_sound' | 'profanity_text';
export type SafetySeverity = 'notice' | 'pause';
export type ProfanityCategory = 'sexual' | 'insult' | 'slur';

export interface SafetySignal {
  kind: SafetySignalKind;
  severity: SafetySeverity;
  source: 'local_audio' | 'transcript';
  durationMs?: number;
  peakDbfs?: number;
  categories?: ProfanityCategory[];
}

export interface SafetyEvent extends SafetySignal {
  id: string;
  at: string;
  acknowledged: boolean;
  policyVersion: string;
}

export interface SafetyLog {
  version: typeof SAFETY_VERSION;
  nextSeq: number;
  events: SafetyEvent[];
}

export interface ProfanityClassification {
  matched: boolean;
  categories: ProfanityCategory[];
}

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;
const MAX_SEQ = 100_000_000;
const CATEGORY_VALUES: ProfanityCategory[] = ['sexual', 'insult', 'slur'];

const DEFAULT_SEVERITY: Record<SafetySignalKind, SafetySeverity> = {
  possible_cry_like: 'pause',
  loud_sound: 'notice',
  profanity_text: 'pause',
};

const ENGLISH_PROFANITY: Record<string, ProfanityCategory> = {
  fuck: 'sexual', fucking: 'sexual', fucked: 'sexual', fucker: 'sexual', motherfucker: 'sexual',
  shit: 'insult', shitty: 'insult', bullshit: 'insult',
  bitch: 'insult', bitches: 'insult', asshole: 'insult', assholes: 'insult', bastard: 'insult',
  cunt: 'sexual', dick: 'sexual', dickhead: 'insult', pussy: 'sexual', slut: 'sexual', whore: 'sexual',
  nigger: 'slur', niggers: 'slur', faggot: 'slur', faggots: 'slur', retard: 'slur', retarded: 'slur',
};

const CHINESE_PROFANITY: Array<{ category: ProfanityCategory; pattern: RegExp }> = [
  { category: 'sexual', pattern: /(?:操|草|肏|日|干)(?:你|她|他)(?:妈|娘)/ },
  { category: 'sexual', pattern: /他妈的|你妈的|去你妈的|滚你妈的|妈的逼|婊子|贱人|鸡巴|屌你/ },
  { category: 'sexual', pattern: /(?<!妈)妈的(?!妈)/ },
  { category: 'insult', pattern: /傻逼|傻b|煞笔|沙比|脑残|王八蛋|狗日的|畜生|杂种|混蛋|去死吧/ },
  { category: 'slur', pattern: /草泥马/ },
];

// 仅做保守词表匹配：宁可不报轻微口语，也不要把单字（如“操”“草”）误判成脏话；结果只给家长提示。
export function classifyProfanity(transcript: string): ProfanityClassification {
  if (typeof transcript !== 'string' || !transcript.trim()) return { matched: false, categories: [] };
  const normalized = transcript.normalize('NFKC').toLowerCase().replace(/[\u200b-\u200d\ufeff]/g, '');
  const categories = new Set<ProfanityCategory>();
  for (const token of normalized.match(/[a-z]+/g) || []) {
    const category = ENGLISH_PROFANITY[token];
    if (category) categories.add(category);
  }
  const compact = normalized.replace(/[\s，。！？、；：,.!?;:'"“”‘’（）()…—\-_*~`]+/g, '');
  for (const rule of CHINESE_PROFANITY) {
    if (rule.pattern.test(compact)) categories.add(rule.category);
  }
  const result = CATEGORY_VALUES.filter((category) => categories.has(category));
  return { matched: result.length > 0, categories: result };
}

export function emptySafetyLog(): SafetyLog {
  return { version: SAFETY_VERSION, nextSeq: 1, events: [] };
}

function clampNumber(value: unknown, min: number, max: number): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(min, Math.min(max, Math.round(value * 10) / 10)) : undefined;
}

export function appendSafetyEvent(log: SafetyLog, signal: SafetySignal, now = new Date()): { log: SafetyLog; event: SafetyEvent } | null {
  if (Number.isNaN(now.getTime())) return null;
  if (!['possible_cry_like', 'loud_sound', 'profanity_text'].includes(signal.kind)) return null;
  const seq = Math.max(1, Math.min(MAX_SEQ, Math.floor(log.nextSeq) || 1));
  const categories = Array.isArray(signal.categories)
    ? CATEGORY_VALUES.filter((category) => signal.categories?.includes(category))
    : undefined;
  const event: SafetyEvent = {
    id: `safe-${now.getTime().toString(36)}-${seq.toString(36)}`,
    at: now.toISOString(),
    kind: signal.kind,
    severity: signal.severity === 'pause' || signal.severity === 'notice' ? signal.severity : DEFAULT_SEVERITY[signal.kind],
    source: signal.source === 'transcript' ? 'transcript' : 'local_audio',
    ...(clampNumber(signal.durationMs, 0, 600_000) !== undefined ? { durationMs: clampNumber(signal.durationMs, 0, 600_000) } : {}),
    ...(clampNumber(signal.peakDbfs, -100, 0) !== undefined ? { peakDbfs: clampNumber(signal.peakDbfs, -100, 0) } : {}),
    ...(categories?.length ? { categories } : {}),
    acknowledged: false,
    policyVersion: SAFETY_POLICY_VERSION,
  };
  return {
    log: {
      version: SAFETY_VERSION,
      nextSeq: seq >= MAX_SEQ ? MAX_SEQ : seq + 1,
      events: [...log.events, event].slice(-MAX_SAFETY_EVENTS),
    },
    event,
  };
}

export function acknowledgeSafetyEvent(log: SafetyLog, eventId: string): SafetyLog {
  let changed = false;
  const events = log.events.map((event) => {
    if (event.id !== eventId || event.acknowledged) return event;
    changed = true;
    return { ...event, acknowledged: true };
  });
  return changed ? { ...log, events } : log;
}

export function pendingSafetyEvents(log: SafetyLog): SafetyEvent[] {
  return log.events.filter((event) => !event.acknowledged);
}

function sanitizeEvent(value: unknown): SafetyEvent | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const raw = value as Record<string, unknown>;
  const id = typeof raw.id === 'string' ? raw.id.slice(0, 80) : '';
  const at = typeof raw.at === 'string' ? new Date(raw.at) : null;
  if (!id || !at || Number.isNaN(at.getTime())) return null;
  if (!['possible_cry_like', 'loud_sound', 'profanity_text'].includes(String(raw.kind))) return null;
  const kind = raw.kind as SafetySignalKind;
  const durationMs = clampNumber(raw.durationMs, 0, 600_000);
  const peakDbfs = clampNumber(raw.peakDbfs, -100, 0);
  const categories = Array.isArray(raw.categories)
    ? CATEGORY_VALUES.filter((category) => raw.categories instanceof Array && raw.categories.includes(category))
    : undefined;
  return {
    id,
    at: at.toISOString(),
    kind,
    severity: raw.severity === 'notice' || raw.severity === 'pause' ? raw.severity : DEFAULT_SEVERITY[kind],
    source: raw.source === 'transcript' ? 'transcript' : 'local_audio',
    ...(durationMs !== undefined ? { durationMs } : {}),
    ...(peakDbfs !== undefined ? { peakDbfs } : {}),
    ...(categories?.length ? { categories } : {}),
    acknowledged: raw.acknowledged === true,
    policyVersion: typeof raw.policyVersion === 'string' ? raw.policyVersion.slice(0, 60) : SAFETY_POLICY_VERSION,
  };
}

export function migrateSafetyLog(input: unknown): SafetyLog {
  let value = input;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value) as unknown;
    } catch {
      return emptySafetyLog();
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return emptySafetyLog();
  const raw = value as Record<string, unknown>;
  if (raw.version !== SAFETY_VERSION || !Array.isArray(raw.events)) return emptySafetyLog();
  const events = raw.events.map(sanitizeEvent).filter((event): event is SafetyEvent => Boolean(event)).slice(-MAX_SAFETY_EVENTS);
  const nextSeq = typeof raw.nextSeq === 'number' && Number.isFinite(raw.nextSeq)
    ? Math.max(1, Math.min(MAX_SEQ, Math.floor(raw.nextSeq)))
    : events.length + 1;
  return { version: SAFETY_VERSION, nextSeq, events };
}

function browserStorage(): StorageLike | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

export function loadSafetyLog(storage: StorageLike | null = browserStorage()): SafetyLog {
  if (!storage) return emptySafetyLog();
  try {
    return migrateSafetyLog(storage.getItem(SAFETY_STORAGE_KEY));
  } catch {
    return emptySafetyLog();
  }
}

export function saveSafetyLog(log: SafetyLog, storage: StorageLike | null = browserStorage()): boolean {
  if (!storage) return false;
  try {
    storage.setItem(SAFETY_STORAGE_KEY, JSON.stringify(migrateSafetyLog(log)));
    return true;
  } catch {
    return false;
  }
}
