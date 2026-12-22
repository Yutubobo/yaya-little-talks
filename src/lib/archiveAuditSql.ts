import {
  validateArchiveAuditEntry,
  type ArchiveAuditEntry,
  type ArchiveAuditSink,
} from './archiveAudit.ts';
import type { ArchiveSqlClient } from './archiveOwnershipSql.ts';

/**
 * D-4d：把只追加审计写入 `public.audit_logs`（D-1 Schema）。
 * 注意：0001 RLS 不给普通家庭角色 INSERT 策略；必须由受控服务/维护角色（BYPASSRLS 或
 * SECURITY DEFINER 审计函数）执行。本适配器不含认证；调用方必须提供可信 worker 连接。
 */

interface AuditRow {
  [key: string]: unknown;
  audit_id: string;
  family_id: string;
  actor_user_id: string | null;
  actor_type: string;
  action: string;
  target_type: string | null;
  target_id: string | null;
  metadata: unknown;
  created_at: unknown;
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
  }
  return String(value);
}

function parseMetadata(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>;
  if (typeof value === 'string') {
    try {
      const parsed: unknown = JSON.parse(value);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch {
      // fall through
    }
  }
  return {};
}

export function mapAuditRow(row: AuditRow): ArchiveAuditEntry {
  const entry: ArchiveAuditEntry = {
    auditId: row.audit_id,
    schemaVersion: 1,
    familyId: row.family_id,
    actorUserId: row.actor_user_id,
    actorType: row.actor_type as ArchiveAuditEntry['actorType'],
    action: row.action,
    ...(row.target_type !== null && row.target_type !== undefined ? { targetType: row.target_type } : {}),
    ...(row.target_id !== null && row.target_id !== undefined ? { targetId: row.target_id } : {}),
    metadata: parseMetadata(row.metadata),
    createdAt: toIso(row.created_at),
  };
  return entry;
}

const SELECT_COLUMNS = 'audit_id, family_id, actor_user_id, actor_type, action, target_type, target_id, metadata, created_at';

/**
 * SQL 审计 sink。append/list 都直接读写 audit_logs；由调用方的事务/连接控制权限。
 * append 前校验条目；audit_id 重复由主键拒绝（只追加，不覆盖）。
 */
export function createSqlArchiveAuditSink(client: ArchiveSqlClient): ArchiveAuditSink {
  return {
    async append(entry) {
      const validation = validateArchiveAuditEntry(entry);
      if (!validation.ok) throw new Error(`审计条目无效：${validation.errors[0]}`);
      await client.query(
        `insert into public.audit_logs
           (audit_id, family_id, actor_user_id, actor_type, action, target_type, target_id, metadata, created_at)
         values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
        [
          entry.auditId, entry.familyId, entry.actorUserId, entry.actorType, entry.action,
          entry.targetType ?? null, entry.targetId ?? null, JSON.stringify(entry.metadata), entry.createdAt,
        ],
      );
    },
    async list(familyId) {
      const result = await client.query<AuditRow>(
        `select ${SELECT_COLUMNS} from public.audit_logs where family_id = $1 order by created_at asc, audit_id asc`,
        [familyId],
      );
      return result.rows.map(mapAuditRow);
    },
  };
}
