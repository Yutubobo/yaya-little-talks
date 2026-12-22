import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ArchiveAccessError,
  LOCAL_ARCHIVE_SCOPE,
} from '../src/lib/archiveContracts.ts';
import {
  LOCAL_FAMILY_ADMIN,
  createLocalArchiveRepositories,
} from '../src/lib/archiveRepository.ts';
import { emptyEvidenceLedger, EVIDENCE_STORAGE_KEY } from '../src/lib/evidence.ts';
import { emptyClassroomStore, CLASSROOM_STORAGE_KEY } from '../src/lib/classroom.ts';
import { COURSE_LIBRARY_STORAGE_KEY } from '../src/lib/coursePackage.ts';
import { TEACHING_DECISION_STORAGE_KEY } from '../src/lib/teachingOrchestrator.ts';
import {
  TEXTBOOK_IMPORT_JOBS_STORAGE_KEY,
  emptyTextbookImportJobsStore,
  upsertTextbookImportJob,
} from '../src/lib/textbookImportJobs.ts';

function memoryStorage(options = {}) {
  const map = new Map();
  return {
    map,
    getItem(key) { return map.has(key) ? map.get(key) : null; },
    setItem(key, value) {
      if (options.failWrites) throw new Error('quota');
      map.set(key, String(value));
    },
  };
}

const scope = { familyId: LOCAL_ARCHIVE_SCOPE.familyId, studentId: LOCAL_ARCHIVE_SCOPE.studentId };
const memberActor = { userId: 'local-member', memberships: [{ familyId: 'local-family', role: 'member' }] };
const childActor = { userId: 'local-child', memberships: [{ familyId: 'local-family', role: 'child', studentIds: ['local-student'] }] };
const otherFamilyAdmin = { userId: 'other-admin', memberships: [{ familyId: 'other-family', role: 'family_admin' }] };
const otherStudentScope = { familyId: 'local-family', studentId: 'other-student' };

