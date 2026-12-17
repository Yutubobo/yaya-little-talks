import test from 'node:test';
import assert from 'node:assert/strict';
import { AGE_BANDS, DEFAULT_SETTINGS } from '../src/lib/data.ts';
import { buildTutorInstructions } from '../src/lib/tutor.ts';
import {
  activatePersonaVersion,
  loadPersonaVersions,
  loadTutorSettings,
  runPersonaRegression,
  savePersonaRegression,
  savePersonaVersion,
  saveTutorSettings,
} from '../src/lib/persona.ts';

function memoryStorage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, String(value)),
  };
}

test('legacy voice settings gain the bilingual persona without losing preferences', () => {
  const storage = memoryStorage();
  storage.setItem('yaya-settings-v1', JSON.stringify({ voice: 'Serena', speed: 'very-slow' }));
  const settings = loadTutorSettings(storage);
  assert.equal(settings.voice, 'Serena');
  assert.equal(settings.speed, 'very-slow');
  assert.equal(settings.ageBand, '2-3');
  assert.equal(settings.persona.id, 'yaya-bilingual-teacher');
  assert.match(settings.persona.opening, /Hello/);
});

test('persona drafts, local regression, activation, and history remain separate', () => {
  const storage = memoryStorage();
  const changed = {
    ...DEFAULT_SETTINGS,
    voice: 'Jennifer',
    ageBand: '4-6',
    persona: {
      ...DEFAULT_SETTINGS.persona,
      name: '开放式双语试打方案',
      opening: 'Hello！我是芽芽。你想聊中文，还是 English？',
      knowledgeVersion: 3,
      tags: [...DEFAULT_SETTINGS.persona.tags, { id: 'streaming', label: '流式互动', version: 2 }],
    },
  };
  const saved = savePersonaVersion(changed, storage);
  assert.equal(saved.record.version, 2);
  assert.equal(saved.record.status, 'draft');
  assert.equal(saved.record.regression, null);
  assert.throws(() => activatePersonaVersion(saved.record.id, storage), /先保存草稿并通过/);

  const checks = runPersonaRegression(saved.record.settings);
  assert.equal(checks.length, 8);
  assert.ok(checks.every((check) => check.passed));
  const tested = savePersonaRegression(saved.record.id, checks, storage);
  assert.equal(tested.record.status, 'tested');
  assert.equal(loadTutorSettings(storage).voice, DEFAULT_SETTINGS.voice);

  const active = activatePersonaVersion(saved.record.id, storage);
  assert.equal(active.versions[0].status, 'active');
  assert.equal(loadTutorSettings(storage).voice, 'Jennifer');
  assert.equal(loadTutorSettings(storage).ageBand, '4-6');
  assert.equal(loadTutorSettings(storage).persona.version, 2);
  assert.equal(loadTutorSettings(storage).persona.knowledgeVersion, 3);
  assert.equal(loadPersonaVersions(storage).length, 1);

  const second = savePersonaVersion(active.settings, storage);
  assert.equal(second.record.version, 3);
  assert.equal(second.versions[1].status, 'active');
});

test('failed checks cannot activate, and persisted records are sanitized', () => {
  const storage = memoryStorage();
  const saved = savePersonaVersion(DEFAULT_SETTINGS, storage);
  const checks = runPersonaRegression(saved.record.settings).map((check, index) => index === 0 ? { ...check, passed: false } : check);
  savePersonaRegression(saved.record.id, checks, storage);
  assert.throws(() => activatePersonaVersion(saved.record.id, storage), /全部本地回归/);

  storage.setItem('yaya-persona-versions-v1', JSON.stringify([{ id: '<bad>', version: -2, settings: { voice: 'unknown', speed: 'fast', ageBand: '7-10' } }]));
  const versions = loadPersonaVersions(storage);
  assert.equal(versions[0].version, 1);
  assert.equal(versions[0].settings.voice, DEFAULT_SETTINGS.voice);
  assert.equal(versions[0].settings.speed, DEFAULT_SETTINGS.speed);
  assert.equal(versions[0].settings.ageBand, DEFAULT_SETTINGS.ageBand);
});

test('all age bands adapt teaching without forcing answers or criticizing silence', () => {
  for (const age of AGE_BANDS) {
    const instructions = buildTutorInstructions({ ...DEFAULT_SETTINGS, ageBand: age.id });
    assert.match(instructions, new RegExp(age.name));
    assert.ok(instructions.includes(age.instruction));
    assert.match(instructions, /降低或提高一步难度/);
    assert.match(instructions, /本次对话中是否主动开口/);
    assert.match(instructions, /不要每次都要求孩子回答或跟读/);
    assert.match(instructions, /不批评、不催促/);
    assert.match(instructions, /温柔甜美、自然亲切、圆润柔和/);
    assert.match(instructions, /不要尖锐、夹嗓、做作/);
  }
  const toddler = buildTutorInstructions({ ...DEFAULT_SETTINGS, ageBand: '2-3' });
  assert.match(toddler, /多示范、少提问/);
  const older = buildTutorInstructions({ ...DEFAULT_SETTINGS, ageBand: '4-6' });
  assert.match(older, /短句和生活化表达/);
});

test('birth-date curriculum stages pass the same local persona regression', () => {
  const now = new Date();
  const birthDate = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 25, 1)).toISOString().slice(0, 10);
  const settings = { ...DEFAULT_SETTINGS, birthDate };
  const checks = runPersonaRegression(settings);
  assert.equal(checks.length, 8);
  assert.ok(checks.every((check) => check.passed));
  assert.match(checks.find((check) => check.id === 'age-adaptation').detail, /25个月/);
});

test('settings writes tolerate unavailable local storage', () => {
  const storage = {
    getItem: () => { throw new Error('blocked'); },
    setItem: () => { throw new Error('full'); },
  };
  assert.equal(loadTutorSettings(storage).persona.version, 1);
  assert.equal(saveTutorSettings(DEFAULT_SETTINGS, storage), false);
});
