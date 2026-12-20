import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_TEXTBOOK_IMPORT_METADATA,
  TEXTBOOK_IMPORT_SAMPLE,
  parseTextbookImport,
} from '../src/lib/textbookImport.ts';
import { emptyCourseLibrary, installCoursePackage, validateCoursePackage } from '../src/lib/coursePackage.ts';

const metadata = { ...DEFAULT_TEXTBOOK_IMPORT_METADATA, rightsConfirmed: true };

function parse(text = TEXTBOOK_IMPORT_SAMPLE, overrides = {}) {
  return parseTextbookImport({ ...metadata, ...overrides }, text);
}

test('TXT/Markdown 样本文本生成结构化的版本化课程包与可读预览', () => {
  const result = parse();
  assert.deepEqual(result.errors, []);
  assert.ok(result.package);
  assert.equal(result.package.id, 'family-text-course');
  assert.equal(result.package.revision, 1);
  assert.equal(result.package.title, '我的家庭双语文本课');
  assert.equal(result.package.license.kind, 'project-owned');
  assert.equal(result.package.license.holder, '家长本人');
  assert.deepEqual(result.stats, { units: 2, lessons: 3, activities: 3, sentences: 6, wordTargets: 3 });
  assert.equal(result.preview?.units.length, 2);
  assert.equal(result.preview?.units[0].lessons[0].activities[0].title, '听一听：起床啦');
  assert.equal(result.preview?.units[0].lessons[0].activities[0].itemCount, 3);
  assert.equal(result.preview?.units[1].lessons[0].activities[0].type, 'guided_words');
  assert.equal(result.preview?.units[1].lessons[0].activities[0].itemCount, 3);
  assert.equal(validateCoursePackage(result.package).errors.length, 0);
  assert.equal(result.package.units[0].lessons[0].activities[0].sentences[0].en, 'Good morning.');
  assert.equal(result.package.units[0].lessons[0].activities[0].sentences[0].zh, '早上好。');
  assert.ok(result.package.units.every((unit) => unit.lessons.every((lesson) => lesson.activities.every((activity, index, all) => all.findIndex((item) => item.id === activity.id) === index))));
  assert.deepEqual(parse(), result, '同一输入和元数据必须生成确定性课程包');
});

test('文本导入只生成课程包草稿，必须由家长确认权利后才能通过', () => {
  const denied = parse(TEXTBOOK_IMPORT_SAMPLE, { rightsConfirmed: false });
  assert.equal(denied.package, null);
  assert.match(denied.errors.join(' '), /使用或改编权/);
  assert.equal(parse(TEXTBOOK_IMPORT_SAMPLE, { id: 'yaya-starter-23-36' }).package, null);
  assert.match(parse(TEXTBOOK_IMPORT_SAMPLE, { id: 'Bad ID' }).errors.join(' '), /课程 ID/);
  assert.match(parse(TEXTBOOK_IMPORT_SAMPLE, { ageMonths: { minMonths: 20, maxMonths: 36 } }).errors.join(' '), /适用月龄/);
  assert.equal(parse(TEXTBOOK_IMPORT_SAMPLE, { sourceUrl: 'http://example.com/book' }).package, null);
  const sourced = parse(TEXTBOOK_IMPORT_SAMPLE, { sourceUrl: 'https://example.com/book' });
  assert.equal(sourced.package?.license.source, 'https://example.com/book');
});

test('不安全或不可靠文本给出具体行号并拒绝，不静默丢弃普通段落或 HTML', () => {
  const html = parse(`# 单元\n<script>alert(1)</script>\n## 课\n### 听一听\n- Hello. | 你好。`);
  assert.equal(html.package, null);
  assert.match(html.errors.join(' '), /HTML/);

  const prose = parse('这是一段没有格式的普通文字。');
  assert.equal(prose.package, null);
  assert.match(prose.errors.join(' '), /第 1 行.*无法识别/);

  const tooLong = parse('# 单元\n## 课\n### 听一听\n- One two three four five six. | 六词太长。');
  assert.equal(tooLong.package, null);
  assert.match(tooLong.errors.join(' '), /第 4 行.*1–5 个英文词/);

  const badOption = parse('# 单元\n## 课\n### 听词点图\n- milk | More milk. | 牛奶\n- water | More water. | 水\n- dragon | Dragon. | 龙');
  assert.equal(badOption.package, null);
  assert.match(badOption.errors.join(' '), /第 6 行.*不在内置点图词库/);

  const duplicate = parse('# 单元\n## 课\n### 听一听\n- Hello. | 你好。\n- hello. | 你好。');
  assert.equal(duplicate.package, null);
  assert.match(duplicate.errors.join(' '), /第 5 行.*重复/);

  const noUnit = parse('## 课\n### 听一听\n- Hello. | 你好。');
  assert.equal(noUnit.package, null);
  assert.match(noUnit.errors.join(' '), /第 1 行.*必须先有.*单元标题/);

  const controls = parse('# 单元\u0000\n## 课\n### 听一听\n- Hello. | 你好。');
  assert.equal(controls.package, null);
  assert.match(controls.errors.join(' '), /控制字符/);
});

test('解析可接受 BOM、CRLF、实时对话别名与自定义中英内容，并能走现有安装校验', () => {
  const text = '\uFEFF# 公园\r\n## 喂鸽子\r\n### 实时对话\r\n- Look at the ducks. | 看那些鸭子。\r\n- Let\'s feed them. | 我们来喂它们吧。\r\n';
  const result = parse(text, { id: 'park-walk', revision: 3, title: '公园散步课' });
  assert.deepEqual(result.errors, []);
  assert.equal(result.package?.revision, 3);
  assert.equal(result.package?.units[0].lessons[0].activities[0].type, 'live_dialogue');
  const installed = installCoursePackage(emptyCourseLibrary(), result.package);
  assert.equal(installed.errors.length, 0);
  assert.equal(installed.library.activeId, 'park-walk');
  const again = installCoursePackage(installed.library, result.package);
  assert.equal(again.package, null);
  assert.match(again.errors.join(' '), /revision 必须更大/);
});
