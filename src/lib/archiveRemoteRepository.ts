import {
  ArchiveAccessError,
  assertArchiveAccess,
  validateArchiveScope,
  type ArchiveActor,
  type ArchiveCapability,
  type ArchiveScope,
} from './archiveContracts.ts';
import type { EvidenceDraft, EvidenceEvent, EvidenceLedger } from './evidence.ts';
import type { ClassroomStore } from './classroom.ts';
import type { CourseLibrary } from './coursePackage.ts';
import type { TeachingDecisionLog } from './teachingOrchestrator.ts';
import type { TextbookImportJobsStore } from './textbookImportJobs.ts';
import type {
  ArchiveRepositories,
  EvidenceAppendOptions,
} from './archiveRepository.ts';
import { isArchiveSyncEnabled } from './archiveSync.ts';

/**
 * RemoteRepository 的抽象服务端 API（D-2）。
 * 当前没有对应真实 HTTP 服务/账号；测试用内存 fake API；Remote 适配器默认被 feature flag 关闭。
 * 服务端必须按已验证 actor/scope 做 RLS/权限校验，前端预检不替代服务端。
 */
export interface ArchiveRemoteApi {
  loadEvidence(scope: ArchiveScope): Promise<EvidenceLedger>;
  saveEvidence(scope: ArchiveScope, ledger: EvidenceLedger): Promise<void>;
  appendEvidence(scope: ArchiveScope, draft: EvidenceDraft, options?: EvidenceAppendOptions): Promise<{ event: EvidenceEvent; duplicate: boolean }>;
  loadClassroom(scope: ArchiveScope): Promise<ClassroomStore>;
  saveClassroom(scope: ArchiveScope, store: ClassroomStore): Promise<void>;
  loadCourseLibrary(scope: ArchiveScope): Promise<CourseLibrary>;
  saveCourseLibrary(scope: ArchiveScope, library: CourseLibrary): Promise<void>;
  loadTeachingDecisions(scope: ArchiveScope): Promise<TeachingDecisionLog>;
  saveTeachingDecisions(scope: ArchiveScope, log: TeachingDecisionLog): Promise<void>;
  loadImportJobs(scope: ArchiveScope): Promise<TextbookImportJobsStore>;
  saveImportJobs(scope: ArchiveScope, store: TextbookImportJobsStore): Promise<void>;
}

export interface RemoteArchiveRepositoryOptions {
  actor: ArchiveActor;
  api: ArchiveRemoteApi;
  /** 默认读取本机 feature flag（默认关闭）；测试/受控环境可显式传 true。 */
  enabled?: boolean;
}

/**
 * 远程 Repository：与 LocalStorage 适配器相同的五类接口，但作用域校验不限制为单家庭
 * （由服务端 RLS 最终决定），且必须 feature flag 开启。当前未接入 App。
 */
export function createRemoteArchiveRepositories(options: RemoteArchiveRepositoryOptions): ArchiveRepositories {
  const enabled = options.enabled ?? isArchiveSyncEnabled();
  if (!enabled) {
    throw new ArchiveAccessError('ARCHIVE_SYNC_DISABLED', '远程档案同步默认关闭；未配置真实后端/认证前不得启用。');
  }
  const guard = (scope: ArchiveScope, capability: ArchiveCapability): ArchiveScope => {
    if (!validateArchiveScope(scope).ok) throw new ArchiveAccessError('ARCHIVE_INVALID_SCOPE', '远程档案作用域无效。');
    assertArchiveAccess(options.actor, scope, capability);
    return scope;
  };
  const api = options.api;

  return {
    evidence: {
      async load(scope) { return api.loadEvidence(guard(scope, 'read')); },
      async save(scope, ledger) { await api.saveEvidence(guard(scope, 'write'), ledger); },
      async append(scope, draft, appendOptions) { return api.appendEvidence(guard(scope, 'write_learning'), draft, appendOptions); },
    },
    classroom: {
      async load(scope) { return api.loadClassroom(guard(scope, 'read')); },
      async save(scope, store) { await api.saveClassroom(guard(scope, 'write'), store); },
    },
    course: {
      async load(scope) { return api.loadCourseLibrary(guard(scope, 'read')); },
      async save(scope, library) { await api.saveCourseLibrary(guard(scope, 'write'), library); },
    },
    decisions: {
      async load(scope) { return api.loadTeachingDecisions(guard(scope, 'read')); },
      async save(scope, log) { await api.saveTeachingDecisions(guard(scope, 'write'), log); },
    },
    importJobs: {
      async load(scope) { return api.loadImportJobs(guard(scope, 'read')); },
      async save(scope, store) { await api.saveImportJobs(guard(scope, 'write'), store); },
    },
  };
}
