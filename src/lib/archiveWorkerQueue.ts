import { ArchiveAccessError, isArchiveId } from './archiveContracts.ts';
import type { ArchiveSqlClient } from './archiveOwnershipSql.ts';
import { createSqlArchiveJobStore } from './archiveJobStoreSql.ts';
import type { ArchiveDeletionJob } from './archiveDeletion.ts';
import type { ArchiveExportJob } from './archiveExport.ts';

/**
 * D-4f：Worker claim / lease / renew / finish 守卫（PGlite 本地验证）。
 * - 仅 claim 已初始化 job（deletion manifest version=1 / export payload schemaVersion=1），不 claim 空请求；
 * - 原子 claim：单条 UPDATE + 子查询 FOR UPDATE SKIP LOCKED；queued 或 running 且 lease 过期可领；
 * - claim 记录 claimed_by/claimed_at/lease_expires_at/attempts+1；
 * - finish 必须同时匹配 workerId + attempts + status='running' + lease 未过期（防迟到/旧租约 worker 覆盖新 claim）；
 * - D-4g（0008）：failed 在 next_attempt_at 到期后可 claim 重试；finish failed 写指数退避，attempts>=max_attempts 为死信（不再可领）；
 * - 无真实队列/轮询 daemon；无事务包裹 job+audit；租约不停止外部副作用（适配器须幂等）。
 */

export const DEFAULT_ARCHIVE_LEASE_MS = 60_000;
export const MIN_ARCHIVE_LEASE_MS = 1_000;
export const MAX_ARCHIVE_LEASE_MS = 3_600_000;

export interface ArchiveDeletionClaim {
  job: ArchiveDeletionJob;
  workerId: string;
  claimedAt: string;
  leaseExpiresAt: string;
  attempts: number;
}

export interface ArchiveExportClaim {
  job: ArchiveExportJob;
  workerId: string;
  claimedAt: string;
  leaseExpiresAt: string;
  attempts: number;
}

function normalizeLeaseMs(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_ARCHIVE_LEASE_MS;
  return Math.max(MIN_ARCHIVE_LEASE_MS, Math.min(MAX_ARCHIVE_LEASE_MS, Math.floor(value)));
}

function validNow(now: Date | undefined): Date {
  const value = now ?? new Date();
  if (Number.isNaN(value.getTime())) throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', 'Worker 时间无效。');
  return value;
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', 'Worker 时间结果无效。');
}

interface ClaimRow {
  [key: string]: unknown;
  deletion_job_id?: string;
  export_job_id?: string;
  claimed_by: string;
  claimed_at: unknown;
  lease_expires_at: unknown;
  attempts: number;
}

/**
 * 原子 claim 一个已初始化的 deletion job（queued 或 lease 已过期的 running）。
 * familyId 可选限定家庭；按 created_at/id 升序；空 manifest 请求不被 claim（先用 D-4e 初始化/保存）。
 */
export async function claimDeletionJob(
  client: ArchiveSqlClient,
  options: { workerId: string; now?: Date; leaseMs?: number; familyId?: string },
): Promise<ArchiveDeletionClaim | null> {
  if (!isArchiveId(options.workerId)) throw new ArchiveAccessError('ARCHIVE_INVALID_SCOPE', 'workerId 无效。');
  if (options.familyId !== undefined && !isArchiveId(options.familyId)) throw new ArchiveAccessError('ARCHIVE_INVALID_SCOPE', 'familyId 无效。');
  const now = validNow(options.now);
  const leaseMs = normalizeLeaseMs(options.leaseMs);
  const leaseExpiresAt = new Date(now.getTime() + leaseMs).toISOString();
  const result = await client.query<ClaimRow>(
    `update public.deletion_jobs
        set status = 'running', claimed_by = $1, claimed_at = $2, lease_expires_at = $3, attempts = attempts + 1, next_attempt_at = null
      where deletion_job_id = (
        select deletion_job_id from public.deletion_jobs
         where ($4::text is null or family_id = $4)
           and manifest->'version' = '1'::jsonb
           and jsonb_typeof(manifest->'steps') = 'array'
           and attempts < max_attempts
           and (
             (status in ('queued', 'failed') and (next_attempt_at is null or next_attempt_at <= $2))
             or (status = 'running' and lease_expires_at is not null and lease_expires_at <= $2)
           )
         order by created_at asc, deletion_job_id asc
         for update skip locked
         limit 1
      )
      returning deletion_job_id, claimed_by, claimed_at, lease_expires_at, attempts`,
    [options.workerId, now.toISOString(), leaseExpiresAt, options.familyId ?? null],
  );
  const row = result.rows[0];
  if (!row) return null;
  const jobId = row.deletion_job_id;
  if (!isArchiveId(jobId)) throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', 'claim 返回的 job ID 无效。');
  const job = await createSqlArchiveJobStore(client).getDeletionJob(jobId);
  if (!job) throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', 'claim 后读取 deletion job 失败。');
  return {
    job,
    workerId: row.claimed_by,
    claimedAt: toIso(row.claimed_at),
    leaseExpiresAt: toIso(row.lease_expires_at),
    attempts: row.attempts,
  };
}

