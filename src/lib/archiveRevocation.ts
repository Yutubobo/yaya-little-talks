import {
  ArchiveAccessError,
  actorCan,
  actorRolesInFamily,
  isArchiveId,
  type ArchiveActor,
} from './archiveContracts.ts';
import {
  appendAuditEntry,
  buildAuditEntry,
  type ArchiveAuditEntry,
  type ArchiveAuditSink,
} from './archiveAudit.ts';
import {
  createDeletionJob,
  executeDeletionJob,
  type ArchiveDeletionAdapters,
  type ArchiveDeletionJob,
  type ArchiveDeletionTarget,
} from './archiveDeletion.ts';
import type { ArchiveOwnershipResolver } from './archiveOwnership.ts';

/**
 * D-3 同意撤销：家长/管理员撤销 consent → 记录 revokedAt → 触发 follow-up 删除任务
 * （由 ConsentStore 给出待清理的 asset/document/student targets），并写审计。
 * 只有授权 actor 可撤销；家庭级同意仅 family_admin；学生级同意受 student_ids 白名单限制。
 */

export interface ArchiveConsentRecord {
  consentId: string;
  familyId: string;
  studentId: string | null;
  userId: string;
  consentType: 'terms' | 'privacy' | 'media' | 'model' | 'research';
  policyVersion: string;
  granted: boolean;
  grantedAt?: string | null;
  revokedAt?: string | null;
}

export interface ArchiveConsentStore {
  getConsent(familyId: string, consentId: string): Promise<ArchiveConsentRecord | null>;
  revokeConsent(input: {
    familyId: string;
    consentId: string;
    revokedBy: string;
    revokedAt: string;
  }): Promise<{ consent: ArchiveConsentRecord; deletionTargets: ArchiveDeletionTarget[] }>;
}

export interface ArchiveRevocationResult {
  consent: ArchiveConsentRecord;
  deletionJobs: ArchiveDeletionJob[];
  auditEntries: ArchiveAuditEntry[];
  errors: Array<{ target: ArchiveDeletionTarget; message: string }>;
  alreadyRevoked: boolean;
}

export async function revokeConsentAndPurge(options: {
  actor: ArchiveActor;
  familyId: string;
  consentId: string;
  consentStore: ArchiveConsentStore;
  deletionAdapters: ArchiveDeletionAdapters;
  /** document/asset follow-up 删除必填：服务端归属解析器。 */
  ownership?: ArchiveOwnershipResolver;
  audit?: ArchiveAuditSink;
  now?: Date;
}): Promise<ArchiveRevocationResult> {
  const { actor, familyId, consentId, consentStore } = options;
  if (!isArchiveId(familyId) || !isArchiveId(consentId)) {
    throw new ArchiveAccessError('ARCHIVE_INVALID_SCOPE', '撤销同意的 familyId/consentId 无效。');
  }
  const now = options.now ?? new Date();
  if (Number.isNaN(now.getTime())) throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', '撤销时间无效。');
  // 先做家庭级资格校验再读记录：非成员/无 manage_consent 者不能通过 FORBIDDEN vs INVALID_EVENT 区分 consent 是否存在。
  if (!actorCan(actor, { familyId }, 'manage_consent')) {
    throw new ArchiveAccessError('ARCHIVE_FORBIDDEN', '当前身份无权撤销该家庭的同意。');
  }
  const existing = await consentStore.getConsent(familyId, consentId);
  if (!existing || existing.familyId !== familyId || existing.consentId !== consentId) {
    throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', '同意记录不存在。');
  }
  if (existing.studentId) {
    if (!actorCan(actor, { familyId, studentId: existing.studentId }, 'manage_consent')) {
      // 对受限家长：白名单外已存在记录与不存在记录返回同一错误，避免 consent 存在性 oracle。
      throw new ArchiveAccessError('ARCHIVE_INVALID_EVENT', '同意记录不存在。');
    }
  } else {
    const roles = actorRolesInFamily(actor, familyId);
    if (!roles.includes('family_admin') && !roles.includes('service')) {
      throw new ArchiveAccessError('ARCHIVE_FORBIDDEN', '家庭级同意（如 model/research）仅家庭管理员或受控服务角色可撤销。');
    }
  }
  if (existing.revokedAt) {
    return { consent: structuredClone(existing), deletionJobs: [], auditEntries: [], errors: [], alreadyRevoked: true };
  }

  const auditEntries: ArchiveAuditEntry[] = [];
  const audit = async (action: string, metadata: Record<string, unknown>, suffix: string): Promise<void> => {
    if (!options.audit) return;
    const entry = buildAuditEntry({
      familyId,
      actorUserId: actor.userId,
      actorType: 'user',
      action,
      targetType: 'consent',
      targetId: consentId,
      metadata: { consentType: existing.consentType, studentId: existing.studentId, ...metadata },
      now,
      idSuffix: suffix,
    });
    await appendAuditEntry(options.audit, entry);
    auditEntries.push(entry);
  };

  const { consent, deletionTargets } = await consentStore.revokeConsent({
    familyId,
    consentId,
    revokedBy: actor.userId,
    revokedAt: now.toISOString(),
  });
  await audit('archive.consent.revoked', { revokedAt: now.toISOString(), deletionTargetCount: deletionTargets.length }, `consent-${consentId.slice(-8)}`);

  const deletionJobs: ArchiveDeletionJob[] = [];
  const errors: Array<{ target: ArchiveDeletionTarget; message: string }> = [];
  for (const target of deletionTargets) {
    if (target.familyId !== familyId) {
      const message = 'follow-up 删除目标不属于该家庭，已拒绝';
      errors.push({ target, message });
      await audit('archive.consent.followup_failed', { reason: message, targetType: target.targetType, targetId: target.targetId }, `consentfail-${deletionJobs.length}-${errors.length}`);
      continue;
    }
    // consent 关联的学生可用于 asset/document 的 parent 白名单校验（不信任 store 缺失归属）。
    const effectiveTarget: ArchiveDeletionTarget = existing.studentId && target.studentId === undefined
      && (target.targetType === 'asset' || target.targetType === 'document')
      ? { ...target, studentId: existing.studentId }
      : target;
    try {
      const job = await createDeletionJob({ actor, target: effectiveTarget, ownership: options.ownership, now, audit: options.audit });
      const executed = await executeDeletionJob(job, { adapters: options.deletionAdapters, audit: options.audit, now });
      deletionJobs.push(executed.job);
      if (executed.job.status !== 'completed') {
        errors.push({ target, message: executed.job.failureReason || 'follow-up 删除未完成' });
      }
    } catch (error) {
      // 外部错误可能含原始 key/正文，审计只写安全摘要；ArchiveAccessError 的消息为固定文案。
      const message = error instanceof ArchiveAccessError ? error.message : 'follow-up 删除失败';
      errors.push({ target, message });
      await audit('archive.consent.followup_failed', { reason: message, targetType: target.targetType, targetId: target.targetId }, `consentfail-${deletionJobs.length}-${errors.length}`);
    }
  }
  return { consent: structuredClone(consent), deletionJobs, auditEntries, errors, alreadyRevoked: false };
}
