import test from 'node:test';
import assert from 'node:assert/strict';
import { UNITS } from '../src/lib/curriculum.ts';
import { createBuiltinCoursePackage } from '../src/lib/builtinCourse.ts';
import { loadBookManifest } from '../src/lib/books.ts';
import { jsonDepthWithinLimit } from '../src/lib/jsonDepth.ts';
import {
  BUILTIN_COURSE_ID,
  COURSE_PACKAGE_IMPORT_MAX_BYTES,
  COURSE_LIBRARY_STORAGE_KEY,
  createCoursePackageTemplate,
  emptyCourseLibrary,
  flattenCourseActivities,
  getActiveCoursePackage,
  installCoursePackage,
  loadCourseLibrary,
  migrateCourseLibrary,
  parseCoursePackage,
  saveCourseLibrary,
  setActiveCourse,
  validateCoursePackage,
} from '../src/lib/coursePackage.ts';

function memoryStorage(initial = null) {
  const values = new Map(initial === null ? [] : [[COURSE_LIBRARY_STORAGE_KEY, initial]]);
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
}

test('内置课程是合法的版本化教材：8 个原单元 + 4 本授权绘本共读，且保留全部署名', () => {
  const pkg = createBuiltinCoursePackage();
  const validation = validateCoursePackage(pkg);
  assert.deepEqual(validation.errors, []);
  assert.ok(validation.package);
  assert.equal(pkg.id, BUILTIN_COURSE_ID);
  assert.equal(pkg.revision, 1);
  assert.equal(pkg.version, 1);
  assert.equal(pkg.units.filter((unit) => unit.id.startsWith('unit-')).length, UNITS.length);
  assert.equal(pkg.credits.length, loadBookManifest().books.length);
  assert.ok(pkg.units.filter((unit) => unit.id.startsWith('book-')).every((unit) => unit.lessons[0].activities[0].type === 'guided_reading'));
  for (const unit of pkg.units.filter((item) => item.id.startsWith('unit-'))) {
    const activities = unit.lessons[0].activities;
    assert.deepEqual(activities.map((activity) => activity.type), ['live_dialogue', 'guided_words']);
    assert.equal(activities[0].sentences.length, 6);
    assert.equal(activities[1].targets.length, 3);
  }
  const refs = flattenCourseActivities(pkg);
  assert.equal(refs.length, 20);
  assert.equal(new Set(refs.map((ref) => ref.key)).size, refs.length);
  assert.equal(refs[0].key, 'unit-23-meals::unit-23-meals-lesson-1::unit-23-meals-live');
});

test('示例课程包可下载、校验并安装；版本号必须递增', () => {
  const template = createCoursePackageTemplate();
  const parsed = parseCoursePackage(JSON.stringify(template));
  assert.deepEqual(parsed.errors, []);
  assert.ok(parsed.package);
  const first = installCoursePackage(emptyCourseLibrary(), template);
  assert.deepEqual(first.errors, []);
  assert.equal(first.package.id, 'my-first-course');
  assert.equal(first.library.activeId, 'my-first-course');
  assert.equal(getActiveCoursePackage(first.library, createBuiltinCoursePackage()).id, 'my-first-course');

  const duplicate = installCoursePackage(first.library, template);
  assert.equal(duplicate.package, null);
  assert.match(duplicate.errors[0], /revision 必须更大/);
  const upgraded = { ...template, revision: 2, title: '第二版' };
  const second = installCoursePackage(first.library, upgraded);
  assert.deepEqual(second.errors, []);
  assert.equal(second.library.imported.length, 1);
  assert.equal(second.package.revision, 2);
  assert.equal(second.package.title, '第二版');
});

test('许可、署名、来源、结构和资源引用都有明确校验错误', () => {
  const base = createCoursePackageTemplate();
  const invalidLicense = structuredClone(base);
  invalidLicense.license.kind = 'cc-by-4.0';
  invalidLicense.license.url = 'https://example.com/license';
  assert.match(validateCoursePackage(invalidLicense).errors.join('\n'), /标准许可链接/);
  const missingHolder = structuredClone(base);
  delete missingHolder.license.holder;
  assert.match(validateCoursePackage(missingHolder).errors.join('\n'), /必须声明权利人/);
  const missingCredit = structuredClone(base);
  missingCredit.credits = [];
  assert.match(validateCoursePackage(missingCredit).errors.join('\n'), /保留其署名、来源和许可/);
  const unknownWord = structuredClone(base);
  unknownWord.units[0].lessons[0].activities[1].targets[0].optionId = 'spaceship';
  assert.match(validateCoursePackage(unknownWord).errors.join('\n'), /不在内置点图词库/);
  const invalidChoice = structuredClone(base);
  invalidChoice.units[0].lessons[0].activities[2].prompts[0].correctChoiceId = 'missing';
  assert.match(validateCoursePackage(invalidChoice).errors.join('\n'), /必须指向一个选项/);
  const wrongRevision = structuredClone(base);
  wrongRevision.revision = 0;
  assert.match(validateCoursePackage(wrongRevision).errors.join('\n'), /revision/);
  const occupiedId = structuredClone(base);
  occupiedId.id = BUILTIN_COURSE_ID;
  assert.match(installCoursePackage(emptyCourseLibrary(), occupiedId).errors.join('\n'), /内置课程 ID 已被占用/);
  assert.match(parseCoursePackage('{broken').errors[0], /不是有效的 JSON/);
  assert.match(parseCoursePackage('x'.repeat(COURSE_PACKAGE_IMPORT_MAX_BYTES + 1)).errors[0], /文件过大/);
});

test('课程包解析在递归校验前拒绝超过 64 层的深层 JSON，字符串中的括号不算嵌套', () => {
  const deeplyNested = parseCoursePackage(`${'['.repeat(50000)}${']'.repeat(50000)}`);
  assert.equal(deeplyNested.package, null);
  assert.match(deeplyNested.errors.join(' '), /嵌套过深/);
  const stringBraces = JSON.stringify({ note: '{'.repeat(200) });
  assert.equal(jsonDepthWithinLimit(stringBraces), true);
  const littleDeeper = parseCoursePackage(`${'['.repeat(70)}${']'.repeat(70)}`);
  assert.match(littleDeeper.errors.join(' '), /嵌套过深/);
});

test('课程库只激活已安装课程，保存后重启仍可恢复，并回退损坏数据', () => {
  const storage = memoryStorage();
  const template = createCoursePackageTemplate();
  const installed = installCoursePackage(emptyCourseLibrary(), template).library;
  assert.equal(saveCourseLibrary(installed, storage), true);
  assert.deepEqual(loadCourseLibrary(storage), installed);
  const builtin = setActiveCourse(installed, BUILTIN_COURSE_ID);
  assert.equal(getActiveCoursePackage(builtin, createBuiltinCoursePackage()).id, BUILTIN_COURSE_ID);
  assert.equal(setActiveCourse(installed, 'missing-course').activeId, 'my-first-course');
  assert.equal(migrateCourseLibrary('{broken').activeId, BUILTIN_COURSE_ID);
  assert.deepEqual(migrateCourseLibrary({ version: 1, activeId: 'missing', imported: 'bad' }), emptyCourseLibrary());
  const corrupted = JSON.stringify({ version: 1, activeId: 'my-first-course', imported: [{ id: 'bad', units: [] }] });
  assert.equal(migrateCourseLibrary(corrupted).activeId, BUILTIN_COURSE_ID);
  assert.equal(saveCourseLibrary(installed, null), false);
});
