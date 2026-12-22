import {
  ArchiveAccessError,
  actorCan,
  actorRolesInFamily,
  assertArchiveAccess,
  isArchiveId,
  type ArchiveActor,
} from './archiveContracts.ts';
import {
  appendAuditEntry,
  buildAuditEntry,
  type ArchiveAuditEntry,
  type ArchiveAuditSink,
} from './archiveAudit.ts';

/**
 * D-3 删除任务编排（纯逻辑 + 可注入适配器；无真实 DB/对象存储/向量/Worker）：
 * queued → running → completed/failed；manifest 记录 database_rows / object_storage /
 * vector_index / cache / backup_retention 五层；只有全部完成且 verifyCleanup 通过才 completed。
 * 备份不是立即物理删除，而是按 retentionDays 调度（backup_retention 步骤为 scheduled）。
 */

export type ArchiveDeletionTargetType = 'student' | 'family' | 'document' | 'asset' | 'consent';

export interface ArchiveDeletionTarget {
  familyId: string;
  targetType: ArchiveDeletionTargetType;
  targetId: string;
  /**
   * asset/document 等家庭级对象可选：所属学生。parent 删除时据此过 student_ids 白名单。
   * 安全前提：必须由服务端从 DB 归属解析，绝不能直接信任客户端请求体自报的 studentId（D-4 API 接入前落实）。
   */
  studentId?: string;
}

export type ArchiveDeletionStepKind = 'database_rows' | 'object_storage' | 'vector_index' | 'cache' | 'backup_retention';
export type ArchiveDeletionStepStatus = 'pending' | 'done' | 'scheduled' | 'failed';
export type ArchiveDeletionJobStatus = 'queued' | 'running' | 'failed' | 'completed';

export interface ArchiveDeletionStep {
  kind: ArchiveDeletionStepKind;
  status: ArchiveDeletionStepStatus;
  attempts: number;
  deletedCount?: number;
  detail?: string;
  error?: string;
  completedAt?: string;
  collected?: {
    objectKeys: string[];
    vectorKeys: string[];
    cacheTags: string[];
  };
}

export interface ArchiveDeletionManifest {
  version: 1;
  target: ArchiveDeletionTarget;
  requestedBy: string;
  createdAt: string;
  retentionDays: number;
  steps: ArchiveDeletionStep[];
  backupPurgeAfter?: string;
  residual?: string[];
  verified: boolean;
}

export interface ArchiveDeletionJob {
  deletionJobId: string;
  familyId: string;
  requestedBy: string;
  targetType: ArchiveDeletionTargetType;
  targetId: string;
  status: ArchiveDeletionJobStatus;
  manifest: ArchiveDeletionManifest;
  createdAt: string;
  completedAt?: string;
  failureReason?: string;
}

export interface ArchiveDeletionAdapters {
  deleteDatabaseRows(target: ArchiveDeletionTarget): Promise<{
    deletedRows: number;
    objectKeys: string[];
    vectorKeys: string[];
    cacheTags: string[];
  }>;
  deleteObjects(keys: string[]): Promise<number>;
  deleteVectors(keys: string[]): Promise<number>;
  invalidateCache(tags: string[]): Promise<number>;
  scheduleBackupPurge(target: ArchiveDeletionTarget, retentionDays: number): Promise<{ purgeAfter: string }>;
  verifyCleanup(target: ArchiveDeletionTarget): Promise<{ clean: boolean; residual: string[] }>;
}

const STEP_ORDER: ArchiveDeletionStepKind[] = ['database_rows', 'object_storage', 'vector_index', 'cache', 'backup_retention'];

function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, '0');
}

