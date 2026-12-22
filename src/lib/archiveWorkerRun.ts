import { ArchiveAccessError, isArchiveId } from './archiveContracts.ts';
import type { ArchiveSqlClient } from './archiveOwnershipSql.ts';
import type { ArchiveAuditSink } from './archiveAudit.ts';
import { buildAuditEntry } from './archiveAudit.ts';
import type { ArchiveOwnershipResolver } from './archiveOwnership.ts';
import { createSqlArchiveJobStore } from './archiveJobStoreSql.ts';
import {
  assertDeletionTargetBelongsToFamily,
  createDeletionJobFromRequest,
  createExportJobFromRequest,
  listQueuedDeletionRequests,
  listQueuedExportRequests,
  loadArchiveActorForRequest,
} from './archiveWorkerRequests.ts';
import {
  claimDeletionJob,
  claimExportJob,
  finishDeletionClaim,
  finishExportClaim,
} from './archiveWorkerQueue.ts';
import {
  createDeletionJob,
  executeDeletionJob,
  type ArchiveDeletionAdapters,
  type ArchiveDeletionJob,
} from './archiveDeletion.ts';
import {
  createExportJob,
  executeExportJob,
  type ArchiveExportJob,
  type ArchiveExportSource,
  type ArchiveExportWriter,
} from './archiveExport.ts';

/**
 * D-4h：单次 Worker tick 编排（PGlite 本地验证；无 daemon/定时器/真实部署）。
 * 一个 tick：初始化本家庭 queued 请求（D-4e 重读/重授权→D-3 job→save）→ claim 一个已初始化 job
 * （deletion 优先，其次 export）→ execute（D-3）→ finish（D-4f/g 守卫/退避）→ 审计由 D-3请求/执行写入。
 * - 无 daemon/轮询；调用方自行调度 tick；无限重试由 attempts/max_attempts/next_attempt_at 约束（D-4g）。
 * - 初始化错误逐条收集、不阻塞其他请求；被拒请求保持 queued 并在下次 tick 再次尝试（无拒绝状态回写）。
 * - maxInitialize 计“成功初始化的条数”：每类扫描最多 100 条 queued，错误不占成功槽；成功数达到上限即停。
 *   仍有 >100 条连续失败时后面的合法请求可能被挡住（无游标/轮转/拒绝状态）。
 * - tick 内所有时间使用同一 now；跨 tick 重试由调用方传入新的 now（lease 时间来自调用方，时钟偏差风险同前）。
 * - 无事务包裹初始化/claim/execute/finish/audit；租约不停止外部副作用；适配器必须幂等。
 */

export interface ArchiveWorkerTickOptions {
  client: ArchiveSqlClient;
  workerId: string;
  familyId: string;
  ownership?: ArchiveOwnershipResolver;
  deletionAdapters?: ArchiveDeletionAdapters;
  exportSource?: ArchiveExportSource;
  exportWriter?: ArchiveExportWriter;
  audit?: ArchiveAuditSink;
  now?: Date;
  leaseMs?: number;
  /** 每个 tick 最多初始化多少个 deletion/export 请求（默认 10，0..50）。 */
  maxInitialize?: number;
}

export interface ArchiveWorkerInitError {
  kind: 'deletion' | 'export';
  jobId: string;
  message: string;
}

export interface ArchiveWorkerProcessed {
  kind: 'deletion' | 'export';
  jobId: string;
  status: 'completed' | 'failed';
  attempts: number;
  leaseLost: boolean;
  failureReason?: string;
}

export interface ArchiveWorkerTickResult {
  initialized: { deletion: number; export: number; errors: ArchiveWorkerInitError[] };
  processed: ArchiveWorkerProcessed | null;
}

function clampInit(value: number | undefined): number {
  if (!Number.isInteger(value) || (value as number) < 0 || (value as number) > 50) return 10;
  return value as number;
}

function messageOf(error: unknown): string {
  return (error instanceof Error ? error.message : 'Worker tick 失败').slice(0, 300);
}

/** 审计 detail 只落安全错误码，不落可能含 DB/ownership 细节的原始 Error.message。 */
function authErrorCode(error: unknown): string {
  if (error instanceof ArchiveAccessError) return error.code;
  return 'UNEXPECTED';
}

/** claim 后按 DB 当前成员关系重新授权；返回 null=通过，否则返回安全原因。 */
async function reauthorizeDeletionClaim(
  options: ArchiveWorkerTickOptions,
  claim: { job: ArchiveDeletionJob },
  now: Date,
): Promise<{ reason: string; actorUserId: string } | null> {
  try {
    const actor = await loadArchiveActorForRequest(options.client, options.familyId, claim.job.requestedBy);
    if (!actor) return { reason: 'ACTOR_INVALID', actorUserId: claim.job.requestedBy };
    // 与 D-4e 初始化相同：先查 DB 当前同家庭归属（student/consent），防目标被移出家庭后仍按旧白名单完成。
    await assertDeletionTargetBelongsToFamily(options.client, {
      familyId: options.familyId,
      targetType: claim.job.manifest.target.targetType,
      targetId: claim.job.manifest.target.targetId,
    });
    await createDeletionJob({
      actor,
      target: claim.job.manifest.target,
      ownership: options.ownership,
      deletionJobId: claim.job.deletionJobId,
      now,
    });
    return null;
  } catch (error) {
    return { reason: authErrorCode(error), actorUserId: claim.job.requestedBy };
  }
}

