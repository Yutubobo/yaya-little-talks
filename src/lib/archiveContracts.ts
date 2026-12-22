/**
 * Phase D-1 云档案契约：身份/家庭/学生作用域、能力矩阵、学习事件信封与同步游标。
 * 纯类型/纯函数，不连接数据库、不存凭据、不发起网络；服务端实现仍待外部账号与部署。
 */

export const ARCHIVE_SCHEMA_VERSION = 1 as const;
/** 契约层预留 PostgreSQL jsonb 文本膨胀余量；数据库硬限 octet_length(payload::text) <= 30000。 */
export const MAX_ARCHIVE_PAYLOAD_BYTES = 20_000;

export type ArchiveRole = 'family_admin' | 'parent' | 'member' | 'child' | 'service';
export type ArchiveCapability = 'read' | 'write' | 'write_learning' | 'export' | 'delete' | 'manage_consent' | 'manage_members';

export interface ArchiveMembership {
  familyId: string;
  role: ArchiveRole;
  /** 可选：成员只能访问这些学生；缺省表示该角色可访问家庭内所有学生。 */
  studentIds?: string[];
}

/** 由已验证会话得到的服务端身份，不信任客户端传入 familyId/studentId 决定权限。 */
export interface ArchiveActor {
  userId: string;
  memberships: readonly ArchiveMembership[];
}

export interface ArchiveScope {
  familyId: string;
  /** 家庭级实体（课程库、教材）可省略；学生级实体必须提供。 */
  studentId?: string;
}

export const LOCAL_ARCHIVE_SCOPE: Readonly<{ familyId: string; studentId: string }> = {
  familyId: 'local-family',
  studentId: 'local-student',
};

export type ArchiveErrorCode =
  | 'ARCHIVE_FORBIDDEN'
  | 'ARCHIVE_INVALID_SCOPE'
  | 'ARCHIVE_INVALID_EVENT'
  | 'ARCHIVE_LOCAL_SCOPE_ONLY'
  | 'ARCHIVE_STORAGE_WRITE_FAILED'
  | 'ARCHIVE_SYNC_DISABLED'
  | 'ARCHIVE_SYNC_UNAVAILABLE'
  | 'ARCHIVE_SYNC_INVALID_RESPONSE';

export class ArchiveAccessError extends Error {
  readonly code: ArchiveErrorCode;

  constructor(code: ArchiveErrorCode, message: string) {
    super(message);
    this.name = 'ArchiveAccessError';
    this.code = code;
  }
}

const ARCHIVE_ID = /^[A-Za-z0-9][A-Za-z0-9._:@-]{0,127}$/;

export function isArchiveId(value: unknown): value is string {
  return typeof value === 'string' && ARCHIVE_ID.test(value);
}

export function validateArchiveScope(scope: unknown): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) return { ok: false, errors: ['scope 必须是对象'] };
  const value = scope as Partial<ArchiveScope>;
  if (!isArchiveId(value.familyId)) errors.push('familyId 无效');
  if (value.studentId !== undefined && !isArchiveId(value.studentId)) errors.push('studentId 无效');
  return { ok: errors.length === 0, errors };
}

/** 角色能力矩阵（服务端最终以数据库 RLS/中间件再校验；此函数用于客户端预检与服务端业务层）： */
export function roleAllows(role: ArchiveRole, capability: ArchiveCapability): boolean {
  switch (role) {
    case 'family_admin':
      return true;
    case 'parent':
      // 可管理教学/教材/同意/导出/发起删除，但家庭资料与成员变更仅 family_admin（见 RLS）。
      return capability !== 'manage_members';
    case 'member':
      return capability === 'read';
    case 'child':
      // 儿童端只能追加自己的学习事件，不能改课程/同意/档案结构。
      return capability === 'read' || capability === 'write_learning';
    case 'service':
      return true;
    default:
      return false;
  }
}