function validateTarget(target: ArchiveDeletionTarget): void {
  if (!target || !isArchiveId(target.familyId) || !isArchiveId(target.targetId)
    || !['student', 'family', 'document', 'asset', 'consent'].includes(target.targetType)) {
    throw new ArchiveAccessError('ARCHIVE_INVALID_SCOPE', '删除目标无效（familyId/targetType/targetId）。');
  }
  if (target.studentId !== undefined && !isArchiveId(target.studentId)) {
    throw new ArchiveAccessError('ARCHIVE_INVALID_SCOPE', '删除目标的 studentId 无效。');
  }
  if (target.targetType === 'student' && target.studentId !== undefined && target.studentId !== target.targetId) {
    throw new ArchiveAccessError('ARCHIVE_INVALID_SCOPE', 'student target 的 studentId 必须与 targetId 一致。');
  }
}

export function authorizeDeletion(actor: ArchiveActor | null | undefined, target: ArchiveDeletionTarget): void {
  validateTarget(target);
  assertArchiveAccess(actor, { familyId: target.familyId }, 'delete');
  const roles = actorRolesInFamily(actor, target.familyId);
  if (target.targetType === 'family' && !roles.includes('family_admin') && !roles.includes('service')) {
    throw new ArchiveAccessError('ARCHIVE_FORBIDDEN', '删除整个家庭仅限家庭管理员或受控服务角色。');
  }
  if (target.targetType === 'student' && !actorCan(actor, { familyId: target.familyId, studentId: target.targetId }, 'delete')) {
    throw new ArchiveAccessError('ARCHIVE_FORBIDDEN', '当前身份不能删除该学生（可能不在 student_ids 白名单）。');
  }
  if (target.targetType === 'consent' && !roles.includes('family_admin') && !roles.includes('service')) {
    throw new ArchiveAccessError('ARCHIVE_FORBIDDEN', '同意行删除只允许家庭管理员/服务角色；请走同意撤销入口（revokeConsentAndPurge）。');
  }
  if (target.targetType === 'document' || target.targetType === 'asset') {
    if (target.studentId) {
      if (!actorCan(actor, { familyId: target.familyId, studentId: target.studentId }, 'delete')) {
        throw new ArchiveAccessError('ARCHIVE_FORBIDDEN', '当前身份不能删除该学生关联的文档/资产（可能不在 student_ids 白名单）。');
      }
    } else if (!roles.includes('family_admin') && !roles.includes('service')) {
      throw new ArchiveAccessError('ARCHIVE_FORBIDDEN', '未标明所属学生的文档/资产删除仅限家庭管理员或受控服务角色。');
    }
  }
}

function initialSteps(): ArchiveDeletionStep[] {
  return STEP_ORDER.map((kind) => ({ kind, status: 'pending', attempts: 0 }));
}

export async function createDeletionJob(options: {
  actor: ArchiveActor;
  target: ArchiveDeletionTarget;
  now?: Date;
  retentionDays?: number;
  audit?: ArchiveAuditSink;
}): Promise<ArchiveDeletionJob> {
  const { actor, target } = options;
  authorizeDeletion(actor, target);
  const now = options.now ?? new Date();
  if (Number.isNaN(now.getTime())) throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', '删除任务时间无效。');
  const retentionDays = Number.isInteger(options.retentionDays) && (options.retentionDays as number) >= 0 && (options.retentionDays as number) <= 3_650
    ? options.retentionDays as number
    : 30;
  const deletionJobId = `del-${fnv1a(`${target.familyId}|${target.targetType}|${target.targetId}|${now.getTime()}`)}`;
  const job: ArchiveDeletionJob = {
    deletionJobId,
    familyId: target.familyId,
    requestedBy: actor.userId,
    targetType: target.targetType,
    targetId: target.targetId,
    status: 'queued',
    manifest: {
      version: 1,
      target: { ...target },
      requestedBy: actor.userId,
      createdAt: now.toISOString(),
      retentionDays,
      steps: initialSteps(),
      verified: false,
    },
    createdAt: now.toISOString(),
  };
  if (options.audit) {
    await appendAuditEntry(options.audit, buildAuditEntry({
      familyId: target.familyId,
      actorUserId: actor.userId,
      actorType: 'user',
      action: 'archive.deletion.requested',
      targetType: target.targetType,
      targetId: target.targetId,
      metadata: { deletionJobId, retentionDays },
      now,
      idSuffix: `delreq-${deletionJobId.slice(-8)}`,
    }));
  }
  return job;
}