/** 原子 claim 一个已初始化的 export job（payload schemaVersion=1）。 */
export async function claimExportJob(
  client: ArchiveSqlClient,
  options: { workerId: string; now?: Date; leaseMs?: number; familyId?: string },
): Promise<ArchiveExportClaim | null> {
  if (!isArchiveId(options.workerId)) throw new ArchiveAccessError('ARCHIVE_INVALID_SCOPE', 'workerId 无效。');
  if (options.familyId !== undefined && !isArchiveId(options.familyId)) throw new ArchiveAccessError('ARCHIVE_INVALID_SCOPE', 'familyId 无效。');
  const now = validNow(options.now);
  const leaseMs = normalizeLeaseMs(options.leaseMs);
  const leaseExpiresAt = new Date(now.getTime() + leaseMs).toISOString();
  const result = await client.query<ClaimRow>(
    `update public.export_jobs
        set status = 'running', claimed_by = $1, claimed_at = $2, lease_expires_at = $3, attempts = attempts + 1, next_attempt_at = null
      where export_job_id = (
        select export_job_id from public.export_jobs
         where ($4::text is null or family_id = $4)
           and payload->'schemaVersion' = '1'::jsonb
           and jsonb_typeof(payload->'requestedStudentIds') in ('null', 'array')
           and jsonb_typeof(payload->'allowedStudentIds') in ('null', 'array')
           and attempts < max_attempts
           and (
             (status in ('queued', 'failed') and (next_attempt_at is null or next_attempt_at <= $2))
             or (status = 'running' and lease_expires_at is not null and lease_expires_at <= $2)
           )
         order by created_at asc, export_job_id asc
         for update skip locked
         limit 1
      )
      returning export_job_id, claimed_by, claimed_at, lease_expires_at, attempts`,
    [options.workerId, now.toISOString(), leaseExpiresAt, options.familyId ?? null],
  );
  const row = result.rows[0];
  if (!row) return null;
  const jobId = row.export_job_id;
  if (!isArchiveId(jobId)) throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', 'claim 返回的 job ID 无效。');
  const job = await createSqlArchiveJobStore(client).getExportJob(jobId);
  if (!job) throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', 'claim 后读取 export job 失败。');
  return {
    job,
    workerId: row.claimed_by,
    claimedAt: toIso(row.claimed_at),
    leaseExpiresAt: toIso(row.lease_expires_at),
    attempts: row.attempts,
  };
}

/**
 * 续租：仅 claim 持有者且 attempts 匹配时成功；返回新的 lease/attempts 或 null（租约已丢失）。
 * 不改变 status/claimed_by。
 */
export async function renewDeletionClaim(
  client: ArchiveSqlClient,
  options: { deletionJobId: string; workerId: string; attempts: number; now?: Date; leaseMs?: number },
): Promise<{ leaseExpiresAt: string; attempts: number } | null> {
  if (!isArchiveId(options.deletionJobId) || !isArchiveId(options.workerId)) throw new ArchiveAccessError('ARCHIVE_INVALID_SCOPE', '续租参数无效。');
  if (!Number.isInteger(options.attempts) || options.attempts < 1) throw new ArchiveAccessError('ARCHIVE_INVALID_SCOPE', '续租 attempts 无效。');
  const now = validNow(options.now);
  const leaseExpiresAt = new Date(now.getTime() + normalizeLeaseMs(options.leaseMs)).toISOString();
  const result = await client.query<{ lease_expires_at: unknown; attempts: number }>(
    `update public.deletion_jobs
        set lease_expires_at = $3
      where deletion_job_id = $1 and claimed_by = $2 and status = 'running'
        and attempts = $4
      returning lease_expires_at, attempts`,
    [options.deletionJobId, options.workerId, leaseExpiresAt, options.attempts],
  );
  const row = result.rows[0];
  if (!row) return null;
  return { leaseExpiresAt: toIso(row.lease_expires_at), attempts: row.attempts };
}

export async function renewExportClaim(
  client: ArchiveSqlClient,
  options: { exportJobId: string; workerId: string; attempts: number; now?: Date; leaseMs?: number },
): Promise<{ leaseExpiresAt: string; attempts: number } | null> {
  if (!isArchiveId(options.exportJobId) || !isArchiveId(options.workerId)) throw new ArchiveAccessError('ARCHIVE_INVALID_SCOPE', '续租参数无效。');
  if (!Number.isInteger(options.attempts) || options.attempts < 1) throw new ArchiveAccessError('ARCHIVE_INVALID_SCOPE', '续租 attempts 无效。');
  const now = validNow(options.now);
  const leaseExpiresAt = new Date(now.getTime() + normalizeLeaseMs(options.leaseMs)).toISOString();
  const result = await client.query<{ lease_expires_at: unknown; attempts: number }>(
    `update public.export_jobs
        set lease_expires_at = $3
      where export_job_id = $1 and claimed_by = $2 and status = 'running'
        and attempts = $4
      returning lease_expires_at, attempts`,
    [options.exportJobId, options.workerId, leaseExpiresAt, options.attempts],
  );
  const row = result.rows[0];
  if (!row) return null;
  return { leaseExpiresAt: toIso(row.lease_expires_at), attempts: row.attempts };
}

