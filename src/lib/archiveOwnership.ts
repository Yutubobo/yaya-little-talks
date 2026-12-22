import { ArchiveAccessError, isArchiveId } from './archiveContracts.ts';

/**
 * D-4a：document/asset 删除目标的**服务端归属解析**（防止受限 parent 自报 studentId 绕过白名单）。
 * 纯接口 + 内存测试实现；真实 DB 适配器（按 targetId 查所属 family/student）尚未接入。
 * 生产 API/Worker 必须用服务端记录构造所有权，不能信任请求体自报。
 */

export type ArchiveOwnedTargetType = 'document' | 'asset';

export interface ArchiveOwnedTargetRef {
  familyId: string;
  targetType: ArchiveOwnedTargetType;
  targetId: string;
}

export interface ArchiveResourceOwnership extends ArchiveOwnedTargetRef {
  /** null = 家庭级资源（无单一学生归属），仅 admin/service 可删除。 */
  studentId: string | null;
}

export interface ArchiveOwnershipResolver {
  resolve(target: ArchiveOwnedTargetRef): Promise<ArchiveResourceOwnership | null>;
}

/** 内存归属表（测试/本地模拟）；键为 familyId|targetType|targetId，重复记录拒绝。 */
export function createMemoryArchiveOwnershipResolver(records: readonly ArchiveResourceOwnership[]): ArchiveOwnershipResolver {
  const map = new Map<string, ArchiveResourceOwnership>();
  for (const record of records) {
    if (!record || !isArchiveId(record.familyId) || !isArchiveId(record.targetId)
      || !['document', 'asset'].includes(record.targetType)
      || (record.studentId !== null && !isArchiveId(record.studentId))) {
      throw new ArchiveAccessError('ARCHIVE_INVALID_SCOPE', '归属记录无效（familyId/targetType/targetId/studentId）。');
    }
    const key = `${record.familyId}|${record.targetType}|${record.targetId}`;
    if (map.has(key)) throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', `归属记录重复：${key}`);
    map.set(key, { ...record });
  }
  return {
    async resolve(target) {
      if (!target || !isArchiveId(target.familyId) || !isArchiveId(target.targetId)
        || !['document', 'asset'].includes(target.targetType)) return null;
      const found = map.get(`${target.familyId}|${target.targetType}|${target.targetId}`);
      return found ? { ...found } : null;
    },
  };
}

/** 解析并校验归属；失败统一返回“不存在或归属无效/无权访问”，避免对受限身份泄露资源存在性。 */
export async function resolveOwnedDeletionTarget(
  resolver: ArchiveOwnershipResolver | undefined,
  target: ArchiveOwnedTargetRef & { studentId?: string },
): Promise<ArchiveResourceOwnership> {
  if (!resolver) {
    throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', 'document/asset 删除需要服务端归属解析器（不能信任客户端自报 studentId）。');
  }
  const ownership = await resolver.resolve({ familyId: target.familyId, targetType: target.targetType, targetId: target.targetId });
  if (!ownership || ownership.familyId !== target.familyId || ownership.targetType !== target.targetType || ownership.targetId !== target.targetId) {
    throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', '删除目标不存在或无权访问。');
  }
  if (ownership.studentId !== null && !isArchiveId(ownership.studentId)) {
    // 自定义 resolver 返回 undefined/缺字段时不能把 undefined 当成“无学生归属”而放宽给 parent。
    throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', '删除目标不存在或无权访问。');
  }
  if (target.studentId !== undefined && target.studentId !== ownership.studentId) {
    throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', '删除目标不存在或无权访问。');
  }
  return ownership;
}
