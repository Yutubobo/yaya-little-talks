import type {
  ArchiveDeletionJob,
  ArchiveDeletionJobStatus,
  ArchiveDeletionManifest,
} from './archiveDeletion.ts';
import type {
  ArchiveExportJob,
  ArchiveExportJobStatus,
  ArchiveExportManifest,
} from './archiveExport.ts';
import type { ArchiveSqlClient } from './archiveOwnershipSql.ts';

/**
 * D-4d：D-3 job 对象与 D-1 `deletion_jobs` / `export_jobs` 表的映射适配器（PGlite 本地验证）。
 * - 不自动接入 D-3 编排/无 Worker 队列；调用方（受控 Worker/测试）显式 save/load。
 * - 普通 archive_app 只有 queued INSERT 策略与 parent read；**状态更新（running/completed/failed）
 *   与审计写入必须用受控 worker/维护角色**（BYPASSRLS 或合适 SECURITY DEFINER），本适配器不含认证。
 * - 无租约/claim/乐观锁/并发 worker 互斥/事务包裹（job + audit 可能部分写入）；需 D-4 Worker 设计。
 */

export interface ArchiveJobStore {
  saveDeletionJob(job: ArchiveDeletionJob): Promise<void>;
  getDeletionJob(deletionJobId: string): Promise<ArchiveDeletionJob | null>;
  listDeletionJobs(familyId: string): Promise<ArchiveDeletionJob[]>;
  saveExportJob(job: ArchiveExportJob): Promise<void>;
  getExportJob(exportJobId: string): Promise<ArchiveExportJob | null>;
  listExportJobs(familyId: string): Promise<ArchiveExportJob[]>;
}

interface DeletionRow {
  [key: string]: unknown;
  deletion_job_id: string;
  family_id: string;
  requested_by: string;
  target_type: string;
  target_id: string;
  status: string;
  manifest: unknown;
  failure_reason: string | null;
  created_at: unknown;
  completed_at: unknown;
}

interface ExportRow {
  [key: string]: unknown;
  export_job_id: string;
  family_id: string;
  requested_by: string;
  status: string;
  format: string;
  storage_key: string | null;
  payload: unknown;
  created_at: unknown;
  completed_at: unknown;
  expires_at: unknown;
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return String(value);
}

function parseJson(value: unknown): unknown {
  if (typeof value === 'string') {
    try { return JSON.parse(value); } catch { return null; }
  }
  return value;
}

function parseDeletionManifest(value: unknown): ArchiveDeletionManifest {
  const parsed = parseJson(value);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)
    || (parsed as { version?: unknown }).version !== 1
    || !Array.isArray((parsed as { steps?: unknown }).steps)) {
    throw new Error('deletion_jobs.manifest 无效（应为 version=1 且含 steps 的对象）。');
  }
  return parsed as ArchiveDeletionManifest;
}

const DELETION_COLUMNS = 'deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest, failure_reason, created_at, completed_at';
const EXPORT_COLUMNS = 'export_job_id, family_id, requested_by, status, format, storage_key, payload, created_at, completed_at, expires_at';

function mapDeletionRow(row: DeletionRow): ArchiveDeletionJob {
  if (!['queued', 'running', 'failed', 'completed'].includes(row.status)) {
    throw new Error(`deletion_jobs.status 不受 D-3 映射支持：${row.status}`);
  }
  return {
    deletionJobId: row.deletion_job_id,
    familyId: row.family_id,
    requestedBy: row.requested_by,
    targetType: row.target_type as ArchiveDeletionJob['targetType'],
    targetId: row.target_id,
    status: row.status as ArchiveDeletionJobStatus,
    manifest: parseDeletionManifest(row.manifest),
    createdAt: toIso(row.created_at),
    ...(row.completed_at !== null && row.completed_at !== undefined ? { completedAt: toIso(row.completed_at) } : {}),
    ...(row.failure_reason !== null && row.failure_reason !== undefined ? { failureReason: row.failure_reason } : {}),
  };
}

function mapExportRow(row: ExportRow): ArchiveExportJob {
  if (row.format !== 'json') throw new Error('export_jobs.format 非 json，拒绝映射。');
  if (!['queued', 'running', 'failed', 'completed'].includes(row.status)) {
    throw new Error(`export_jobs.status 不受 D-3 映射支持：${row.status}`);
  }
  if (row.expires_at === null || row.expires_at === undefined) throw new Error('export_jobs.expires_at 缺失，拒绝映射。');
  const payload = parseJson(row.payload);
  const record = payload && typeof payload === 'object' && !Array.isArray(payload)
    ? payload as Record<string, unknown>
    : {};
  if (record.schemaVersion !== 1) {
    throw new Error('export_jobs.payload 不是受控 job store payload（需 Worker 初始化，不接受家庭请求行）。');
  }
  if (!Object.prototype.hasOwnProperty.call(record, 'requestedStudentIds')
    || !Object.prototype.hasOwnProperty.call(record, 'allowedStudentIds')) {
    throw new Error('export_jobs.payload 缺少 requestedStudentIds/allowedStudentIds（拒绝按全量允许回退）。');
  }
  const parseIds = (value: unknown, name: string): string[] | null => {
    if (value === null) return null;
    if (!Array.isArray(value) || value.some((id) => typeof id !== 'string')) {
      throw new Error(`export_jobs.payload.${name} 必须为 null 或字符串数组。`);
    }
    return value as string[];
  };
  const requested = parseIds(record.requestedStudentIds, 'requestedStudentIds');
  const allowed = parseIds(record.allowedStudentIds, 'allowedStudentIds');
  const rawManifest = record.manifest;
  let manifest: ArchiveExportManifest | undefined;
  if (rawManifest !== null && rawManifest !== undefined) {
    if (typeof rawManifest !== 'object' || Array.isArray(rawManifest)) throw new Error('export_jobs.payload.manifest 无效。');
    manifest = rawManifest as ArchiveExportManifest;
  }
  if (record.failureReason !== undefined && record.failureReason !== null && typeof record.failureReason !== 'string') {
    throw new Error('export_jobs.payload.failureReason 必须为字符串。');
  }
  return {
    exportJobId: row.export_job_id,
    familyId: row.family_id,
    requestedBy: row.requested_by,
    status: row.status as ArchiveExportJobStatus,
    format: 'json',
    requestedStudentIds: requested,
    allowedStudentIds: allowed,
    createdAt: toIso(row.created_at),
    expiresAt: toIso(row.expires_at),
    ...(row.storage_key !== null && row.storage_key !== undefined ? { storageKey: row.storage_key } : {}),
    ...(manifest ? { manifest } : {}),
    ...(row.completed_at !== null && row.completed_at !== undefined ? { completedAt: toIso(row.completed_at) } : {}),
    ...(typeof record.failureReason === 'string' ? { failureReason: record.failureReason } : {}),
  };
}

