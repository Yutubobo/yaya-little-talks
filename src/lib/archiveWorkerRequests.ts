import {
  ArchiveAccessError,
  isArchiveId,
  type ArchiveActor,
  type ArchiveMembership,
  type ArchiveRole,
} from './archiveContracts.ts';
import type { ArchiveSqlClient } from './archiveOwnershipSql.ts';
import type { ArchiveAuditSink } from './archiveAudit.ts';
import {
  createDeletionJob,
  type ArchiveDeletionJob,
  type ArchiveDeletionTargetType,
} from './archiveDeletion.ts';
import type { ArchiveOwnershipResolver } from './archiveOwnership.ts';
import { createExportJob, type ArchiveExportJob } from './archiveExport.ts';

/**
 * D-4e：Worker 从 SQL 请求行初始化 D-3 job 的**重新授权**。
 * - 只接受 0001/0005 约束下的 queued 空 payload/manifest 请求行；不信任 payload/客户端字段；
 * - requested_by 必须仍是对应家庭有效成员；按当前成员关系重新计算导出白名单/删除权限；
 * - document/asset 删除仍需 D-4a/D-4b ownership resolver；
 * - 复用请求行 ID 作为 D-3 job ID（受控覆盖），并写入 requested 审计。
 * 仍无 claim/lease/并发锁/事务/队列；列出请求→执行之间可能被并发 Worker 重复处理（见边界）。
 */

export interface ArchiveDeletionRequest {
  deletionJobId: string;
  familyId: string;
  requestedBy: string;
  targetType: ArchiveDeletionTargetType;
  targetId: string;
  createdAt: string;
}

export interface ArchiveExportRequest {
  exportJobId: string;
  familyId: string;
  requestedBy: string;
  createdAt: string;
}

interface DeletionRequestRow {
  [key: string]: unknown;
  deletion_job_id: string;
  family_id: string;
  requested_by: string;
  target_type: string;
  target_id: string;
  created_at: unknown;
  status?: string;
  manifest?: unknown;
}

interface ExportRequestRow {
  [key: string]: unknown;
  export_job_id: string;
  family_id: string;
  requested_by: string;
  created_at: unknown;
  status?: string;
  payload?: unknown;
  storage_key?: string | null;
  completed_at?: unknown;
}

interface MembershipRow {
  [key: string]: unknown;
  user_id: string;
  family_id: string;
  role: string;
  student_ids: unknown;
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', '请求时间无效。');
}

function boundedLimit(limit: number | undefined): number {
  if (!Number.isInteger(limit) || (limit as number) < 1 || (limit as number) > 100) return 20;
  return limit as number;
}

/**
 * 列出本家庭 queued 的 deletion 请求（manifest='{}'）。
 * 返回行的 createdAt/ID 用于 D-3 job 初始化；不会自动 claim 或改变状态。
 */
export async function listQueuedDeletionRequests(
  client: ArchiveSqlClient,
  familyId: string,
  limit?: number,
): Promise<ArchiveDeletionRequest[]> {
  if (!isArchiveId(familyId)) throw new ArchiveAccessError('ARCHIVE_INVALID_SCOPE', '家庭 ID 无效。');
  const result = await client.query<DeletionRequestRow>(
    `select deletion_job_id, family_id, requested_by, target_type, target_id, created_at
       from public.deletion_jobs
      where family_id = $1 and status = 'queued' and manifest = '{}'::jsonb
      order by created_at asc, deletion_job_id asc
      limit $2`,
    [familyId, boundedLimit(limit)],
  );
  return result.rows.map((row) => {
    if (!isArchiveId(row.deletion_job_id) || !isArchiveId(row.family_id) || !isArchiveId(row.requested_by)
      || !isArchiveId(row.target_id)
      || !['student', 'family', 'document', 'asset', 'consent'].includes(row.target_type)) {
      throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', 'deletion 请求行字段无效。');
    }
    return {
      deletionJobId: row.deletion_job_id,
      familyId: row.family_id,
      requestedBy: row.requested_by,
      targetType: row.target_type as ArchiveDeletionTargetType,
      targetId: row.target_id,
      createdAt: toIso(row.created_at),
    };
  });
}

/**
 * 列出本家庭 queued 的 export 请求（payload='{}'，0005 约束；不从 payload 读取任何授权字段）。
 */
export async function listQueuedExportRequests(
  client: ArchiveSqlClient,
  familyId: string,
  limit?: number,
): Promise<ArchiveExportRequest[]> {
  if (!isArchiveId(familyId)) throw new ArchiveAccessError('ARCHIVE_INVALID_SCOPE', '家庭 ID 无效。');
  const result = await client.query<ExportRequestRow>(
    `select export_job_id, family_id, requested_by, created_at
       from public.export_jobs
      where family_id = $1 and status = 'queued'
        and payload = '{}'::jsonb and storage_key is null and completed_at is null
      order by created_at asc, export_job_id asc
      limit $2`,
    [familyId, boundedLimit(limit)],
  );
  return result.rows.map((row) => {
    if (!isArchiveId(row.export_job_id) || !isArchiveId(row.family_id) || !isArchiveId(row.requested_by)) {
      throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', 'export 请求行字段无效。');
    }
    return {
      exportJobId: row.export_job_id,
      familyId: row.family_id,
      requestedBy: row.requested_by,
      createdAt: toIso(row.created_at),
    };
  });
}

