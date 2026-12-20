import test from 'node:test';
import assert from 'node:assert/strict';
import {
  SAFETY_STORAGE_KEY,
  acknowledgeSafetyEvent,
  appendSafetyEvent,
  classifyProfanity,
  emptySafetyLog,
  loadSafetyLog,
  migrateSafetyLog,
  pendingSafetyEvents,
  saveSafetyLog,
} from '../src/lib/safety.ts';

test('脏话词表保守匹配中英文明确用语，不把单字或正常词语误判', () => {
  assert.deepEqual(classifyProfanity('What the fuck are you doing?'), { matched: true, categories: ['sexual'] });
  assert.deepEqual(classifyProfanity('You are an asshole.'), { matched: true, categories: ['insult'] });
  assert.deepEqual(classifyProfanity('Shut up, bitch!'), { matched: true, categories: ['insult'] });
  assert.deepEqual(classifyProfanity('他 妈 的，别吵'), { matched: true, categories: ['sexual'] });
  assert.deepEqual(classifyProfanity('你这个傻B'), { matched: true, categories: ['insult'] });
  assert.deepEqual(classifyProfanity('草泥马'), { matched: true, categories: ['slur'] });
  for (const safe of ['', '小朋友在操作玩具', '妈妈的杯子', '草地上的马', 'classic Scunthorpe', 'I like apples.']) {
    assert.deepEqual(classifyProfanity(safe), { matched: false, categories: [] }, safe);
  }
});

test('安全事件不保存原始转写，可按家长确认清除待处理状态', () => {
  let log = emptySafetyLog();
  let result = appendSafetyEvent(log, {
    kind: 'profanity_text', severity: 'pause', source: 'transcript', categories: ['sexual'],
  }, new Date('2026-12-20T11:00:00.000Z'));
  assert.ok(result);
  log = result.log;
  assert.equal(result.event.kind, 'profanity_text');
  assert.equal(result.event.acknowledged, false);
  assert.equal(JSON.stringify(log).includes('fuck'), false);
  assert.equal(JSON.stringify(log).includes('你好'), false);
  assert.equal(pendingSafetyEvents(log).length, 1);
  log = acknowledgeSafetyEvent(log, result.event.id);
  assert.equal(pendingSafetyEvents(log).length, 0);
  assert.equal(acknowledgeSafetyEvent(log, result.event.id), log);

  result = appendSafetyEvent(log, {
    kind: 'possible_cry_like', severity: 'pause', source: 'local_audio', durationMs: 2400, peakDbfs: -15.24,
  }, new Date('2026-12-20T11:01:00.000Z'));
  assert.ok(result);
  assert.equal(result.event.durationMs, 2400);
  assert.equal(result.event.peakDbfs, -15.2);
  log = result.log;
  assert.equal(log.events.length, 2);
  assert.equal(appendSafetyEvent(log, { kind: 'unknown', severity: 'notice', source: 'local_audio' }), null);
});

test('安全日志可持久化、损坏字段回退且只保留有限事件', () => {
  const storage = { values: new Map(), getItem(key) { return this.values.get(key) ?? null; }, setItem(key, value) { this.values.set(key, value); } };
  const now = new Date('2026-12-20T11:00:00.000Z');
  let log = emptySafetyLog();
  for (let index = 0; index < 4; index += 1) {
    log = appendSafetyEvent(log, { kind: 'loud_sound', severity: 'notice', source: 'local_audio', durationMs: 1100, peakDbfs: -5 }, new Date(now.getTime() + index * 1000)).log;
  }
  assert.equal(saveSafetyLog(log, storage), true);
  assert.deepEqual(loadSafetyLog(storage), log);
  const migrated = migrateSafetyLog(JSON.stringify({
    version: 1,
    nextSeq: 10,
    events: [
      { id: 'bad', at: 'bad', kind: 'loud_sound' },
      { id: 'ok', at: now.toISOString(), kind: 'possible_cry_like', severity: 'notice', acknowledged: true, categories: ['sexual', 'bad'] },
    ],
  }));
  assert.equal(migrated.events.length, 1);
  assert.equal(migrated.events[0].acknowledged, true);
  assert.deepEqual(migrated.events[0].categories, ['sexual']);
  assert.equal(migrated.nextSeq, 10);
  assert.deepEqual(migrateSafetyLog('{broken'), emptySafetyLog());
  assert.deepEqual(loadSafetyLog({ getItem() { throw new Error('blocked'); } }), emptySafetyLog());
  assert.equal(saveSafetyLog(log, null), false);
  assert.equal(storage.values.has(SAFETY_STORAGE_KEY), true);
});
