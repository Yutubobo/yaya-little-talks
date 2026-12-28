import test from 'node:test';
import assert from 'node:assert/strict';
import { runTutorV2Turn, validateTutorV2Request } from '../shared/tutorV2.ts';

const NOW = new Date('2026-12-28T00:00:00.000Z');
const APPLE = { conceptId: 'word:apple', title: 'Apple', kind: 'word', labels: { en: 'apple', zh: '苹果' } };

function request(text, turnId) {
  return {
    learnerId: 'control-intent-learner',
    sessionId: 'control-intent-session',
    turnId,
    input: { type: 'text', text },
    mode: 'interactive',
    context: { concepts: [APPLE], ageMonths: 36 },
  };
}

async function run(text, turnId, previous = null) {
  const checked = validateTutorV2Request(request(text, turnId));
  assert.equal(checked.ok, true, JSON.stringify(checked.errors));
  return runTutorV2Turn({
    request: checked.value,
    previous,
    retrieve: async () => ({ status: 200, body: { results: [] } }),
    knowledgeEnabled: false,
    now: NOW,
  });
}

test('pause, refusal and switch-activity phrases win over pending-answer scoring and never emit evidence', async () => {
  const taught = await run('教我 apple', 'control-1');
  assert.equal(taught.state.pending.conceptId, 'word:apple');
  assert.equal(taught.state.pending.attempts, 0);

  const cases = [
    ['换个游戏', 'chat-switch-activity-unavailable'],
    ['换一个游戏吧', 'chat-switch-activity-unavailable'],
    ['不想玩这个了', 'chat-switch-activity-unavailable'],
    ["Let's play something else.", 'chat-switch-activity-unavailable'],
    ['不要继续', 'chat-refusal-pause'],
    ['暂停一下吧', 'chat-refusal-pause'],
    ['先休息一下', 'chat-refusal-pause'],
  ];
  for (const [index, [text, expectedStrategy]] of cases.entries()) {
    const result = await run(text, `control-pending-${index}`, taught.state);
    assert.equal(result.response.intent, 'chat', text);
    assert.equal(result.response.action, 'encourage', text);
    assert.equal(result.response.decision.strategyId, expectedStrategy, text);
    assert.equal('evidenceProposal' in result.response, false, `${text} must not emit answer evidence`);
    assert.equal('masteryBefore' in result.response, false, text);
    assert.equal(result.state.pending, null, text);
    assert.equal(result.state.phase, 'complete', text);
    assert.equal(result.response.decision.retrieval.requested, false, text);
    assert.equal(result.response.decision.token.providerCalls, 0, text);
    assert.ok(result.response.phaseTrace.includes('complete'), text);
    assert.equal(Object.hasOwn(result.state, 'input'), false, 'raw child input must not enter session state');
    if (expectedStrategy === 'chat-switch-activity-unavailable') {
      assert.match(result.response.responseText, /isn't a quick game/i);
      assert.match(result.response.responseText, /pause/i);
      assert.doesNotMatch(result.response.responseText, /let's play|game is starting|started/i);
    }
  }

  const idleSwitch = await run('换个游戏', 'control-idle');
  assert.equal(idleSwitch.response.decision.strategyId, 'chat-switch-activity-unavailable');
  assert.equal('evidenceProposal' in idleSwitch.response, false);
  assert.equal(idleSwitch.state.pending, null);
  assert.equal(idleSwitch.state.phase, 'complete');

  const help = await run('我不会', 'control-help', taught.state);
  assert.equal(help.response.intent, 'answer', 'an inability cue is still a teaching signal');
  assert.equal(help.response.action, 'hint');
  assert.equal(help.response.evidenceProposal.outcome, 'incorrect');
  assert.equal(help.state.pending.attempts, 1, 'help must still count as an attempted answer');

  const switched = await run('换个游戏', 'control-switch', taught.state);
  const restarted = await run('教我 apple', 'control-restart', switched.state);
  assert.equal(restarted.response.intent, 'teach');
  assert.equal(restarted.response.action, 'demonstrate');
  assert.equal(restarted.state.pending.conceptId, 'word:apple');
  assert.equal(restarted.state.pending.attempts, 0);
});