/**
 * 读取 requested_by 当前在该家庭的有效成员关系（DB 为唯一授权来源）。
 * 不是成员/已撤销/无 active → null（调用方应拒绝请求，不能再按请求创建 job）。
 */
export async function loadArchiveActorForRequest(
  client: ArchiveSqlClient,
  familyId: string,
  userId: string,
): Promise<ArchiveActor | null> {
  if (!isArchiveId(familyId) || !isArchiveId(userId)) return null;
  const result = await client.query<MembershipRow>(
    `select user_id, family_id, role, student_ids
       from public.family_memberships
      where family_id = $1 and user_id = $2 and status = 'active'`,
    [familyId, userId],
  );
  if (result.rows.length === 0) return null;
  const memberships: ArchiveMembership[] = [];
  for (const row of result.rows) {
    if (!['family_admin', 'parent', 'member', 'child', 'service'].includes(row.role)) {
      throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', '成员关系角色无效。');
    }
    if (row.student_ids !== null && row.student_ids !== undefined
      && (!Array.isArray(row.student_ids) || row.student_ids.some((id) => typeof id !== 'string' || !isArchiveId(id)))) {
      throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', '成员关系 student_ids 无效。');
    }
    memberships.push({
      familyId,
      role: row.role as ArchiveRole,
      ...(Array.isArray(row.student_ids) ? { studentIds: row.student_ids as string[] } : {}),
    });
  }
  return { userId, memberships };
}

function isEmptyJsonObject(value: unknown): boolean {
  let parsed: unknown = value;
  if (typeof value === 'string') {
    try { parsed = JSON.parse(value); } catch { return false; }
  }
  return Boolean(parsed) && typeof parsed === 'object' && !Array.isArray(parsed) && Object.keys(parsed as object).length === 0;
}

function mapDeletionRequestRow(row: DeletionRequestRow): ArchiveDeletionRequest {
  if (!isArchiveId(row.deletion_job_id) || !isArchiveId(row.family_id) || !isArchiveId(row.requested_by)
    || !isArchiveId(row.target_id)
    || !['student', 'family', 'document', 'asset', 'consent'].includes(row.target_type)) {
    throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', 'deletion 请求行字段无效。');
  }
  return {
    deletionJobId: row.deletion_job_id,
    familyId: row.family_id,
    requestedBy: row.requested_by,
    targetType: row.target_type as ArchiveDeletionTargetType,
    targetId: row.target_id,
    createdAt: toIso(row.created_at),
  };
}

function mapExportRequestRow(row: ExportRequestRow): ArchiveExportRequest {
  if (!isArchiveId(row.export_job_id) || !isArchiveId(row.family_id) || !isArchiveId(row.requested_by)) {
    throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', 'export 请求行字段无效。');
  }
  return {
    exportJobId: row.export_job_id,
    familyId: row.family_id,
    requestedBy: row.requested_by,
    createdAt: toIso(row.created_at),
  };
}

async function readQueuedDeletionRequest(client: ArchiveSqlClient, deletionJobId: string, familyId: string): Promise<ArchiveDeletionRequest> {
  if (!isArchiveId(deletionJobId) || !isArchiveId(familyId)) throw new ArchiveAccessError('ARCHIVE_INVALID_SCOPE', '删除请求 ID/family 无效。');
  const result = await client.query<DeletionRequestRow>(
    `select deletion_job_id, family_id, requested_by, target_type, target_id, created_at, status, manifest
       from public.deletion_jobs where deletion_job_id = $1 and family_id = $2`,
    [deletionJobId, familyId],
  );
  const row = result.rows[0];
  if (!row) throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', '删除请求不存在。');
  if (row.status !== 'queued' || !isEmptyJsonObject(row.manifest)) {
    throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', '删除请求不处于 queued/空 manifest 状态，拒绝重复处理。');
  }
  return mapDeletionRequestRow(row);
}

async function readQueuedExportRequest(client: ArchiveSqlClient, exportJobId: string, familyId: string): Promise<ArchiveExportRequest> {
  if (!isArchiveId(exportJobId) || !isArchiveId(familyId)) throw new ArchiveAccessError('ARCHIVE_INVALID_SCOPE', '导出请求 ID/family 无效。');
  const result = await client.query<ExportRequestRow>(
    `select export_job_id, family_id, requested_by, created_at, status, payload, storage_key, completed_at
       from public.export_jobs where export_job_id = $1 and family_id = $2`,
    [exportJobId, familyId],
  );
  const row = result.rows[0];
  if (!row) throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', '导出请求不存在。');
  if (row.status !== 'queued' || !isEmptyJsonObject(row.payload) || row.storage_key !== null || row.completed_at !== null) {
    throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', '导出请求不处于 queued/空 payload 状态，拒绝重复处理。');
  }
  return mapExportRequestRow(row);
}

