import test from 'node:test';
import assert from 'node:assert/strict';
import { createTutorV2Service } from '../server/tutorV2Service.mjs';
import {
  advanceNarrativeV2,
  detectNarrativeKind,
  getNarrativeV2,
  NARRATIVE_V2_POLICY_VERSION,
  NARRATIVE_V2_SCRIPTS,
  startNarrativeV2,
} from '../shared/narrativeV2.ts';

const NOW = new Date('2026-12-25T09:00:00.000Z');

function request(text, sessionId = 'narrative-session', inputType = 'text') {
  return {
    learnerId: 'learner-narrative',
    sessionId,
    input: { type: inputType, text },
    context: {
      concepts: [{ conceptId: 'word:apple', title: 'Apple', kind: 'word', labels: { en: 'apple', zh: '苹果' } }],
      knowledgeStates: [{ conceptId: 'word:apple', status: 'unknown', masteryEstimate: 0, evidenceCount: 0 }],
      ageMonths: 30,
    },
  };
}

function serviceWith(env = {}) {
  return createTutorV2Service((name) => ({
    YAYA_TUTOR_V2_ENABLED: '1',
    ...env,
  }[name]), { now: () => NOW });
}

test('narrative scripts are original bounded DAGs with deterministic branching and safe metadata', () => {
  assert.equal(detectNarrativeKind('给我讲个故事吧'), 'story');
  assert.equal(detectNarrativeKind('tell me a story'), 'story');
  assert.equal(detectNarrativeKind('我们来角色扮演吧'), 'roleplay');
  assert.equal(detectNarrativeKind('roleplay: bakery'), 'roleplay');
  assert.equal(detectNarrativeKind('教我 apple'), null);
  assert.equal(detectNarrativeKind(''), null);

  assert.equal(NARRATIVE_V2_SCRIPTS.length, 2);
  for (const script of NARRATIVE_V2_SCRIPTS) {
    const started = startNarrativeV2(script.kind);
    assert.ok(started);
    assert.equal(started.info.policyVersion, NARRATIVE_V2_POLICY_VERSION);
    assert.equal(started.info.narrativeId, script.narrativeId);
    assert.equal(started.info.stepNumber, 1);
    assert.equal(started.info.totalSteps, 3);
    assert.equal(started.info.completed, false);
    assert.equal(started.info.choices.length, 2);
    assert.equal(started.info.audioAsset, null);
    assert.equal(started.info.providerCalls, 0);
    assert.equal(started.info.notMastery, true);
    assert.deepEqual(getNarrativeV2(started.state), started.info);
    const serialized = JSON.stringify(started.info);
    assert.equal(serialized.includes('http'), false);
    assert.equal(serialized.includes('audioUrl'), false);
    assert.equal(serialized.includes('transcript'), false);
    assert.deepEqual(Object.keys(started.info.choices[0]).sort(), ['choiceId', 'label', 'translation']);
  }

  const story = startNarrativeV2('story');
  assert.equal(story.info.title, 'The Little Seed');
  const sprout = advanceNarrativeV2(story.state, 'water');
  assert.ok(sprout);
  assert.equal(sprout.state.stepId, 'sprout');
  assert.equal(sprout.info.stepNumber, 2);
  assert.equal(sprout.info.completed, false);
  assert.match(sprout.info.text, /green leaf/);
  const bloom = advanceNarrativeV2(sprout.state, 'smile');
  assert.ok(bloom);
  assert.equal(bloom.state, null);
  assert.equal(bloom.info.completed, true);
  assert.equal(bloom.info.stepNumber, 3);
  assert.deepEqual(bloom.info.choices, []);
  assert.match(bloom.info.text, /The end/);
  assert.equal(advanceNarrativeV2(story.state, 'not-a-choice'), null);
  assert.equal(getNarrativeV2({ narrativeId: 'missing', kind: 'story', stepId: 'wake' }), null);
  assert.equal(getNarrativeV2({ ...story.state, kind: 'roleplay' }), null);

  const roleplay = startNarrativeV2('roleplay');
  assert.equal(roleplay.info.title, 'At the Bakery');
  const apple = advanceNarrativeV2(roleplay.state, 'apple');
  const bread = advanceNarrativeV2(roleplay.state, 'bread');
  assert.ok(apple && bread);
  assert.equal(apple.state.stepId, 'pack_apple');
  assert.equal(bread.state.stepId, 'pack_bread');
  assert.notEqual(apple.info.text, bread.info.text);
  const bye = advanceNarrativeV2(bread.state, 'thanks');
  assert.ok(bye);
  assert.equal(bye.info.completed, true);
  assert.equal(bye.state, null);
  assert.match(bye.info.text, /kind customer/);
});

