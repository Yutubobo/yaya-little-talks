import { isArchiveId } from './archiveContracts.ts';

/**
 * D-3 审计日志：只追加、按家庭读取；不存儿童原文/媒体/密钥。
 * 真实实现应写 `audit_logs` 表（仅受控服务角色可 INSERT，SELECT 限管理员/家长）。
 */
export const ARCHIVE_AUDIT_SCHEMA_VERSION = 1 as const;

export type ArchiveAuditActorType = 'user' | 'service' | 'system';

export interface ArchiveAuditEntry {
  auditId: string;
  schemaVersion: typeof ARCHIVE_AUDIT_SCHEMA_VERSION;
  familyId: string;
  actorUserId: string | null;
  actorType: ArchiveAuditActorType;
  action: string;
  targetType?: string;
  targetId?: string;
  metadata: Record<string, unknown>;
  createdAt: string;
}

export interface ArchiveAuditEntryInput {
  familyId: string;
  actorUserId?: string | null;
  actorType?: ArchiveAuditActorType;
  action: string;
  targetType?: string;
  targetId?: string;
  metadata?: Record<string, unknown>;
  now?: Date;
  idSuffix?: string;
}

export interface ArchiveAuditSink {
  append(entry: ArchiveAuditEntry): Promise<void>;
  list(familyId: string): Promise<ArchiveAuditEntry[]>;
}

function fnv1a(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) hash = Math.imul(hash ^ text.charCodeAt(index), 0x01000193) >>> 0;
  return hash.toString(16).padStart(8, '0');
}

export function validateArchiveAuditEntry(input: unknown): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: ['审计条目必须是对象'] };
  const entry = input as Partial<ArchiveAuditEntry>;
  if (!isArchiveId(entry.auditId)) errors.push('auditId 无效');
  if (entry.schemaVersion !== ARCHIVE_AUDIT_SCHEMA_VERSION) errors.push('schemaVersion 无效');
  if (!isArchiveId(entry.familyId)) errors.push('familyId 无效');
  if (entry.actorUserId !== null && !isArchiveId(entry.actorUserId)) errors.push('actorUserId 无效');
  if (!entry.actorType || !['user', 'service', 'system'].includes(entry.actorType)) errors.push('actorType 无效');
  if (typeof entry.action !== 'string' || !entry.action.trim() || entry.action.length > 120) errors.push('action 无效');
  if (entry.targetType !== undefined && (typeof entry.targetType !== 'string' || entry.targetType.length > 80)) errors.push('targetType 无效');
  if (entry.targetId !== undefined && (typeof entry.targetId !== 'string' || entry.targetId.length > 160)) errors.push('targetId 无效');
  if (!entry.metadata || typeof entry.metadata !== 'object' || Array.isArray(entry.metadata)) errors.push('metadata 必须是对象');
  else {
    try {
      if (JSON.stringify(entry.metadata).length > 16_000) errors.push('metadata 过大');
    } catch {
      errors.push('metadata 无法序列化');
    }
  }
  if (typeof entry.createdAt !== 'string' || Number.isNaN(Date.parse(entry.createdAt))) errors.push('createdAt 无效');
  return { ok: errors.length === 0, errors };
}

export function buildAuditEntry(input: ArchiveAuditEntryInput): ArchiveAuditEntry {
  const now = input.now ?? new Date();
  if (Number.isNaN(now.getTime())) throw new Error('审计时间无效');
  const metadata = input.metadata ?? {};
  const suffix = input.idSuffix ?? fnv1a(JSON.stringify({ action: input.action, targetType: input.targetType, targetId: input.targetId, metadata }));
  // 随机 nonce 防止同一 now/同一动作的重试（例如失败后立即重试）撞上只追加审计的 auditId。
  const nonce = Math.random().toString(36).slice(2, 8).padEnd(6, '0');
  return {
    auditId: `audit-${now.getTime().toString(36)}-${suffix}-${nonce}`,
    schemaVersion: ARCHIVE_AUDIT_SCHEMA_VERSION,
    familyId: input.familyId,
    actorUserId: input.actorUserId ?? null,
    actorType: input.actorType ?? 'user',
    action: input.action,
    ...(input.targetType ? { targetType: input.targetType } : {}),
    ...(input.targetId ? { targetId: input.targetId } : {}),
    metadata,
    createdAt: now.toISOString(),
  };
}

export async function appendAuditEntry(sink: ArchiveAuditSink, entry: ArchiveAuditEntry): Promise<void> {
  const validation = validateArchiveAuditEntry(entry);
  if (!validation.ok) throw new Error(`审计条目无效：${validation.errors[0]}`);
  await sink.append(entry);
}

/** 内存审计 sink（测试/本地模拟）：只追加，重复 auditId 拒绝，list 返回副本。 */
export class MemoryArchiveAuditSink implements ArchiveAuditSink {
  private readonly entries: ArchiveAuditEntry[] = [];
  private readonly ids = new Set<string>();

  async append(entry: ArchiveAuditEntry): Promise<void> {
    const validation = validateArchiveAuditEntry(entry);
    if (!validation.ok) throw new Error(`审计条目无效：${validation.errors[0]}`);
    if (this.ids.has(entry.auditId)) throw new Error('审计条目重复（只追加，不允许覆盖）');
    this.ids.add(entry.auditId);
    this.entries.push(structuredClone(entry));
  }

  async list(familyId: string): Promise<ArchiveAuditEntry[]> {
    return this.entries.filter((entry) => entry.familyId === familyId).map((entry) => structuredClone(entry));
  }
}
