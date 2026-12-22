import {
  ArchiveAccessError,
  actorCan,
  isArchiveId,
  roleAllows,
  type ArchiveActor,
  type ArchiveMembership,
} from './archiveContracts.ts';
import {
  appendAuditEntry,
  buildAuditEntry,
  type ArchiveAuditEntry,
  type ArchiveAuditSink,
} from './archiveAudit.ts';

/**
 * D-3 家庭/学生档案导出编排（纯逻辑 + 注入适配器；无真实对象存储/API）：
 * - admin/parent 才能导出；受限 parent 只能导出 student_ids 白名单内学生；
 * - payload 只含目标 familyId 的数据；递归检查不允许出现其他 familyId；
 * - 生成 checksum/bytes/expiry；仅写入成功且校验通过才 completed；审计不含原始数据。
 */

export interface ArchiveExportSource {
  listStudentIds(familyId: string): Promise<string[]>;
  collectFamily(familyId: string): Promise<Record<string, unknown>>;
  collectStudent(familyId: string, studentId: string): Promise<Record<string, unknown>>;
}

export interface ArchiveExportWriter {
  put(key: string, body: string): Promise<{ bytes?: number }>;
}

export type ArchiveExportJobStatus = 'queued' | 'running' | 'failed' | 'completed';

export interface ArchiveExportManifest {
  bytes: number;
  checksum: string;
  studentCount: number;
  familyDataKeys: string[];
  expiresAt: string;
}

export interface ArchiveExportJob {
  exportJobId: string;
  familyId: string;
  requestedBy: string;
  status: ArchiveExportJobStatus;
  format: 'json';
  /** null 表示“所有当前允许的学生”；非 null 为调用方明确选择的学生。 */
  requestedStudentIds: string[] | null;
  /** null 表示 actor 可导出家庭内全部学生；否则为白名单。 */
  allowedStudentIds: string[] | null;
  createdAt: string;
  expiresAt: string;
  storageKey?: string;
  manifest?: ArchiveExportManifest;
  completedAt?: string;
  failureReason?: string;
}

function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
  return `fnv1a-${hash.toString(16).padStart(8, '0')}`;
}

function validMemberships(actor: ArchiveActor, familyId: string): ArchiveMembership[] {
  return actor.memberships.filter((membership) => membership && membership.familyId === familyId
    && ['family_admin', 'parent', 'member', 'child', 'service'].includes(membership.role)
    && (membership.studentIds === undefined || (Array.isArray(membership.studentIds) && membership.studentIds.every((id) => isArchiveId(id)))));
}

/** 返回 null=可导出全部学生；数组=只能导出这些学生；null 同时用于无权限时由 actorCan 先拒绝。 */
export function allowedExportStudentIds(actor: ArchiveActor, familyId: string): { all: boolean; ids: string[] } | null {
  if (!actor || !isArchiveId(actor.userId) || !Array.isArray(actor.memberships)) return null;
  const memberships = validMemberships(actor, familyId);
  const eligible = memberships.filter((membership) => roleAllows(membership.role, 'export'));
  if (eligible.length === 0) return null;
  if (eligible.some((membership) => !Array.isArray(membership.studentIds) || membership.studentIds.length === 0)) {
    return { all: true, ids: [] };
  }
  return { all: false, ids: [...new Set(eligible.flatMap((membership) => membership.studentIds || []))].sort() };
}

function scanForeignFamily(value: unknown, familyId: string, path = 'payload'): string | null {
  if (value === null || value === undefined || typeof value !== 'object') return null;
  if (Array.isArray(value)) {
    for (let index = 0; index < value.length; index += 1) {
      const found = scanForeignFamily(value[index], familyId, `${path}[${index}]`);
      if (found) return found;
    }
    return null;
  }
  const record = value as Record<string, unknown>;
  for (const [key, child] of Object.entries(record)) {
    if ((key === 'familyId' || key === 'family_id') && typeof child === 'string' && child !== familyId) {
      return `${path}.${key}`;
    }
    const found = scanForeignFamily(child, familyId, `${path}.${key}`);
    if (found) return found;
  }
  return null;
}