export function createSqlArchiveJobStore(client: ArchiveSqlClient): ArchiveJobStore {
  return {
    async saveDeletionJob(job) {
      parseDeletionManifest(job.manifest);
      await client.query(
        `insert into public.deletion_jobs
           (deletion_job_id, family_id, requested_by, target_type, target_id, status, manifest, failure_reason, created_at, completed_at)
         values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10)
         on conflict (deletion_job_id) do update
           set status = excluded.status,
               manifest = excluded.manifest,
               failure_reason = excluded.failure_reason,
               completed_at = excluded.completed_at
         where public.deletion_jobs.family_id = excluded.family_id
           and public.deletion_jobs.requested_by = excluded.requested_by
           and public.deletion_jobs.target_type = excluded.target_type
           and public.deletion_jobs.target_id = excluded.target_id
           and public.deletion_jobs.status = 'queued'
           and public.deletion_jobs.claimed_by is null`,
        [
          job.deletionJobId, job.familyId, job.requestedBy, job.targetType, job.targetId, job.status,
          JSON.stringify(job.manifest), job.failureReason ?? null, job.createdAt, job.completedAt ?? null,
        ],
      );
    },
    async getDeletionJob(deletionJobId) {
      const result = await client.query<DeletionRow>(
        `select ${DELETION_COLUMNS} from public.deletion_jobs where deletion_job_id = $1`,
        [deletionJobId],
      );
      return result.rows[0] ? mapDeletionRow(result.rows[0]) : null;
    },
    async listDeletionJobs(familyId) {
      const result = await client.query<DeletionRow>(
        `select ${DELETION_COLUMNS} from public.deletion_jobs where family_id = $1 order by created_at desc, deletion_job_id asc`,
        [familyId],
      );
      return result.rows.map(mapDeletionRow);
    },
    async saveExportJob(job) {
      if (job.format !== 'json') throw new Error('export_jobs.format 仅支持 json。');
      for (const [name, ids] of [['requestedStudentIds', job.requestedStudentIds], ['allowedStudentIds', job.allowedStudentIds]] as const) {
        if (ids !== null && (!Array.isArray(ids) || ids.some((id) => typeof id !== 'string'))) {
          throw new Error(`export job ${name} 必须为 null 或字符串数组。`);
        }
      }
      const payload = JSON.stringify({
        schemaVersion: 1,
        requestedStudentIds: job.requestedStudentIds,
        allowedStudentIds: job.allowedStudentIds,
        ...(job.manifest ? { manifest: job.manifest } : {}),
        ...(job.failureReason ? { failureReason: job.failureReason } : {}),
      });
      await client.query(
        `insert into public.export_jobs
           (export_job_id, family_id, requested_by, status, format, storage_key, payload, created_at, completed_at, expires_at)
         values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10)
         on conflict (export_job_id) do update
           set status = excluded.status,
               storage_key = excluded.storage_key,
               payload = excluded.payload,
               completed_at = excluded.completed_at,
               expires_at = excluded.expires_at
         where public.export_jobs.family_id = excluded.family_id
           and public.export_jobs.requested_by = excluded.requested_by
           and public.export_jobs.status = 'queued'
           and public.export_jobs.claimed_by is null`,
        [
          job.exportJobId, job.familyId, job.requestedBy, job.status, job.format, job.storageKey ?? null,
          payload, job.createdAt, job.completedAt ?? null, job.expiresAt,
        ],
      );
    },
    async getExportJob(exportJobId) {
      const result = await client.query<ExportRow>(
        `select ${EXPORT_COLUMNS} from public.export_jobs where export_job_id = $1`,
        [exportJobId],
      );
      return result.rows[0] ? mapExportRow(result.rows[0]) : null;
    },
    async listExportJobs(familyId) {
      const result = await client.query<ExportRow>(
        `select ${EXPORT_COLUMNS} from public.export_jobs where family_id = $1 order by created_at desc, export_job_id asc`,
        [familyId],
      );
      return result.rows.map(mapExportRow);
    },
  };
}