/**
 * 删除请求 target 必须属于请求家庭：family targetId=familyId；student/consent 查 DB 同家庭归属；
 * document/asset 由 createDeletionJob 的 ownership resolver 校验。跨家庭/不存在统一 INVALID_EVENT。
 */
export async function assertDeletionTargetBelongsToFamily(
  client: ArchiveSqlClient,
  request: Pick<ArchiveDeletionRequest, 'familyId' | 'targetType' | 'targetId'>,
): Promise<void> {
  if (request.targetType === 'family') {
    if (request.targetId !== request.familyId) throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', '删除目标不存在或无权访问。');
    return;
  }
  if (request.targetType === 'student') {
    const result = await client.query('select 1 from public.students where family_id = $1 and student_id = $2', [request.familyId, request.targetId]);
    if (result.rows.length === 0) throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', '删除目标不存在或无权访问。');
    return;
  }
  if (request.targetType === 'consent') {
    const result = await client.query('select 1 from public.parental_consents where family_id = $1 and consent_id = $2', [request.familyId, request.targetId]);
    if (result.rows.length === 0) throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', '删除目标不存在或无权访问。');
  }
  // document/asset：由 createDeletionJob 的 ownership resolver 解析并校验；缺 resolver 会被拒。
}

/**
 * 以当前 DB 成员关系重新授权删除请求并初始化 D-3 job。
 * - **重新读取请求行**：只接受仍为 queued/空 manifest 的行；传入的 request 仅用 ID/family 定位，字段以 DB 为准；
 * - actor 必须与 DB requested_by 一致；权限按当前成员关系重算；
 * - family/student/consent 重新校验 target 同家庭归属；document/asset 必须传 ownership resolver；
 * - 复用 deletionJobId；job now 由 Worker 提供（默认当前时间，不使用客户端可写 created_at）；
 * - 写入 requested 审计（如提供 sink）。
 */
export async function createDeletionJobFromRequest(options: {
  client: ArchiveSqlClient;
  request: ArchiveDeletionRequest;
  actor: ArchiveActor | null;
  ownership?: ArchiveOwnershipResolver;
  audit?: ArchiveAuditSink;
  now?: Date;
}): Promise<ArchiveDeletionJob> {
  const { request, actor } = options;
  const dbRequest = await readQueuedDeletionRequest(options.client, request.deletionJobId, request.familyId);
  if (!actor || actor.userId !== dbRequest.requestedBy) {
    throw new ArchiveAccessError('ARCHIVE_FORBIDDEN', '请求人当前不是有效家庭角色或身份不一致。');
  }
  await assertDeletionTargetBelongsToFamily(options.client, dbRequest);
  const now = options.now ?? new Date();
  if (Number.isNaN(now.getTime())) throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', '删除执行时间无效。');
  return createDeletionJob({
    actor,
    target: { familyId: dbRequest.familyId, targetType: dbRequest.targetType, targetId: dbRequest.targetId },
    ownership: options.ownership,
    audit: options.audit,
    deletionJobId: dbRequest.deletionJobId,
    now,
  });
}

/**
 * 以当前 DB 成员关系重新授权导出请求并初始化 D-3 job：
 * - **重新读取请求行**：只接受仍为 queued/空 payload/无 storage_key/completed_at 的行；不读 payload 授权字段；
 * - allowed 由 createExportJob 按 actor 当前 student_ids 白名单重新计算；requested=null；
 * - job now 由 Worker 提供（默认当前时间），expiresAt=now+7天——不使用客户端可写 created_at/expires_at；
 * - 复用 exportJobId；写入 requested 审计（如提供 sink）。
 */
export async function createExportJobFromRequest(options: {
  client: ArchiveSqlClient;
  request: ArchiveExportRequest;
  actor: ArchiveActor | null;
  audit?: ArchiveAuditSink;
  now?: Date;
}): Promise<ArchiveExportJob> {
  const { request, actor } = options;
  const dbRequest = await readQueuedExportRequest(options.client, request.exportJobId, request.familyId);
  if (!actor || actor.userId !== dbRequest.requestedBy) {
    throw new ArchiveAccessError('ARCHIVE_FORBIDDEN', '请求人当前不是有效家庭角色或身份不一致。');
  }
  const now = options.now ?? new Date();
  if (Number.isNaN(now.getTime())) throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', '导出执行时间无效。');
  return createExportJob({
    actor,
    familyId: dbRequest.familyId,
    audit: options.audit,
    exportJobId: dbRequest.exportJobId,
    now,
  });
}