export async function createExportJob(options: {
  actor: ArchiveActor;
  familyId: string;
  studentIds?: string[];
  /** Worker 从 SQL 请求行初始化时复用请求 ID（必须 isArchiveId；仅受控调用方传）。 */
  exportJobId?: string;
  now?: Date;
  expiresInDays?: number;
  audit?: ArchiveAuditSink;
}): Promise<ArchiveExportJob> {
  const { actor, familyId } = options;
  if (!isArchiveId(familyId)) throw new ArchiveAccessError('ARCHIVE_INVALID_SCOPE', '导出家庭 ID 无效。');
  if (!actorCan(actor, { familyId }, 'export')) throw new ArchiveAccessError('ARCHIVE_FORBIDDEN', '当前身份无权导出家庭档案。');
  const allowed = allowedExportStudentIds(actor, familyId);
  if (!allowed) throw new ArchiveAccessError('ARCHIVE_FORBIDDEN', '当前身份无权导出家庭档案。');
  const now = options.now ?? new Date();
  if (Number.isNaN(now.getTime())) throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', '导出时间无效。');
  const days = Number.isInteger(options.expiresInDays) && (options.expiresInDays as number) >= 1 && (options.expiresInDays as number) <= 90
    ? options.expiresInDays as number
    : 7;
  let requested: string[] | null = null;
  if (options.studentIds !== undefined) {
    if (!Array.isArray(options.studentIds) || options.studentIds.some((id) => !isArchiveId(id))) {
      throw new ArchiveAccessError('ARCHIVE_INVALID_SCOPE', '导出学生 ID 列表无效。');
    }
    requested = [...new Set(options.studentIds)].sort();
    if (!allowed.all && requested.some((id) => !allowed.ids.includes(id))) {
      throw new ArchiveAccessError('ARCHIVE_FORBIDDEN', '导出学生超出当前身份的 student_ids 白名单。');
    }
  }
  if (options.exportJobId !== undefined && !isArchiveId(options.exportJobId)) {
    throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', 'exportJobId 无效。');
  }
  const exportJobId = options.exportJobId ?? `exp-${fnv1a(`${familyId}|${actor.userId}|${requested === null ? '*' : requested.join(',')}|${now.getTime()}`)}`;
  const expiresAt = new Date(now.getTime() + days * 86_400_000).toISOString();
  const job: ArchiveExportJob = {
    exportJobId,
    familyId,
    requestedBy: actor.userId,
    status: 'queued',
    format: 'json',
    requestedStudentIds: requested,
    allowedStudentIds: allowed.all ? null : allowed.ids,
    createdAt: now.toISOString(),
    expiresAt,
  };
  if (options.audit) {
    await appendAuditEntry(options.audit, buildAuditEntry({
      familyId,
      actorUserId: actor.userId,
      actorType: 'user',
      action: 'archive.export.requested',
      targetType: 'family',
      targetId: familyId,
      metadata: { exportJobId, requestedStudentCount: requested?.length ?? null, expiresAt },
      now,
      idSuffix: `expreq-${exportJobId.slice(-8)}`,
    }));
  }
  return job;
}

export interface ExecuteExportOptions {
  source: ArchiveExportSource;
  writer: ArchiveExportWriter;
  audit?: ArchiveAuditSink;
  now?: Date;
}

export interface ExecuteExportResult {
  job: ArchiveExportJob;
  auditEntries: ArchiveAuditEntry[];
}

