import test from 'node:test';
import assert from 'node:assert/strict';
import {
  PARENT_GOAL_STORAGE_KEY,
  loadParentGoalSelection,
  migrateParentGoalSelection,
  saveParentGoalSelection,
} from '../src/lib/learningGoal.ts';

function fakeStorage() {
  const map = new Map();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => map.set(key, String(value)),
    removeItem: (key) => map.delete(key),
    snapshot: () => Object.fromEntries(map),
  };
}

test('V1.0 B3 家长学习目标存储：保存/恢复/清除，损坏或越界不生效', () => {
  const storage = fakeStorage();
  const now = new Date('2026-12-20T12:00:00.000Z');
  assert.equal(loadParentGoalSelection(storage), null);
  assert.equal(saveParentGoalSelection('goal:unit-23-play', storage, now), true);
  const loaded = loadParentGoalSelection(storage);
  assert.deepEqual(loaded, { version: 1, goalId: 'goal:unit-23-play', selectedAt: now.toISOString() });
  assert.ok(storage.snapshot()[PARENT_GOAL_STORAGE_KEY]);
  assert.equal(saveParentGoalSelection(null, storage), true);
  assert.equal(storage.snapshot()[PARENT_GOAL_STORAGE_KEY], undefined);
  assert.equal(loadParentGoalSelection(storage), null);

  for (const bad of [null, '{broken', '[]', { version: 2, goalId: 'x', selectedAt: now.toISOString() }, { version: 1, goalId: '', selectedAt: now.toISOString() }, { version: 1, goalId: 'x', selectedAt: 'bad' }]) {
    assert.equal(migrateParentGoalSelection(bad), null);
  }
  assert.equal(saveParentGoalSelection('   ', storage), false, '空白 goalId 不得保存');
});
