import {
  ArchiveAccessError,
  LOCAL_ARCHIVE_SCOPE,
  assertArchiveAccess,
  isArchiveId,
  validateArchiveScope,
  type ArchiveActor,
  type ArchiveCapability,
  type ArchiveScope,
} from './archiveContracts.ts';
import {
  appendEvidence,
  loadEvidenceLedger,
  saveEvidenceLedger,
  type EvidenceDraft,
  type EvidenceEvent,
  type EvidenceLedger,
} from './evidence.ts';
import {
  loadClassroomStore,
  saveClassroomStore,
  type ClassroomStore,
} from './classroom.ts';
import {
  COURSE_LIBRARY_STORAGE_KEY,
  loadCourseLibrary,
  saveCourseLibrary,
  type CourseLibrary,
} from './coursePackage.ts';
import {
  loadTeachingDecisionLog,
  saveTeachingDecisionLog,
  type TeachingDecisionLog,
} from './teachingOrchestrator.ts';
import {
  TEXTBOOK_IMPORT_JOBS_STORAGE_KEY,
  emptyTextbookImportJobsStore,
  validateTextbookImportJobsStore,
  type TextbookImportJobsStore,
} from './textbookImportJobs.ts';

export type ArchiveStorage = Pick<Storage, 'getItem' | 'setItem'>;

export interface EvidenceAppendOptions {
  now?: Date;
  /** 幂等键：同一 eventId 重复追加返回已有事件，不再计数。 */
  eventId?: string;
}

export interface EvidenceRepository {
  load(scope: ArchiveScope): Promise<EvidenceLedger>;
  save(scope: ArchiveScope, ledger: EvidenceLedger): Promise<void>;
  append(scope: ArchiveScope, draft: EvidenceDraft, options?: EvidenceAppendOptions): Promise<{ event: EvidenceEvent; duplicate: boolean }>;
}

const EVIDENCE_KINDS = new Set(['exposure', 'vocalization', 'selection', 'speech_target']);
const EVIDENCE_CONTEXTS = new Set(['live', 'guided_words', 'guided_reading', 'free_reading', 'object_reading']);
const SPEECH_MATCHES = new Set(['target_phrase_heard', 'partial_target', 'other_speech']);

/** 本地 append 前先校验 draft；避免 evidence.ts sanitize 丢弃非法事件后仍返回成功。 */
function isValidEvidenceDraft(value: unknown): value is EvidenceDraft {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const draft = value as Record<string, unknown>;
  if (!EVIDENCE_KINDS.has(String(draft.kind)) || !EVIDENCE_CONTEXTS.has(String(draft.context))) return false;
  if (draft.activityKey !== undefined && draft.activityKey !== null && typeof draft.activityKey !== 'string') return false;
  if (draft.targetId !== undefined && draft.targetId !== null && typeof draft.targetId !== 'string') return false;
  if (draft.kind === 'selection') {
    if (draft.outcome !== 'hit' && draft.outcome !== 'miss') return false;
    if (typeof draft.independent !== 'boolean' || typeof draft.supported !== 'boolean' || typeof draft.revealed !== 'boolean') return false;
  }
  if (draft.kind === 'speech_target' && !SPEECH_MATCHES.has(String(draft.match))) return false;
  return true;
}

export interface ClassroomRepository {
  load(scope: ArchiveScope): Promise<ClassroomStore>;
  save(scope: ArchiveScope, store: ClassroomStore): Promise<void>;
}

export interface CourseRepository {
  load(scope: ArchiveScope): Promise<CourseLibrary>;
  save(scope: ArchiveScope, library: CourseLibrary): Promise<void>;
}

export interface DecisionRepository {
  load(scope: ArchiveScope): Promise<TeachingDecisionLog>;
  save(scope: ArchiveScope, log: TeachingDecisionLog): Promise<void>;
}

export interface ImportJobRepository {
  load(scope: ArchiveScope): Promise<TextbookImportJobsStore>;
  save(scope: ArchiveScope, store: TextbookImportJobsStore): Promise<void>;
}

export interface ArchiveRepositories {
  evidence: EvidenceRepository;
  classroom: ClassroomRepository;
  course: CourseRepository;
  decisions: DecisionRepository;
  importJobs: ImportJobRepository;
}

/** 本机单家庭档案的默认管理员（不是账号认证；云端需由真实会话替换）。 */
export const LOCAL_FAMILY_ADMIN: ArchiveActor = {
  userId: 'local-parent',
  memberships: [{ familyId: LOCAL_ARCHIVE_SCOPE.familyId, role: 'family_admin' }],
};

function browserStorage(): ArchiveStorage | null {
  try {
    return typeof window === 'undefined' ? null : window.localStorage;
  } catch {
    return null;
  }
}

function sameLocalScope(scope: ArchiveScope, local: ArchiveScope, familyOnly: boolean): boolean {
  if (scope.familyId !== local.familyId) return false;
  if (scope.studentId && scope.studentId !== local.studentId) return false;
  if (!familyOnly) return scope.studentId === local.studentId;
  return true;
}

/**
 * D-1 的 LocalStorage Repository 适配器：
 * - 复用现有 migrate/load/save 函数，键与数据格式不变，不复制业务存储；
 * - 只支持**单一本机作用域**（默认 local-family/local-student），不会假装多家庭隔离；
 * - 每次调用都先按已验证 actor 预检 read/write 权限，再校验作用域；服务端 RemoteRepository 仍须 RLS。
 */
