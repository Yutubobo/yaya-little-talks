import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_REPLAN_USAGE_ENTRIES,
  REPLAN_USAGE_WINDOW_MS,
  SESSION_REPLAN_USAGE_STORAGE_KEY,
  SESSION_REPLAN_USAGE_VERSION,
  emptyReplanUsageStore,
  loadReplanUsageStore,
  migrateReplanUsageStore,
  recentReplanRepeatCounts,
  recordReplanUsage,
  saveReplanUsageStore,
} from '../src/lib/sessionReplanUsage.ts';

const NOW = new Date('2026-12-20T12:00:00.000Z');
const at = (offsetMs = 0) => new Date(NOW.getTime() + offsetMs);
const MIN = 60_000;

function memoryStorage() {
  const values = new Map();
  return {
    values,
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, String(value)); },
    snapshot: () => Object.fromEntries(values),
  };
}

test('recordReplanUsage：仅 supported 策略、幂等、校验与不可变', () => {
  const empty = emptyReplanUsageStore();
  const snapshot = JSON.stringify(empty);
  const first = recordReplanUsage(empty, { strategyId: 'show_visual_example', activityKey: 'unit-23::words', decisionId: 'td-1' }, NOW);
  assert.ok(first);
  assert.equal(first.changed, true);
  assert.equal(first.store.entries.length, 1);
  assert.equal(first.entry.strategyId, 'show_visual_example');
  assert.equal(first.entry.decisionId, 'td-1');
  assert.equal(first.entry.appliedAt, NOW.toISOString());
  assert.equal(JSON.stringify(empty), snapshot, '不修改输入 store');

  const again = recordReplanUsage(first.store, { strategyId: 'show_visual_example', activityKey: 'unit-23::words', decisionId: 'td-1' }, at(5000));
  assert.ok(again);
  assert.equal(again.changed, false);
  assert.equal(again.store, first.store);
  assert.equal(again.entry, first.entry);

  const repeat = recordReplanUsage(first.store, { strategyId: 'repeat_same_prompt', activityKey: 'unit-23::words', decisionId: 'td-1' }, at(1000));
  assert.ok(repeat);
  assert.equal(repeat.changed, true);
  assert.equal(repeat.store.entries.length, 2, '不同 strategy 同 decision 可分别记一次');
  assert.equal(repeat.store.entries[0], first.entry);

  assert.equal(recordReplanUsage(first.store, { strategyId: 'shorten_sentence', activityKey: 'live', decisionId: 'td-x' }, NOW), null, 'planned 策略不能记账');
  assert.equal(recordReplanUsage(first.store, { strategyId: 'not-a-strategy', activityKey: 'k', decisionId: 'd' }, NOW), null);
  assert.equal(recordReplanUsage(first.store, { strategyId: 'show_visual_example', activityKey: '   ', decisionId: 'd' }, NOW), null);
  assert.equal(recordReplanUsage(first.store, { strategyId: 'show_visual_example', activityKey: 'k', decisionId: 'd' }, new Date('bad')), null);
  assert.equal(recordReplanUsage({ version: 2, entries: [] }, { strategyId: 'show_visual_example', activityKey: 'k' }, NOW), null);
  assert.equal(recordReplanUsage(null, { strategyId: 'show_visual_example', activityKey: 'k' }, NOW), null);

  // 没有 decisionId 的独立应用不去重（每次都是新应用）。
  let anonymous = emptyReplanUsageStore();
  const a = recordReplanUsage(anonymous, { strategyId: 'repeat_same_prompt', activityKey: 'k' }, NOW);
  assert.ok(a);
  const b = recordReplanUsage(a.store, { strategyId: 'repeat_same_prompt', activityKey: 'k' }, NOW);
  assert.ok(b);
  assert.equal(b.changed, true);
  assert.notEqual(b.entry.id, a.entry.id);
  assert.equal(b.store.entries.length, 2);
});

test('recentReplanRepeatCounts：30 分钟窗口、按 strategyId 累计、忽略未来/坏记录', () => {
  let store = emptyReplanUsageStore();
  store = recordReplanUsage(store, { strategyId: 'show_visual_example', activityKey: 'k', decisionId: 'old' }, at(-REPLAN_USAGE_WINDOW_MS - 1_000)).store;
  store = recordReplanUsage(store, { strategyId: 'show_visual_example', activityKey: 'k', decisionId: 'boundary' }, at(-REPLAN_USAGE_WINDOW_MS)).store;
  store = recordReplanUsage(store, { strategyId: 'repeat_same_prompt', activityKey: 'k', decisionId: 'recent' }, at(-10 * MIN)).store;
  store = recordReplanUsage(store, { strategyId: 'show_visual_example', activityKey: 'k', decisionId: 'current' }, NOW).store;
  const counts = recentReplanRepeatCounts(store, NOW);
  assert.deepEqual(counts, { show_visual_example: 2, repeat_same_prompt: 1 });
  assert.deepEqual(recentReplanRepeatCounts(store, NOW, 5 * MIN), { show_visual_example: 1 });
  assert.deepEqual(recentReplanRepeatCounts(store, NOW, 1), { show_visual_example: 1 });
  assert.deepEqual(recentReplanRepeatCounts(store, new Date('bad')), {});
  assert.deepEqual(recentReplanRepeatCounts(null, NOW), {});
  assert.deepEqual(recentReplanRepeatCounts('bad', NOW), {});
  assert.equal(REPLAN_USAGE_WINDOW_MS, 30 * 60_000);
});