async function reauthorizeExportClaim(
  options: ArchiveWorkerTickOptions,
  claim: { job: ArchiveExportJob },
  now: Date,
): Promise<{ reason: string; actorUserId: string } | null> {
  try {
    const actor = await loadArchiveActorForRequest(options.client, options.familyId, claim.job.requestedBy);
    if (!actor) return { reason: 'ACTOR_INVALID', actorUserId: claim.job.requestedBy };
    const current = await createExportJob({
      actor,
      familyId: options.familyId,
      exportJobId: claim.job.exportJobId,
      now,
    });
    const jobAllowed = claim.job.allowedStudentIds;
    const currentAllowed = current.allowedStudentIds;
    if (currentAllowed !== null) {
      if (jobAllowed === null) return { reason: 'EXPORT_SCOPE_CHANGED', actorUserId: claim.job.requestedBy };
      if (jobAllowed.some((id) => !currentAllowed.includes(id))) {
        return { reason: 'EXPORT_SCOPE_CHANGED', actorUserId: claim.job.requestedBy };
      }
    }
    return null;
  } catch (error) {
    return { reason: authErrorCode(error), actorUserId: claim.job.requestedBy };
  }
}

export async function runArchiveWorkerTick(options: ArchiveWorkerTickOptions): Promise<ArchiveWorkerTickResult> {
  const { client, workerId, familyId, now: rawNow } = options;
  if (!isArchiveId(workerId) || !isArchiveId(familyId)) throw new ArchiveAccessError('ARCHIVE_INVALID_SCOPE', 'workerId/familyId 无效。');
  const now = rawNow ?? new Date();
  if (Number.isNaN(now.getTime())) throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', 'tick 时间无效。');
  if (!options.deletionAdapters && !(options.exportSource && options.exportWriter)) {
    throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', 'tick 需要 deletionAdapters 或 exportSource+exportWriter。');
  }
  const maxInitialize = clampInit(options.maxInitialize);
  const store = createSqlArchiveJobStore(client);
  const initialized: ArchiveWorkerTickResult['initialized'] = { deletion: 0, export: 0, errors: [] };

  // 1) 初始化 queued 请求（D-4e 重读/重授权；D-3 生成 job；store.save 写入完整 manifest/payload）。
  if (maxInitialize > 0 && options.deletionAdapters) {
    // 扫描上限固定 100（list 允许 1..100）；maxInitialize 是成功条数，避免前 N 条错误饿死后续合法请求。
    const requests = await listQueuedDeletionRequests(client, familyId, 100);
    for (const request of requests) {
      if (initialized.deletion >= maxInitialize) break;
      try {
        const actor = await loadArchiveActorForRequest(client, familyId, request.requestedBy);
        const job = await createDeletionJobFromRequest({ client, request, actor, ownership: options.ownership, audit: options.audit, now });
        await store.saveDeletionJob(job);
        initialized.deletion += 1;
      } catch (error) {
        initialized.errors.push({ kind: 'deletion', jobId: request.deletionJobId, message: messageOf(error) });
      }
    }
  }
  if (maxInitialize > 0 && options.exportSource && options.exportWriter) {
    const requests = await listQueuedExportRequests(client, familyId, 100);
    for (const request of requests) {
      if (initialized.export >= maxInitialize) break;
      try {
        const actor = await loadArchiveActorForRequest(client, familyId, request.requestedBy);
        const job = await createExportJobFromRequest({ client, request, actor, audit: options.audit, now });
        await store.saveExportJob(job);
        initialized.export += 1;
      } catch (error) {
        initialized.errors.push({ kind: 'export', jobId: request.exportJobId, message: messageOf(error) });
      }
    }
  }

  // 2) claim/execute/finish：deletion 优先，其次 export；每次 tick 只处理一个 job。
  if (options.deletionAdapters) {
    const claim = await claimDeletionJob(client, { workerId, now, leaseMs: options.leaseMs, familyId });
    if (claim) {
      const auth = await reauthorizeDeletionClaim(options, claim, now);
      if (auth) {
        const failedJob: ArchiveDeletionJob = {
          ...claim.job,
          status: 'failed',
          failureReason: '重新授权失败：请求人权限已变更',
          completedAt: now.toISOString(),
          manifest: { ...claim.job.manifest, verified: false },
        };
        const finished = await finishDeletionClaim(client, { job: failedJob, workerId, attempts: claim.attempts, now, retryable: false });
        if (options.audit && finished) {
          try {
            await options.audit.append(buildAuditEntry({
              familyId, actorUserId: auth.actorUserId, actorType: 'system', action: 'archive.deletion.failed',
              targetType: claim.job.targetType, targetId: claim.job.targetId,
              metadata: { deletionJobId: claim.job.deletionJobId, reason: 'authorization_changed', retryable: false, attempts: claim.attempts, detail: auth.reason },
              now,
            }));
          } catch { /* 审计失败不改变已完成的永久失败写回；调用方需监控 */ }
        }
        return {
          initialized,
          processed: {
            kind: 'deletion',
            jobId: claim.job.deletionJobId,
            status: 'failed',
            attempts: claim.attempts,
            leaseLost: !finished,
            failureReason: '重新授权失败：请求人权限已变更',
          },
        };
      }
      try {
        const executed = await executeDeletionJob(claim.job, { adapters: options.deletionAdapters, audit: options.audit, now });
        const finished = await finishDeletionClaim(client, { job: executed.job, workerId, attempts: claim.attempts, now });
        return {
          initialized,
          processed: {
            kind: 'deletion',
            jobId: claim.job.deletionJobId,
            status: executed.job.status === 'completed' ? 'completed' : 'failed',
            attempts: claim.attempts,
            leaseLost: !finished,
            ...(executed.job.failureReason ? { failureReason: executed.job.failureReason } : {}),
          },
        };
      } catch (error) {
        // 意外异常（如 job 与 manifest 不一致）：尝试以安全摘要记为 failed；若租约已丢失，finish 会返回 false。
        const nowIso = now.toISOString();
        const failedJob = {
          ...claim.job,
          status: 'failed' as const,
          failureReason: 'Worker 执行异常',
          completedAt: nowIso,
          manifest: { ...claim.job.manifest, verified: false },
        };
        let finished = false;
        try {
          finished = await finishDeletionClaim(client, { job: failedJob, workerId, attempts: claim.attempts, now });
        } catch {
          finished = false;
        }
        return {
          initialized,
          processed: {
            kind: 'deletion',
            jobId: claim.job.deletionJobId,
            status: 'failed',
            attempts: claim.attempts,
            leaseLost: !finished,
            failureReason: messageOf(error),
          },
        };
      }
    }
  }
  if (options.exportSource && options.exportWriter) {
    const claim = await claimExportJob(client, { workerId, now, leaseMs: options.leaseMs, familyId });
    if (claim) {
      const auth = await reauthorizeExportClaim(options, claim, now);
      if (auth) {
        const failedJob: ArchiveExportJob = {
          ...claim.job,
          status: 'failed',
          failureReason: '重新授权失败：请求人权限已变更',
          completedAt: now.toISOString(),
        };
        const finished = await finishExportClaim(client, { job: failedJob, workerId, attempts: claim.attempts, now, retryable: false });
        if (options.audit && finished) {
          try {
            await options.audit.append(buildAuditEntry({
              familyId, actorUserId: auth.actorUserId, actorType: 'system', action: 'archive.export.failed',
              targetType: 'family', targetId: familyId,
              metadata: { exportJobId: claim.job.exportJobId, reason: 'authorization_changed', retryable: false, attempts: claim.attempts, detail: auth.reason },
              now,
            }));
          } catch { /* 审计失败不改变已完成的永久失败写回 */ }
        }
        return {
          initialized,
          processed: {
            kind: 'export',
            jobId: claim.job.exportJobId,
            status: 'failed',
            attempts: claim.attempts,
            leaseLost: !finished,
            failureReason: '重新授权失败：请求人权限已变更',
          },
        };
      }
      try {
        const executed = await executeExportJob(claim.job, { source: options.exportSource, writer: options.exportWriter, audit: options.audit, now });
        const finished = await finishExportClaim(client, { job: executed.job, workerId, attempts: claim.attempts, now });
        return {
          initialized,
          processed: {
            kind: 'export',
            jobId: claim.job.exportJobId,
            status: executed.job.status === 'completed' ? 'completed' : 'failed',
            attempts: claim.attempts,
            leaseLost: !finished,
            ...(executed.job.failureReason ? { failureReason: executed.job.failureReason } : {}),
          },
        };
      } catch (error) {
        const nowIso = now.toISOString();
        const failedJob = {
          ...claim.job,
          status: 'failed' as const,
          failureReason: 'Worker 执行异常',
          completedAt: nowIso,
        };
        let finished = false;
        try {
          finished = await finishExportClaim(client, { job: failedJob, workerId, attempts: claim.attempts, now });
        } catch {
          finished = false;
        }
        return {
          initialized,
          processed: {
            kind: 'export',
            jobId: claim.job.exportJobId,
            status: 'failed',
            attempts: claim.attempts,
            leaseLost: !finished,
            failureReason: messageOf(error),
          },
        };
      }
    }
  }
  return { initialized, processed: null };
}
