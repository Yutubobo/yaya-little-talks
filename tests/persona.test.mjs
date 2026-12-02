import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFAULT_SETTINGS } from '../src/lib/data.ts';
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
  assert.equal(settings.persona.id, 'yaya-bilingual-teacher');
  assert.match(settings.persona.opening, /Hello/);
});

test('persona drafts, local regression, activation, and history remain separate', () => {
  const storage = memoryStorage();
  const changed = {
    ...DEFAULT_SETTINGS,
    voice: 'Jennifer',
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
  assert.equal(checks.length, 6);
  assert.ok(checks.every((check) => check.passed));
  const tested = savePersonaRegression(saved.record.id, checks, storage);
  assert.equal(tested.record.status, 'tested');
  assert.equal(loadTutorSettings(storage).voice, DEFAULT_SETTINGS.voice);

  const active = activatePersonaVersion(saved.record.id, storage);
  assert.equal(active.versions[0].status, 'active');
  assert.equal(loadTutorSettings(storage).voice, 'Jennifer');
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

  storage.setItem('yaya-persona-versions-v1', JSON.stringify([{ id: '<bad>', version: -2, settings: { voice: 'unknown', speed: 'fast' } }]));
  const versions = loadPersonaVersions(storage);
  assert.equal(versions[0].version, 1);
  assert.equal(versions[0].settings.voice, DEFAULT_SETTINGS.voice);
  assert.equal(versions[0].settings.speed, DEFAULT_SETTINGS.speed);
});

test('settings writes tolerate unavailable local storage', () => {
  const storage = {
    getItem: () => { throw new Error('blocked'); },
    setItem: () => { throw new Error('full'); },
  };
  assert.equal(loadTutorSettings(storage).persona.version, 1);
  assert.equal(saveTutorSettings(DEFAULT_SETTINGS, storage), false);
});