export async function executeExportJob(job: ArchiveExportJob, options: ExecuteExportOptions): Promise<ExecuteExportResult> {
  if (job.status === 'completed') return { job: structuredClone(job), auditEntries: [] };
  if (!['queued', 'running', 'failed'].includes(job.status)) throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', `导出任务状态不可执行：${job.status}`);
  if (!isArchiveId(job.familyId)) throw new ArchiveAccessError('ARCHIVE_INVALID_SCOPE', '导出任务家庭 ID 无效。');
  const now = options.now ?? new Date();
  if (Number.isNaN(now.getTime())) throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', '导出执行时间无效。');
  const next: ArchiveExportJob = structuredClone(job);
  next.status = 'running';
  delete next.failureReason;
  delete next.completedAt;
  const auditEntries: ArchiveAuditEntry[] = [];
  const audit = async (action: string, metadata: Record<string, unknown>): Promise<void> => {
    if (!options.audit) return;
    const entry = buildAuditEntry({
      familyId: next.familyId,
      actorUserId: next.requestedBy,
      actorType: 'user',
      action,
      targetType: 'family',
      targetId: next.familyId,
      metadata: { exportJobId: next.exportJobId, ...metadata },
      now,
      idSuffix: `${action.replace(/[^a-z]/gi, '').slice(0, 10)}-${next.exportJobId.slice(-8)}-${now.getTime().toString(36)}`,
    });
    await appendAuditEntry(options.audit, entry);
    auditEntries.push(entry);
  };
  const fail = async (reason: string, metadata: Record<string, unknown> = {}): Promise<ExecuteExportResult> => {
    next.status = 'failed';
    next.failureReason = reason.slice(0, 500);
    await audit('archive.export.failed', { reason: reason.slice(0, 200), ...metadata });
    return { job: structuredClone(next), auditEntries };
  };

  try {
    const expiryMs = Date.parse(next.expiresAt);
    if (!Number.isFinite(expiryMs) || expiryMs <= now.getTime()) return fail('导出任务已过期或过期时间无效');
    const sourceStudents = await options.source.listStudentIds(next.familyId);
    if (sourceStudents.some((id) => !isArchiveId(id))) return fail('导出源列出了无效学生 ID');
    if (next.allowedStudentIds !== null && next.allowedStudentIds.some((id) => !sourceStudents.includes(id))) {
      return fail('导出任务白名单包含导出源中不存在的学生');
    }
    const allowedList = next.allowedStudentIds === null ? [...new Set(sourceStudents)].sort() : next.allowedStudentIds;
    let selected: string[];
    if (next.requestedStudentIds !== null) {
      if (next.requestedStudentIds.some((id) => !allowedList.includes(id))) return fail('导出范围校验失败：包含不允许的学生');
      selected = next.requestedStudentIds;
    } else selected = allowedList;

    const familyData = await options.source.collectFamily(next.familyId);
    const students = [];
    for (const studentId of selected) {
      const data = await options.source.collectStudent(next.familyId, studentId);
      students.push({ studentId, data });
    }
    const exportedAt = new Date(now.getTime()).toISOString();
    const payload = {
      schemaVersion: 1,
      exportedAt,
      familyId: next.familyId,
      requestedBy: next.requestedBy,
      familyData,
      students,
      scope: { requestedStudentIds: next.requestedStudentIds, allowedStudentIds: next.allowedStudentIds, expiresAt: next.expiresAt },
    };
    const foreign = scanForeignFamily(payload, next.familyId);
    if (foreign) return fail('导出范围校验失败：导出数据包含其他家庭引用');
    const body = JSON.stringify(payload);
    const bytes = new TextEncoder().encode(body).byteLength;
    const checksum = fnv1a(body);
    const storageKey = `exports/${next.familyId}/${next.exportJobId}.json`;
    const written = await options.writer.put(storageKey, body);
    if (written && written.bytes !== undefined && (!Number.isFinite(written.bytes) || written.bytes !== bytes)) {
      return fail('导出写入校验失败：写入字节数与正文不一致');
    }
    const writtenBytes = bytes;
    next.storageKey = storageKey;
    next.manifest = { bytes: writtenBytes, checksum, studentCount: selected.length, familyDataKeys: Object.keys(familyData).sort(), expiresAt: next.expiresAt };
    next.status = 'completed';
    next.completedAt = now.toISOString();
    await audit('archive.export.completed', { bytes: writtenBytes, checksum, studentCount: selected.length, storageKey, expiresAt: next.expiresAt });
    return { job: structuredClone(next), auditEntries };
  } catch {
    // 源/写入器错误可能包含正文或对象 key；审计与 failureReason 只留安全摘要。
    return fail('导出失败（源或写入器异常）', { errorCode: 'export_source_or_writer_failed' });
  }
}
