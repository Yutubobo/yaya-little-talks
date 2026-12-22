import test from 'node:test';
import assert from 'node:assert/strict';
import {
  LEARNING_RECORD_STORAGE_KEYS,
  clearAllAppStorage,
  clearLearningRecordStorage,
} from '../src/lib/localData.ts';

function fakeStorage(initial) {
  const map = new Map(Object.entries(initial));
  return {
    getItem: (key) => (map.has(key) ? map.get(key) : null),
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    key: (index) => [...map.keys()][index] ?? null,
    get length() { return map.size; },
    snapshot: () => Object.fromEntries(map),
  };
}

test('V1.0 B1b 清空学习记录只清学习数据：保留设置/课程包/授权/口令/导入来源', () => {
  const initial = {
    'yaya-settings-v1': '{"birthDate":"2024-01-01"}',
    'yaya-course-library-v1': '{"imported":[]}',
    'yaya-textbook-import-jobs-v1': '{"jobs":[]}',
    'yaya-parent-consent-v1': '{"version":1}',
    'yaya-app-passphrase-v1': 'secret',
    'yaya-persona-versions-v1': '{}',
    'yaya-performance-v1': '{}',
    'other-app-key': 'keep me',
  };
  for (const key of LEARNING_RECORD_STORAGE_KEYS) initial[key] = `{"key":"${key}"}`;
  const storage = fakeStorage(initial);
  const removed = clearLearningRecordStorage(storage);
  assert.deepEqual(removed.sort(), [...LEARNING_RECORD_STORAGE_KEYS].sort());
  for (const key of LEARNING_RECORD_STORAGE_KEYS) assert.equal(storage.getItem(key), null, key);
  assert.equal(storage.getItem('yaya-settings-v1'), initial['yaya-settings-v1']);
  assert.equal(storage.getItem('yaya-course-library-v1'), initial['yaya-course-library-v1']);
  assert.equal(storage.getItem('yaya-textbook-import-jobs-v1'), initial['yaya-textbook-import-jobs-v1']);
  assert.equal(storage.getItem('yaya-parent-consent-v1'), initial['yaya-parent-consent-v1']);
  assert.equal(storage.getItem('yaya-app-passphrase-v1'), 'secret');
  assert.equal(storage.getItem('other-app-key'), 'keep me');
});

test('V1.0 B1b 清除全部本机数据：删除所有 yaya-* 键，保留无关键', () => {
  const storage = fakeStorage({
    'yaya-settings-v1': '{}',
    'yaya-learning-v1': '{}',
    'yaya-course-library-v1': '{}',
    'yaya-parent-consent-v1': '{}',
    'yaya-app-passphrase-v1': 'secret',
    'yaya-archive-sync-enabled-v1': 'true',
    'yaya-archive-sync-cursor-v1': '{}',
    'yaya-performance-v1': '{}',
    'yaya-persona-versions-v1': '{}',
    'unrelated-key': 'keep me',
    'yaya-not-owned': 'remove by prefix',
  });
  const removed = clearAllAppStorage(storage);
  assert.equal(removed.length, 10);
  assert.deepEqual(storage.snapshot(), { 'unrelated-key': 'keep me' });
});