test('narrative flag is separately default off; narrative_choice without an active narrative only clarifies', async () => {
  const off = serviceWith();
  const on = serviceWith({ YAYA_NARRATIVE_V2_ENABLED: '1' });
  const offStory = await off.turn(request('讲个故事', 'flag-parity'));
  const onStory = await on.turn(request('讲个故事', 'flag-parity'));
  assert.equal(offStory.status, 200);
  assert.equal(onStory.status, 200);
  assert.equal('narrativeV2' in offStory.body, false);
  assert.equal('narrative' in offStory.body.state, false);
  assert.equal(offStory.body.action, 'story');
  assert.match(offStory.body.responseText, /Let's make up a tiny story/);
  assert.equal('narrativeV2' in onStory.body, true);
  assert.equal(onStory.body.action, 'story');
  assert.equal(onStory.body.responseText, 'Once upon a time, a little seed woke up in the warm sun.');
  assert.equal(onStory.body.narrativeV2.title, 'The Little Seed');
  assert.equal(onStory.body.state.narrative.narrativeId, 'story:little-seed');
  assert.equal(onStory.body.state.narrative.stepId, 'wake');
  assert.equal(onStory.body.evidenceProposal, undefined);
  assert.equal(onStory.body.masteryBefore, undefined);
  assert.equal(onStory.body.decision.retrieval.requested, false);
  assert.equal(onStory.body.decision.token.providerCalls, 0);

  const disabled = await serviceWith({ YAYA_TUTOR_V2_ENABLED: '0', YAYA_NARRATIVE_V2_ENABLED: '1' })
    .turn(request('给我讲个故事', 'flag-disabled'));
  assert.equal(disabled.status, 503);
  assert.equal(disabled.body.error.code, 'tutor_disabled');

  const stray = await on.turn(request('water', 'stray-choice', 'narrative_choice'));
  assert.equal(stray.status, 200);
  assert.equal(stray.body.intent, 'clarify');
  assert.equal('narrativeV2' in stray.body, false);
  assert.equal(stray.body.state.narrative, undefined);

  const offChoice = await off.turn(request('water', 'off-choice', 'narrative_choice'));
  assert.equal(offChoice.body.intent, 'clarify');
  assert.equal('narrativeV2' in offChoice.body, false);
});

test('a story runs through original choices to completion without evidence or mastery claims', async () => {
  const service = serviceWith({ YAYA_NARRATIVE_V2_ENABLED: '1' });
  const session = 'story-flow';
  const start = await service.turn(request('给我讲个故事', session));
  assert.equal(start.body.inputType, 'text');
  assert.equal(start.body.narrativeV2.stepId, 'wake');
  assert.equal(start.body.nextStep, 'story');
  assert.equal(start.body.state.narrative.stepId, 'wake');
  assert.equal(start.body.state.pending, null);

  const water = await service.turn(request('water', session, 'narrative_choice'));
  assert.equal(water.status, 200);
  assert.equal(water.body.inputType, 'narrative_choice');
  assert.equal(water.body.intent, 'chat');
  assert.equal(water.body.action, 'story');
  assert.equal(water.body.narrativeV2.stepId, 'sprout');
  assert.equal(water.body.narrativeV2.stepNumber, 2);
  assert.equal(water.body.state.narrative.stepId, 'sprout');
  assert.equal(water.body.evidenceProposal, undefined);
  assert.equal(water.body.masteryBefore, undefined);
  assert.equal(water.body.decision.token.providerCalls, 0);
  assert.equal(JSON.stringify(water.body.state).includes('"water"'), false, 'choice ID is not persisted as raw input');
  assert.equal(JSON.stringify(water.body.narrativeV2).includes('"water"'), false, 'past choice is not repeated in metadata');

  const bloom = await service.turn(request('smile', session, 'narrative_choice'));
  assert.equal(bloom.status, 200);
  assert.equal(bloom.body.action, 'story');
  assert.equal(bloom.body.narrativeV2.stepId, 'bloom');
  assert.equal(bloom.body.narrativeV2.completed, true);
  assert.equal(bloom.body.narrativeV2.stepNumber, 3);
  assert.equal(bloom.body.narrativeV2.choices.length, 0);
  assert.equal(bloom.body.nextStep, undefined);
  assert.equal(bloom.body.state.phase, 'complete');
  assert.equal(bloom.body.state.narrative, undefined);
  assert.equal(bloom.body.evidenceProposal, undefined);
  assert.equal(bloom.body.masteryBefore, undefined);

  const afterEnd = await service.turn(request('smile', session, 'narrative_choice'));
  assert.equal(afterEnd.body.intent, 'clarify');
  assert.equal('narrativeV2' in afterEnd.body, false);
  assert.equal(afterEnd.body.state.narrative, undefined);
});

test('roleplay branches differ and any unrelated turn cancels the active narrative pointer', async () => {
  const service = serviceWith({ YAYA_NARRATIVE_V2_ENABLED: '1' });

  const bread = await service.turn(request('我们来角色扮演吧', 'roleplay-bread'));
  assert.equal(bread.body.action, 'roleplay');
  assert.equal(bread.body.narrativeV2.kind, 'roleplay');
  assert.equal(bread.body.narrativeV2.title, 'At the Bakery');
  assert.equal(bread.body.narrativeV2.stepId, 'greet');
  assert.equal(bread.body.evidenceProposal, undefined);
  const packedBread = await service.turn(request('bread', 'roleplay-bread', 'narrative_choice'));
  assert.equal(packedBread.body.narrativeV2.stepId, 'pack_bread');
  assert.match(packedBread.body.narrativeV2.text, /warm loaf of bread/);
  const goodbye = await service.turn(request('thanks', 'roleplay-bread', 'narrative_choice'));
  assert.equal(goodbye.body.narrativeV2.completed, true);
  assert.match(goodbye.body.narrativeV2.text, /kind customer/);
  assert.equal(goodbye.body.evidenceProposal, undefined);
  assert.equal(goodbye.body.masteryBefore, undefined);

  const apple = await service.turn(request('角色扮演', 'roleplay-apple'));
  const packedApple = await service.turn(request('apple', 'roleplay-apple', 'narrative_choice'));
  assert.equal(packedApple.body.narrativeV2.stepId, 'pack_apple');
  assert.match(packedApple.body.narrativeV2.text, /crunchy apple/);
  assert.notEqual(packedApple.body.narrativeV2.text, packedBread.body.narrativeV2.text);

  const cancelled = await service.turn(request('你好', 'roleplay-apple'));
  assert.equal(cancelled.body.intent, 'chat');
  assert.equal('narrativeV2' in cancelled.body, false);
  assert.equal(cancelled.body.state.narrative, undefined);
  const deadChoice = await service.turn(request('thanks', 'roleplay-apple', 'narrative_choice'));
  assert.equal(deadChoice.body.intent, 'clarify');
  assert.equal('narrativeV2' in deadChoice.body, false);
});

test('invalid narrative choices re-prompt without echoing raw input or advancing state', async () => {
  const service = serviceWith({ YAYA_NARRATIVE_V2_ENABLED: '1' });
  const session = 'invalid-choice';
  const start = await service.turn(request('讲个故事', session));
  const raw = 'raw-child-utterance-not-a-choice';
  const invalid = await service.turn(request(raw, session, 'narrative_choice'));
  assert.equal(invalid.status, 200);
  assert.equal(invalid.body.strategyId, undefined);
  assert.equal(invalid.body.decision.strategyId, 'narrative-v2-reprompt');
  assert.match(invalid.body.responseText, /Pick one of the choices/);
  assert.equal(invalid.body.narrativeV2.stepId, 'wake');
  assert.equal(invalid.body.narrativeV2.stepNumber, 1);
  assert.equal(invalid.body.state.narrative.stepId, 'wake');
  assert.equal(JSON.stringify(invalid.body).includes(raw), false);
  assert.equal(JSON.stringify(invalid.body.narrativeV2).includes('http'), false);
  assert.equal(invalid.body.narrativeV2.audioAsset, null);
  assert.equal(invalid.body.narrativeV2.providerCalls, 0);
  assert.equal(invalid.body.narrativeV2.notMastery, true);

  const valid = await service.turn(request('sing', session, 'narrative_choice'));
  assert.equal(valid.body.narrativeV2.stepId, 'sprout');
  assert.equal(valid.body.narrativeV2.stepNumber, 2);
});