test('预算上限：最多 60 条、保留最近记录、migrate 去重并清洗坏条目', () => {
  let store = emptyReplanUsageStore();
  for (let index = 0; index < 65; index += 1) {
    const result = recordReplanUsage(store, {
      strategyId: 'show_visual_example', activityKey: 'k', decisionId: `d-${index}`,
    }, at(-(65 - index) * 1000));
    assert.ok(result);
    store = result.store;
  }
  assert.equal(store.entries.length, MAX_REPLAN_USAGE_ENTRIES);
  assert.equal(MAX_REPLAN_USAGE_ENTRIES, 60);
  assert.equal(store.entries[0].decisionId, 'd-5');
  assert.equal(store.entries.at(-1).decisionId, 'd-64');
  assert.equal(recentReplanRepeatCounts(store, NOW).show_visual_example, 60);

  const dirty = {
    version: 1,
    entries: [
      null,
      store.entries[0],
      { ...store.entries[0] },
      { id: 'bad-strategy', strategyId: 'shorten_sentence', activityKey: 'k', decisionId: null, appliedAt: NOW.toISOString() },
      { id: 'bad-date', strategyId: 'show_visual_example', activityKey: 'k', decisionId: null, appliedAt: 'nope' },
      { id: 'no-activity', strategyId: 'show_visual_example', activityKey: '', decisionId: null, appliedAt: NOW.toISOString() },
      store.entries[1],
      42,
    ],
  };
  const migrated = migrateReplanUsageStore(dirty);
  assert.deepEqual(migrated.entries.map((entry) => entry.id), [store.entries[0].id, store.entries[1].id]);
  assert.deepEqual(migrateReplanUsageStore(JSON.stringify({ version: 1, entries: migrated.entries })), migrated);
  for (const bad of [null, undefined, 42, [], {}, { version: 2, entries: [] }, { version: 1, entries: 'x' }, 'not json']) {
    assert.deepEqual(migrateReplanUsageStore(bad), emptyReplanUsageStore());
  }
});

test('load/save：往返、异常/损坏存储安全；无浏览器环境不抛错', () => {
  let store = emptyReplanUsageStore();
  const recorded = recordReplanUsage(store, { strategyId: 'show_visual_example', activityKey: 'unit-23::words', decisionId: 'td-9' }, NOW);
  assert.ok(recorded);
  store = recorded.store;
  const storage = memoryStorage();
  assert.equal(saveReplanUsageStore(store, storage), true);
  const raw = storage.getItem(SESSION_REPLAN_USAGE_STORAGE_KEY);
  assert.ok(raw);
  assert.deepEqual(loadReplanUsageStore(storage), store);
  assert.equal(storage.getItem(SESSION_REPLAN_USAGE_STORAGE_KEY), raw, 'load 不写入');

  const throwing = { getItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  assert.deepEqual(loadReplanUsageStore(throwing), emptyReplanUsageStore());
  assert.equal(saveReplanUsageStore(store, throwing), false);
  assert.equal(saveReplanUsageStore({ version: 2, entries: [] }, storage), false);
  assert.equal(saveReplanUsageStore(null, storage), false);
  assert.equal(SESSION_REPLAN_USAGE_VERSION, 1);

  const badStorage = memoryStorage();
  badStorage.setItem(SESSION_REPLAN_USAGE_STORAGE_KEY, '{bad json');
  assert.deepEqual(loadReplanUsageStore(badStorage), emptyReplanUsageStore());
  badStorage.setItem(SESSION_REPLAN_USAGE_STORAGE_KEY, JSON.stringify({ version: 99, entries: [] }));
  assert.deepEqual(loadReplanUsageStore(badStorage), emptyReplanUsageStore());
  assert.deepEqual(loadReplanUsageStore(null), emptyReplanUsageStore());
  assert.equal(saveReplanUsageStore(store, null), false);
});

test('selection：可记录模型/回退来源，校验后持久化；migrate 保留合法、丢弃坏 selection 但保留条目', () => {
  const selection = {
    mode: 'model', candidateIds: ['c1', 'c2'], chosenCandidateId: 'c2',
    promptVersion: 'replan-p1', model: 'planner-test',
  };
  const recorded = recordReplanUsage(emptyReplanUsageStore(), {
    strategyId: 'repeat_same_prompt', activityKey: 'k', decisionId: 'd-model', selection,
  }, NOW);
  assert.ok(recorded);
  assert.deepEqual(recorded.entry.selection, selection);
  const migrated = migrateReplanUsageStore(JSON.parse(JSON.stringify(recorded.store)));
  assert.deepEqual(migrated, recorded.store);

  for (const bad of [
    { mode: 'unknown', candidateIds: ['c1'], chosenCandidateId: 'c1' },
    { mode: 'model', candidateIds: ['c9'], chosenCandidateId: 'c9' },
    { mode: 'model', candidateIds: ['c1'], chosenCandidateId: 'c2' },
    { mode: 'model', candidateIds: ['c1', 'c1'], chosenCandidateId: 'c1' },
    { mode: 'model', candidateIds: [], chosenCandidateId: 'c1' },
  ]) {
    assert.equal(recordReplanUsage(emptyReplanUsageStore(), {
      strategyId: 'repeat_same_prompt', activityKey: 'k', decisionId: 'd-bad', selection: bad,
    }, NOW), null, JSON.stringify(bad));
  }

  const dirty = { version: 1, entries: [{ ...recorded.entry, selection: { mode: 'bad' } }] };
  const cleaned = migrateReplanUsageStore(dirty);
  assert.equal(cleaned.entries.length, 1);
  assert.equal('selection' in cleaned.entries[0], false);
});