/**
 * 完成/失败写回：仅当 workerId 与 attempts 仍匹配且 status='running' 时更新；
 * 成功返回 true，租约丢失/被重领/attempts 过期返回 false（调用方不得认为写回成功）。
 * 保留 claimed_by 作最后执行者痕迹，清空 lease_expires_at；不写审计（调用方另行写 audit）。
 */
export async function finishDeletionClaim(
  client: ArchiveSqlClient,
  options: { job: ArchiveDeletionJob; workerId: string; attempts: number; now?: Date; retryable?: boolean },
): Promise<boolean> {
  const { job } = options;
  if (!isArchiveId(job.deletionJobId) || !isArchiveId(options.workerId) || !Number.isInteger(options.attempts) || options.attempts < 1) {
    throw new ArchiveAccessError('ARCHIVE_INVALID_SCOPE', '取消/完成 claim 参数无效。');
  }
  if (!['completed', 'failed'].includes(job.status)) {
    throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', 'finishDeletionClaim 只接受 completed/failed job。');
  }
  const now = validNow(options.now);
  if (options.retryable !== undefined && typeof options.retryable !== 'boolean') {
    throw new ArchiveAccessError('ARCHIVE_INVALID_SCOPE', 'retryable 必须为布尔值。');
  }
  const retryable = options.retryable !== false;
  const result = await client.query<{ deletion_job_id: string }>(
    `update public.deletion_jobs
        set status = $1, manifest = $2::jsonb, failure_reason = $3, completed_at = $4, lease_expires_at = null,
            attempts = case when $1 = 'failed' and not $9::boolean then max_attempts else attempts end,
            next_attempt_at = case
              when $1 = 'failed' and $9::boolean and attempts < max_attempts
              then $8::timestamptz + make_interval(secs => least(300, power(2, least(9, attempts - 1))))
              else null
            end
      where deletion_job_id = $5 and claimed_by = $6 and attempts = $7 and status = 'running'
        and lease_expires_at > $8
      returning deletion_job_id`,
    [
      job.status, JSON.stringify(job.manifest), job.failureReason ?? null, job.completedAt ?? now.toISOString(),
      job.deletionJobId, options.workerId, options.attempts, now.toISOString(), retryable,
    ],
  );
  return result.rows.length > 0;
}

export async function finishExportClaim(
  client: ArchiveSqlClient,
  options: { job: ArchiveExportJob; workerId: string; attempts: number; now?: Date; retryable?: boolean },
): Promise<boolean> {
  const { job } = options;
  if (!isArchiveId(job.exportJobId) || !isArchiveId(options.workerId) || !Number.isInteger(options.attempts) || options.attempts < 1) {
    throw new ArchiveAccessError('ARCHIVE_INVALID_SCOPE', '取消/完成 claim 参数无效。');
  }
  if (!['completed', 'failed'].includes(job.status)) {
    throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', 'finishExportClaim 只接受 completed/failed job。');
  }
  const now = validNow(options.now);
  if (options.retryable !== undefined && typeof options.retryable !== 'boolean') {
    throw new ArchiveAccessError('ARCHIVE_INVALID_SCOPE', 'retryable 必须为布尔值。');
  }
  const retryable = options.retryable !== false;
  const payload = JSON.stringify({
    schemaVersion: 1,
    requestedStudentIds: job.requestedStudentIds,
    allowedStudentIds: job.allowedStudentIds,
    ...(job.manifest ? { manifest: job.manifest } : {}),
    ...(job.failureReason ? { failureReason: job.failureReason } : {}),
  });
  const result = await client.query<{ export_job_id: string }>(
    `update public.export_jobs
        set status = $1, storage_key = $2, payload = $3::jsonb, completed_at = $4, expires_at = $5, lease_expires_at = null,
            attempts = case when $1 = 'failed' and not $10::boolean then max_attempts else attempts end,
            next_attempt_at = case
              when $1 = 'failed' and $10::boolean and attempts < max_attempts
              then $9::timestamptz + make_interval(secs => least(300, power(2, least(9, attempts - 1))))
              else null
            end
      where export_job_id = $6 and claimed_by = $7 and attempts = $8 and status = 'running'
        and lease_expires_at > $9
      returning export_job_id`,
    [
      job.status, job.storageKey ?? null, payload, job.completedAt ?? now.toISOString(), job.expiresAt,
      job.exportJobId, options.workerId, options.attempts, now.toISOString(), retryable,
    ],
  );
  return result.rows.length > 0;
}