/**
 * 有效权限 = 已验证 userId 的 membership ∩ 作用域 ∩ 可选 studentIds 白名单 ∩ 角色能力。
 * 家庭数据查询必须带 familyId；学生级数据建议同时带 studentId（数据库另有 RLS 第二道防线）。
 */
export function actorCan(actor: ArchiveActor | null | undefined, scope: ArchiveScope, capability: ArchiveCapability): boolean {
  if (!actor || !isArchiveId(actor.userId) || !Array.isArray(actor.memberships)) return false;
  if (!validateArchiveScope(scope).ok) return false;
  const validMemberships = actor.memberships.filter((membership) => (
    membership
    && isArchiveId(membership.familyId)
    && ['family_admin', 'parent', 'member', 'child', 'service'].includes(membership.role)
    && (membership.studentIds === undefined
      || (Array.isArray(membership.studentIds) && membership.studentIds.every((id: string) => isArchiveId(id))))
  ));
  const memberships = validMemberships.filter((membership) => membership.familyId === scope.familyId);
  if (memberships.length === 0) return false;
  return memberships.some((membership) => {
    if (!roleAllows(membership.role, capability)) return false;
    if (membership.role === 'child') {
      // child 必须显式限定学生；空白名单或非数组都不授予任何学生数据访问。
      if (scope.studentId) {
        return Array.isArray(membership.studentIds)
          && membership.studentIds.length > 0
          && membership.studentIds.includes(scope.studentId);
      }
      return capability === 'read';
    }
    if (scope.studentId && Array.isArray(membership.studentIds) && membership.studentIds.length > 0) {
      return membership.studentIds.includes(scope.studentId);
    }
    return true;
  });
}

export function assertArchiveAccess(actor: ArchiveActor | null | undefined, scope: ArchiveScope, capability: ArchiveCapability): void {
  if (!validateArchiveScope(scope).ok) {
    throw new ArchiveAccessError('ARCHIVE_INVALID_SCOPE', '档案作用域无效（familyId/studentId 格式错误）。');
  }
  if (!actorCan(actor, scope, capability)) {
    throw new ArchiveAccessError('ARCHIVE_FORBIDDEN', `当前身份无权执行档案操作：${capability}。`);
  }
}

/** 已验证 actor 在家庭内的有效角色（忽略畸形/非该家庭成员）。 */
export function actorRolesInFamily(actor: ArchiveActor | null | undefined, familyId: string): ArchiveRole[] {
  if (!actor || !isArchiveId(actor.userId) || !Array.isArray(actor.memberships) || !isArchiveId(familyId)) return [];
  return actor.memberships
    .filter((membership) => membership && membership.familyId === familyId
      && ['family_admin', 'parent', 'member', 'child', 'service'].includes(membership.role)
      && (membership.studentIds === undefined
        || (Array.isArray(membership.studentIds) && membership.studentIds.every((id: string) => isArchiveId(id)))))
    .map((membership) => membership.role);
}

/** 追加型学习事实事件：eventId 是幂等键；occurredAt 为客户端发生时间，receivedAt/server_seq 由服务端填。 */
export interface ArchiveLearningEvent {
  eventId: string;
  familyId: string;
  studentId: string;
  deviceId?: string;
  kind: string;
  occurredAt: string;
  schemaVersion: number;
  /** 结构化事实/摘要；不得包含儿童原始音视频或完整对话。 */
  payload: Record<string, unknown>;
}

export function archiveEventKey(event: Pick<ArchiveLearningEvent, 'familyId' | 'studentId' | 'eventId'>): string {
  return `${event.familyId}|${event.studentId}|${event.eventId}`;
}