export interface ExecuteDeletionOptions {
  adapters: ArchiveDeletionAdapters;
  audit?: ArchiveAuditSink;
  now?: Date;
}

export interface ExecuteDeletionResult {
  job: ArchiveDeletionJob;
  auditEntries: ArchiveAuditEntry[];
}

/**
 * 执行/恢复删除任务：已完成直接返回；失败任务可从 failed 恢复（done/scheduled 步骤跳过）。
 * 失败时 job.status=failed，绝不标 completed；可修复后再次 execute。
 */
export async function executeDeletionJob(job: ArchiveDeletionJob, options: ExecuteDeletionOptions): Promise<ExecuteDeletionResult> {
  validateTarget(job.manifest.target);
  if (job.familyId !== job.manifest.target.familyId
    || job.targetType !== job.manifest.target.targetType
    || job.targetId !== job.manifest.target.targetId
    || job.requestedBy !== job.manifest.requestedBy
    || job.manifest.version !== 1) {
    throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', '删除任务与 manifest 不一致，拒绝执行。');
  }
  if (!Array.isArray(job.manifest.steps) || job.manifest.steps.length !== STEP_ORDER.length
    || !STEP_ORDER.every((kind) => job.manifest.steps.filter((step) => step.kind === kind).length === 1)
    || job.manifest.steps.some((step) => !['pending', 'done', 'scheduled', 'failed'].includes(step.status)
      || !Number.isInteger(step.attempts) || step.attempts < 0)) {
    throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', '删除 manifest 步骤不完整或无效，拒绝执行。');
  }
  if (job.status === 'completed') return { job: structuredClone(job), auditEntries: [] };
  if (!['queued', 'running', 'failed'].includes(job.status)) throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', `删除任务状态不可执行：${job.status}`);
  const now = options.now ?? new Date();
  if (Number.isNaN(now.getTime())) throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', '删除执行时间无效。');
  const next: ArchiveDeletionJob = structuredClone(job);
  next.status = 'running';
  delete next.failureReason;
  delete next.completedAt;
  next.manifest.residual = undefined;
  const attemptsTag = (): string => next.manifest.steps.reduce((sum, step) => sum + step.attempts, 0).toString(36);
  const auditEntries: ArchiveAuditEntry[] = [];
  const audit = async (action: string, metadata: Record<string, unknown>): Promise<void> => {
    if (!options.audit) return;
    const entry = buildAuditEntry({
      familyId: next.familyId,
      actorUserId: next.requestedBy,
      actorType: 'user',
      action,
      targetType: next.targetType,
      targetId: next.targetId,
      metadata: { deletionJobId: next.deletionJobId, ...metadata },
      now,
      idSuffix: `${action.replace(/[^a-z]/gi, '').slice(0, 10)}-${next.deletionJobId.slice(-8)}-${attemptsTag()}`,
    });
    await appendAuditEntry(options.audit, entry);
    auditEntries.push(entry);
  };
  const fail = async (reason: string, metadata: Record<string, unknown> = {}): Promise<ExecuteDeletionResult> => {
    next.status = 'failed';
    next.failureReason = reason.slice(0, 500);
    await audit('archive.deletion.failed', { reason: reason.slice(0, 200), ...metadata });
    return { job: structuredClone(next), auditEntries };
  };

  const step = (kind: ArchiveDeletionStepKind): ArchiveDeletionStep => {
    const found = next.manifest.steps.find((item) => item.kind === kind);
    if (!found) throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', `删除 manifest 缺少步骤：${kind}`);
    return found;
  };

  for (const kind of STEP_ORDER) {
    const current = step(kind);
    if (current.status === 'done' || current.status === 'scheduled') continue;
    current.attempts += 1;
    delete current.error;
    try {
      if (kind === 'database_rows') {
        const result = await options.adapters.deleteDatabaseRows(next.manifest.target);
        current.collected = {
          objectKeys: [...new Set(result.objectKeys)].sort(),
          vectorKeys: [...new Set(result.vectorKeys)].sort(),
          cacheTags: [...new Set(result.cacheTags)].sort(),
        };
        current.deletedCount = result.deletedRows;
        current.detail = `deletedRows=${result.deletedRows}; objectKeys=${current.collected.objectKeys.length}; vectorKeys=${current.collected.vectorKeys.length}; cacheTags=${current.collected.cacheTags.length}`;
      } else if (kind === 'object_storage') {
        const keys = step('database_rows').collected?.objectKeys || [];
        current.deletedCount = await options.adapters.deleteObjects(keys);
        current.detail = `deletedObjects=${current.deletedCount}/${keys.length}`;
      } else if (kind === 'vector_index') {
        const keys = step('database_rows').collected?.vectorKeys || [];
        current.deletedCount = await options.adapters.deleteVectors(keys);
        current.detail = `deletedVectors=${current.deletedCount}/${keys.length}`;
      } else if (kind === 'cache') {
        const tags = step('database_rows').collected?.cacheTags || [];
        current.deletedCount = await options.adapters.invalidateCache(tags);
        current.detail = `invalidatedCache=${current.deletedCount}/${tags.length}`;
      } else {
        const result = await options.adapters.scheduleBackupPurge(next.manifest.target, next.manifest.retentionDays);
        next.manifest.backupPurgeAfter = result.purgeAfter;
        current.status = 'scheduled';
        current.completedAt = now.toISOString();
        current.detail = `备份按 ${next.manifest.retentionDays} 天保留策略调度至 ${result.purgeAfter} 清除（非立即物理删除）`;
        continue;
      }
      current.status = 'done';
      current.completedAt = now.toISOString();
    } catch (error) {
      current.status = 'failed';
      current.error = (error instanceof Error ? error.message : '删除步骤失败').slice(0, 500);
      current.completedAt = now.toISOString();
      // 审计/failureReason 只用安全摘要；原始错误（可能含对象 key）只留在 manifest 对应步骤的 error 字段。
      return fail(`步骤 ${kind} 失败`, { step: kind, attempts: current.attempts });
    }
  }

  let verification: { clean: boolean; residual: string[] };
  try {
    verification = await options.adapters.verifyCleanup(next.manifest.target);
    if (!verification || typeof verification.clean !== 'boolean' || !Array.isArray(verification.residual)) {
      return fail('清理校验失败');
    }
  } catch (error) {
    return fail('清理校验失败');
  }
  if (!verification.clean || verification.residual.length > 0) {
    next.manifest.verified = false;
    next.manifest.residual = verification.residual.slice(0, 100);
    // residual 明细只留在 manifest（供人工/Worker 处理），审计仅记录数量，避免把对象 key 写入只追加日志。
    return fail('清理后仍有残留', { residualCount: verification.residual.length });
  }
  next.manifest.verified = true;
  next.manifest.residual = undefined;
  next.status = 'completed';
  next.completedAt = now.toISOString();
  await audit('archive.deletion.completed', {
    deletedRows: step('database_rows').deletedCount ?? 0,
    deletedObjects: step('object_storage').deletedCount ?? 0,
    deletedVectors: step('vector_index').deletedCount ?? 0,
    invalidatedCache: step('cache').deletedCount ?? 0,
    backupPurgeAfter: next.manifest.backupPurgeAfter,
    verified: true,
  });
  return { job: structuredClone(next), auditEntries };
}
