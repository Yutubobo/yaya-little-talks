import { ArchiveAccessError, isArchiveId } from './archiveContracts.ts';
import type {
  ArchiveOwnershipResolver,
  ArchiveResourceOwnership,
} from './archiveOwnership.ts';

/**
 * D-4b：SQL 归属解析器（配合 docs/backend/0003_archive_ownership.sql 的可选 student_id 列）。
 * 不import任何数据库驱动：接受最小 query 接口（PGlite/pg 结构兼容，测试用 PGlite）。
 * 仍无真实 API/Worker/部署；调用方必须使用受控 DB 角色/连接并应用 0003 迁移。
 */

export interface ArchiveSqlClient {
  query<T extends Record<string, unknown> = Record<string, unknown>>(
    text: string,
    params?: unknown[],
  ): Promise<{ rows: T[] }>;
}

interface OwnershipRow {
  [key: string]: unknown;
  family_id: string;
  student_id: string | null;
}

/**
 * 读取 document/asset 的真实 student_id 归属：
 * - 仅同 family + 未删除（status <> 'deleted' 且 deleted_at is null）的行可见/可删除；
 * - student_id NULL = 家庭级资源；
 * - 行不存在/已删除/已软删/返回 family 不一致 → null（删除编排会当作目标不存在/无权限）；
 * - 非法归属值 → ARCHIVE_INVALID_EVENT（不把坏数据当家庭级资源）。
 */
export function createSqlArchiveOwnershipResolver(client: ArchiveSqlClient): ArchiveOwnershipResolver {
  return {
    async resolve(target): Promise<ArchiveResourceOwnership | null> {
      if (!target || !isArchiveId(target.familyId) || !isArchiveId(target.targetId)
        || !['document', 'asset'].includes(target.targetType)) return null;
      const rows = target.targetType === 'document'
        ? (await client.query<OwnershipRow>(
          `select family_id, student_id
             from public.textbook_documents
            where family_id = $1 and document_id = $2
              and status <> 'deleted' and deleted_at is null`,
          [target.familyId, target.targetId],
        )).rows
        : (await client.query<OwnershipRow>(
          `select family_id, student_id
             from public.content_assets
            where family_id = $1 and asset_id = $2
              and status <> 'deleted' and deleted_at is null`,
          [target.familyId, target.targetId],
        )).rows;
      const row = rows[0];
      if (!row || row.family_id !== target.familyId) return null;
      const raw = row.student_id as unknown;
      if (raw === null) {
        return { familyId: target.familyId, targetType: target.targetType, targetId: target.targetId, studentId: null };
      }
      if (typeof raw !== 'string' || !isArchiveId(raw)) {
        throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', '删除目标的归属记录无效。');
      }
      return { familyId: target.familyId, targetType: target.targetType, targetId: target.targetId, studentId: raw };
    },
  };
}