export function validateArchiveLearningEvent(input: unknown): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: ['事件必须是对象'] };
  const event = input as Partial<ArchiveLearningEvent>;
  if (!isArchiveId(event.eventId)) errors.push('eventId 无效');
  if (!isArchiveId(event.familyId)) errors.push('familyId 无效');
  if (!isArchiveId(event.studentId)) errors.push('studentId 无效');
  if (event.deviceId !== undefined && !isArchiveId(event.deviceId)) errors.push('deviceId 无效');
  if (typeof event.kind !== 'string' || !event.kind.trim() || event.kind.length > 80) errors.push('kind 无效');
  if (typeof event.occurredAt !== 'string' || Number.isNaN(Date.parse(event.occurredAt))) errors.push('occurredAt 无效');
  if (!Number.isInteger(event.schemaVersion) || (event.schemaVersion as number) < 1) errors.push('schemaVersion 无效');
  if (!event.payload || typeof event.payload !== 'object' || Array.isArray(event.payload)) errors.push('payload 必须是对象');
  else {
    try {
      const serialized = JSON.stringify(event.payload);
      if (new TextEncoder().encode(serialized).byteLength > MAX_ARCHIVE_PAYLOAD_BYTES) {
        errors.push(`payload 过大（序列化 UTF-8 超过 ${MAX_ARCHIVE_PAYLOAD_BYTES} 字节）`);
      }
    } catch {
      errors.push('payload 无法序列化（可能包含循环引用或 BigInt）');
    }
  }
  return { ok: errors.length === 0, errors };
}

export interface SyncCursor {
  familyId: string;
  studentId: string;
  deviceId: string;
  /** 已确认的最大服务端单调序号；服务端分配，客户端只读。 */
  lastServerSeq: number;
  updatedAt: string;
}

export function validateSyncCursor(input: unknown): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: ['SyncCursor 必须是对象'] };
  const cursor = input as Partial<SyncCursor>;
  if (!isArchiveId(cursor.familyId)) errors.push('familyId 无效');
  if (!isArchiveId(cursor.studentId)) errors.push('studentId 无效');
  if (!isArchiveId(cursor.deviceId)) errors.push('deviceId 无效');
  if (!Number.isSafeInteger(cursor.lastServerSeq) || (cursor.lastServerSeq as number) < 0) errors.push('lastServerSeq 无效');
  if (typeof cursor.updatedAt !== 'string' || Number.isNaN(Date.parse(cursor.updatedAt))) errors.push('updatedAt 无效');
  return { ok: errors.length === 0, errors };
}

export interface SyncOutboxItem {
  localId: string;
  event: ArchiveLearningEvent;
  attempts: number;
  createdAt: string;
  nextAttemptAt?: string;
  lastError?: string;
}

export interface SyncBatchRequest {
  deviceId: string;
  events: ArchiveLearningEvent[];
}

export interface SyncBatchResponse {
  acceptedEventIds: string[];
  /** 服务端此前已按 eventId 幂等接收的事件；客户端可移出 outbox，不重复计数。 */
  duplicateEventIds: string[];
  cursor: number;
  serverTime: string;
}

export function validateSyncOutboxItem(input: unknown): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (!input || typeof input !== 'object' || Array.isArray(input)) return { ok: false, errors: ['outbox item 必须是对象'] };
  const item = input as Partial<SyncOutboxItem>;
  if (!isArchiveId(item.localId)) errors.push('localId 无效');
  const eventResult = validateArchiveLearningEvent(item.event);
  errors.push(...eventResult.errors);
  if (!Number.isInteger(item.attempts) || (item.attempts as number) < 0) errors.push('attempts 无效');
  if (typeof item.createdAt !== 'string' || Number.isNaN(Date.parse(item.createdAt))) errors.push('createdAt 无效');
  if (item.nextAttemptAt !== undefined && (typeof item.nextAttemptAt !== 'string' || Number.isNaN(Date.parse(item.nextAttemptAt)))) errors.push('nextAttemptAt 无效');
  if (item.lastError !== undefined && (typeof item.lastError !== 'string' || item.lastError.length > 500)) errors.push('lastError 无效');
  return { ok: errors.length === 0, errors };
}