export function createLocalArchiveRepositories(options: {
  actor: ArchiveActor;
  storage?: ArchiveStorage | null;
  localScope?: ArchiveScope;
}): ArchiveRepositories {
  const storage = options.storage === undefined ? browserStorage() : options.storage;
  const localScope: ArchiveScope = {
    familyId: options.localScope?.familyId ?? LOCAL_ARCHIVE_SCOPE.familyId,
    studentId: options.localScope?.studentId ?? LOCAL_ARCHIVE_SCOPE.studentId,
  };
  if (!validateArchiveScope(localScope).ok || !localScope.studentId) {
    throw new ArchiveAccessError('ARCHIVE_INVALID_SCOPE', '本机档案作用域无效。');
  }

  const guard = (scope: ArchiveScope, capability: ArchiveCapability, familyOnly = false): ArchiveStorage => {
    assertArchiveAccess(options.actor, scope, capability);
    if (!sameLocalScope(scope, localScope, familyOnly)) {
      throw new ArchiveAccessError('ARCHIVE_LOCAL_SCOPE_ONLY', '本机存储只支持当前单家庭作用域；跨家庭/跨学生数据必须使用服务端 Repository。');
    }
    if (!storage) throw new ArchiveAccessError('ARCHIVE_STORAGE_WRITE_FAILED', '当前环境没有可用的本机存储。');
    return storage;
  };

  const evidence: EvidenceRepository = {
    async load(scope) {
      return loadEvidenceLedger(guard(scope, 'read'));
    },
    async save(scope, ledger) {
      // 整账本覆盖保存仅限管理员/家长；child 只能通过 append 追加自己的学习事件。
      if (!saveEvidenceLedger(ledger, guard(scope, 'write'))) {
        throw new ArchiveAccessError('ARCHIVE_STORAGE_WRITE_FAILED', '证据账本保存失败（本机存储不可用或已满）。');
      }
    },
    async append(scope, draft, appendOptions = {}) {
      const store = guard(scope, 'write_learning');
      if (!isValidEvidenceDraft(draft)) {
        throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', '证据 draft 无效（kind/context/selection/speech_target 字段不合规）。');
      }
      const ledger = loadEvidenceLedger(store);
      const eventId = appendOptions.eventId;
      if (eventId !== undefined) {
        // evidence.ts 的持久化 id 上限为 80；本地幂等键必须与之一致，否则重试无法命中已有事件。
        if (!isArchiveId(eventId) || eventId.length > 80) {
          throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', 'eventId 无效（最多 80 字符，且须符合档案 ID 格式）。');
        }
        const existing = ledger.events.find((event) => event.id === eventId);
        if (existing) return { event: existing, duplicate: true };
      }
      const result = appendEvidence(ledger, draft, appendOptions.now ?? new Date());
      if (!result) throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', '证据无法追加：输入无效或已达事件上限。');
      let event = result.event;
      let nextLedger = result.ledger;
      if (eventId) {
        event = { ...event, id: eventId };
        nextLedger = { ...nextLedger, events: nextLedger.events.map((item) => (item.id === result.event.id ? event : item)) };
      }
      if (!saveEvidenceLedger(nextLedger, store)) {
        throw new ArchiveAccessError('ARCHIVE_STORAGE_WRITE_FAILED', '证据追加保存失败（本机存储不可用或已满）。');
      }
      return { event, duplicate: false };
    },
  };

  const classroom: ClassroomRepository = {
    async load(scope) {
      return loadClassroomStore(guard(scope, 'read'));
    },
    async save(scope, storeValue) {
      if (!saveClassroomStore(storeValue, guard(scope, 'write'))) {
        throw new ArchiveAccessError('ARCHIVE_STORAGE_WRITE_FAILED', '课堂进度保存失败。');
      }
    },
  };

  const course: CourseRepository = {
    async load(scope) {
      return loadCourseLibrary(guard(scope, 'read', true));
    },
    async save(scope, library) {
      if (!saveCourseLibrary(library, guard(scope, 'write', true))) {
        throw new ArchiveAccessError('ARCHIVE_STORAGE_WRITE_FAILED', '课程库保存失败。');
      }
    },
  };

  const decisions: DecisionRepository = {
    async load(scope) {
      return loadTeachingDecisionLog(guard(scope, 'read'));
    },
    async save(scope, log) {
      if (!saveTeachingDecisionLog(log, guard(scope, 'write'))) {
        throw new ArchiveAccessError('ARCHIVE_STORAGE_WRITE_FAILED', '教学决策日志保存失败。');
      }
    },
  };

  const importJobs: ImportJobRepository = {
    async load(scope) {
      const store = guard(scope, 'read', true);
      try {
        const raw = store.getItem(TEXTBOOK_IMPORT_JOBS_STORAGE_KEY);
        if (!raw) return emptyTextbookImportJobsStore();
        return validateTextbookImportJobsStore(JSON.parse(raw)) || emptyTextbookImportJobsStore();
      } catch {
        return emptyTextbookImportJobsStore();
      }
    },
    async save(scope, storeValue) {
      const store = guard(scope, 'write', true);
      const validated = validateTextbookImportJobsStore(storeValue);
      if (!validated) throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', 'PDF 导入来源记录无效，拒绝保存。');
      try {
        store.setItem(TEXTBOOK_IMPORT_JOBS_STORAGE_KEY, JSON.stringify(validated));
      } catch {
        throw new ArchiveAccessError('ARCHIVE_STORAGE_WRITE_FAILED', 'PDF 导入来源记录保存失败。');
      }
    },
  };

  return { evidence, classroom, course, decisions, importJobs };
}

export { COURSE_LIBRARY_STORAGE_KEY };