test('LocalStorage Repository：evidence 追加幂等、四种仓储读取/保存与单家庭作用域限制', async () => {
  const storage = memoryStorage();
  const repos = createLocalArchiveRepositories({ actor: LOCAL_FAMILY_ADMIN, storage });
  assert.deepEqual(await repos.evidence.load(scope), emptyEvidenceLedger());

  const now = new Date('2026-12-22T04:00:00.000Z');
  const draft = { kind: 'exposure', context: 'live', activityKey: 'unit-1::lesson-1::live', targetId: 'meal-more-milk' };
  const first = await repos.evidence.append(scope, draft, { now, eventId: 'evt-repo-1' });
  assert.equal(first.duplicate, false);
  assert.equal(first.event.id, 'evt-repo-1');
  assert.equal(first.event.kind, 'exposure');
  const duplicate = await repos.evidence.append(scope, draft, { now: new Date(now.getTime() + 5000), eventId: 'evt-repo-1' });
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.event.id, 'evt-repo-1');
  const after = await repos.evidence.load(scope);
  assert.equal(after.events.length, 1, '同 eventId 重试不能重复计数');
  assert.equal(after.events[0].id, 'evt-repo-1');
  assert.equal(after.events[0].context, 'live');
  // 第二次追加生成新事件，且 ledger 保存回原 yaya-evidence-v1 键。
  const second = await repos.evidence.append(scope, { ...draft, targetId: 'meal-more-water' }, { now: new Date(now.getTime() + 6000) });
  assert.equal(second.duplicate, false);
  assert.equal((await repos.evidence.load(scope)).events.length, 2);
  const rawLedger = JSON.parse(storage.getItem(EVIDENCE_STORAGE_KEY));
  assert.equal(rawLedger.events.length, 2);

  // classroom / course / decisions / importJobs 复用现有本机存储格式。
  const classroom = emptyClassroomStore();
  await repos.classroom.save(scope, classroom);
  assert.deepEqual(await repos.classroom.load(scope), classroom);
  assert.ok(storage.getItem(CLASSROOM_STORAGE_KEY));

  const library = await repos.course.load(scope);
  await repos.course.save(scope, library);
  assert.equal((await repos.course.load(scope)).activeId, library.activeId);
  assert.ok(storage.getItem(COURSE_LIBRARY_STORAGE_KEY));

  const decisions = await repos.decisions.load(scope);
  await repos.decisions.save(scope, decisions);
  assert.deepEqual(await repos.decisions.load(scope), decisions);
  assert.ok(storage.getItem(TEACHING_DECISION_STORAGE_KEY));

  const jobs = emptyTextbookImportJobsStore();
  await repos.importJobs.save(scope, jobs);
  assert.deepEqual(await repos.importJobs.load(scope), jobs);
  assert.ok(storage.getItem(TEXTBOOK_IMPORT_JOBS_STORAGE_KEY));

  // 小孩只可读写自己学生；普通 member 只读；跨家庭与跨学生本机作用域被拒。
  const childRepos = createLocalArchiveRepositories({ actor: childActor, storage });
  assert.equal((await childRepos.evidence.load(scope)).events.length, 2);
  await childRepos.evidence.append(scope, { kind: 'selection', context: 'guided_words', outcome: 'hit', independent: true, supported: false, revealed: false });
  await assert.rejects(
    childRepos.evidence.save(scope, await childRepos.evidence.load(scope)),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN',
  );
  await assert.rejects(
    childRepos.course.save(scope, library),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN',
  );
  const memberRepos = createLocalArchiveRepositories({ actor: memberActor, storage });
  assert.equal((await memberRepos.evidence.load(scope)).events.length, 3, 'member 可读');
  await assert.rejects(
    memberRepos.evidence.append(scope, { kind: 'exposure', context: 'live' }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN',
  );
  const adminRepos = createLocalArchiveRepositories({ actor: LOCAL_FAMILY_ADMIN, storage });
  await assert.rejects(adminRepos.evidence.load(otherStudentScope), (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_LOCAL_SCOPE_ONLY');
  await assert.rejects(adminRepos.course.load({ familyId: 'other-family' }), (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN');
  // 即使 actor 同时是两个家庭的管理员，本机适配器也只服务单一本机作用域，绝不把另一家庭数据从本机存储返回。
  const dualAdmin = { userId: 'dual-admin', memberships: [...LOCAL_FAMILY_ADMIN.memberships, ...otherFamilyAdmin.memberships] };
  const dualRepos = createLocalArchiveRepositories({ actor: dualAdmin, storage });
  await assert.rejects(dualRepos.course.load({ familyId: 'other-family' }), (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_LOCAL_SCOPE_ONLY');
  const otherRepos = createLocalArchiveRepositories({ actor: otherFamilyAdmin, storage });
  await assert.rejects(otherRepos.course.load(scope), (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_FORBIDDEN');
});

test('LocalStorage Repository：存储写失败/坏 job store/无效事件返回明确错误，不静默成功', async () => {
  const failing = memoryStorage({ failWrites: true });
  const repos = createLocalArchiveRepositories({ actor: LOCAL_FAMILY_ADMIN, storage: failing });
  await assert.rejects(
    repos.evidence.append(scope, { kind: 'exposure', context: 'live' }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_STORAGE_WRITE_FAILED',
  );
  await assert.rejects(
    repos.evidence.save(scope, emptyEvidenceLedger()),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_STORAGE_WRITE_FAILED',
  );
  await assert.rejects(
    repos.course.save(scope, await repos.course.load(scope)),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_STORAGE_WRITE_FAILED',
  );
  await assert.rejects(
    repos.importJobs.save(scope, emptyTextbookImportJobsStore()),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_STORAGE_WRITE_FAILED',
  );

  const noStorage = createLocalArchiveRepositories({ actor: LOCAL_FAMILY_ADMIN, storage: null });
  await assert.rejects(
    noStorage.course.load(scope),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_STORAGE_WRITE_FAILED',
  );
  assert.equal(createLocalArchiveRepositories({ actor: LOCAL_FAMILY_ADMIN, storage: memoryStorage() }).course !== undefined, true);

  const storage = memoryStorage();
  const reposOk = createLocalArchiveRepositories({ actor: LOCAL_FAMILY_ADMIN, storage });
  storage.setItem(TEXTBOOK_IMPORT_JOBS_STORAGE_KEY, '{bad json');
  assert.deepEqual(await reposOk.importJobs.load(scope), emptyTextbookImportJobsStore());
  await assert.rejects(
    reposOk.importJobs.save(scope, { version: 99, jobs: [] }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
  );
  await assert.rejects(
    reposOk.evidence.append(scope, { kind: 'exposure', context: 'live' }, { eventId: 'bad event id!' }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
  );
  // 无效 draft 不得静默“成功”但被 sanitize 丢弃。
  await assert.rejects(
    reposOk.evidence.append(scope, { kind: 'bogus', context: 'nope' }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
  );
  await assert.rejects(
    reposOk.evidence.append(scope, { kind: 'selection', context: 'guided_words', outcome: 'hit' }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
  );
  assert.equal((await reposOk.evidence.load(scope)).events.length, 0, '无效 draft 不落盘');
  // eventId 上限与 evidence.ts 的 80 字符 id 对齐：81 拒绝，80 可幂等。
  await assert.rejects(
    reposOk.evidence.append(scope, { kind: 'exposure', context: 'live' }, { eventId: 'e'.repeat(81) }),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
  );
  const eighty = 'e'.repeat(80);
  const firstLong = await reposOk.evidence.append(scope, { kind: 'exposure', context: 'live' }, { eventId: eighty });
  assert.equal(firstLong.duplicate, false);
  const retryLong = await reposOk.evidence.append(scope, { kind: 'exposure', context: 'live' }, { eventId: eighty });
  assert.equal(retryLong.duplicate, true);
  const afterLong = await reposOk.evidence.load(scope);
  assert.equal(afterLong.events.length, 1, '80 字符 eventId 不会因截断而重复计数');
  assert.equal(afterLong.events[0].id, eighty);

  // 保存的 job store 仍需通过 same validator；包含一组合法 metadata-only record 时可往返。
  const job = {
    jobId: 'pdfjob:repo:1', fileName: 'repo.pdf', fileSize: 10, mimeType: 'application/pdf',
    contentHash: `sha256:${'b'.repeat(64)}`, pageCount: 1,
    pages: [{ pageNumber: 1, preview: 'SECRET', charCount: 5, textHash: 'fnv1a-11111111', hasText: true }],
    chunks: [{ chunkId: 'pdf:repo:p1', page: 1, lineStart: 1, lineEnd: 1, charStart: 0, charEnd: 5, textHash: 'fnv1a-11111111' }],
    textChars: 5, lineCount: 1, status: 'extracted', createdAt: '2026-12-22T04:00:00.000Z', warnings: [], errors: [],
  };
  const store = upsertTextbookImportJob(emptyTextbookImportJobsStore(), job, {
    courseId: 'repo-course', courseRevision: 1, activityCount: 1, sourceRefCount: 1, textEdited: false,
  }, new Date('2026-12-22T04:01:00.000Z'));
  await reposOk.importJobs.save(scope, store);
  const loaded = await reposOk.importJobs.load(scope);
  assert.equal(loaded.jobs.length, 1);
  assert.equal(JSON.stringify(loaded).includes('SECRET'), false);
  await assert.rejects(
    createLocalArchiveRepositories({ actor: LOCAL_FAMILY_ADMIN, storage: memoryStorage() }).importJobs.save(
      scope,
      { version: 1, jobs: [{ ...store.jobs[0], recordId: 'wrong' }] },
    ),
    (error) => error instanceof ArchiveAccessError && error.code === 'ARCHIVE_INVALID_EVENT',
  );
});
