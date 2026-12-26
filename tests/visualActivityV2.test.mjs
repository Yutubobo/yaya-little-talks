import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTutorV2Service } from '../server/tutorV2Service.mjs';
import {
  buildVisualActivityV2,
  imagePathForObject,
  VISUAL_ACTIVITY_IMAGE_PATHS,
  VISUAL_ACTIVITY_V2_POLICY_VERSION,
} from '../shared/visualActivityV2.ts';

const NOW = new Date('2026-12-25T08:00:00.000Z');

const concepts = [
  { conceptId: 'word:apple', title: 'Apple', kind: 'word', labels: { en: 'apple', zh: '苹果' } },
  { conceptId: 'word:banana', title: 'Banana', kind: 'word', labels: { en: 'banana', zh: '香蕉' } },
  { conceptId: 'word:cat', title: 'Cat', kind: 'word', labels: { en: 'cat', zh: '猫' } },
  { conceptId: 'word:towel', title: 'Towel', kind: 'word', labels: { en: 'towel', zh: '毛巾' } },
  { conceptId: 'sentence:hello-yaya', title: 'Hello! I am Yaya today.', kind: 'sentence' },
];

function request(text, sessionId = 'visual-session', inputType = 'text', context = {}) {
  return {
    learnerId: 'learner-visual',
    sessionId,
    input: { type: inputType, text },
    context: {
      concepts,
      knowledgeStates: [{
        conceptId: 'word:apple',
        status: 'likely_mastered',
        masteryEstimate: 0.82,
        evidenceCount: 4,
      }],
      ageMonths: 36,
      ...context,
    },
  };
}

function serviceWith(env = {}, options = {}) {
  return createTutorV2Service((name) => ({
    YAYA_TUTOR_V2_ENABLED: '1',
    ...env,
  }[name]), { now: () => NOW, ...options });
}

test('visual activity builder returns three safe deterministic emoji choices and fails closed', () => {
  const activity = buildVisualActivityV2({ concepts, targetConceptId: 'word:apple', turnId: 'turn-a' });
  assert.ok(activity);
  assert.equal(activity.policyVersion, VISUAL_ACTIVITY_V2_POLICY_VERSION);
  assert.equal(activity.kind, 'visual_choice');
  assert.equal(activity.modality, 'text+emoji+image');
  assert.equal(activity.prompt, 'Find the apple!');
  assert.equal(activity.targetConceptId, 'word:apple');
  assert.equal(activity.options.length, 3);
  assert.equal(new Set(activity.options.map((option) => option.optionId)).size, 3);
  assert.equal(new Set(activity.options.map((option) => option.conceptId)).size, 3);
  assert.equal(activity.options.filter((option) => option.conceptId === 'word:apple').length, 1);
  assert.deepEqual(new Set(activity.options.map((option) => option.conceptId)), new Set(['word:apple', 'word:banana', 'word:cat']));
  for (const option of activity.options) {
    assert.ok(option.visual.length > 0);
    assert.ok(option.label.length > 0);
    assert.ok(option.imagePath === null || option.imagePath.startsWith('/activity-v2/'));
    assert.equal(JSON.stringify(option).includes('http'), false);
    assert.deepEqual(Object.keys(option).sort(), ['conceptId', 'imagePath', 'label', 'optionId', 'visual']);
  }
  assert.equal(activity.options.find((option) => option.conceptId === 'word:apple').imagePath, '/activity-v2/apple.svg');
  assert.equal(activity.options.find((option) => option.conceptId === 'word:banana').imagePath, '/activity-v2/banana.svg');
  assert.equal(activity.options.find((option) => option.conceptId === 'word:cat').imagePath, '/activity-v2/cat.svg');
  assert.equal(activity.audioAsset, null);
  assert.equal(activity.providerCalls, 0);
  assert.equal(activity.notMastery, true);
  assert.deepEqual(activity, buildVisualActivityV2({ concepts, targetConceptId: 'word:apple', turnId: 'turn-a' }));

  assert.equal(buildVisualActivityV2({ concepts, targetConceptId: 'word:towel', turnId: 'turn-a' }), null, 'no emoji means fail closed');
  assert.equal(buildVisualActivityV2({ concepts, targetConceptId: 'sentence:hello-yaya', turnId: 'turn-a' }), null);
  assert.equal(buildVisualActivityV2({ concepts, targetConceptId: 'word:missing', turnId: 'turn-a' }), null);
  assert.equal(buildVisualActivityV2({ concepts: concepts.slice(0, 2), targetConceptId: 'word:apple', turnId: 'turn-a' }), null, 'needs two distractors');
  assert.equal(buildVisualActivityV2({ concepts: [{ conceptId: 'word:apple', title: 'Apple', kind: 'sentence' }, ...concepts.slice(1)], targetConceptId: 'word:apple', turnId: 'turn-a' }), null);
  assert.equal(buildVisualActivityV2({ concepts: 'bad', targetConceptId: 'word:apple', turnId: 'turn-a' }), null);
});

test('visual activity uses only the project-owned local SVG allowlist with no scripts or external media', () => {
  const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
  const entries = Object.entries(VISUAL_ACTIVITY_IMAGE_PATHS);
  assert.equal(entries.length, 7);
  for (const [id, path] of entries) {
    assert.match(path, /^\/activity-v2\/[a-z]+\.svg$/);
    assert.equal(path.includes('..'), false);
    assert.equal(imagePathForObject(id), path);
    const file = join(repoRoot, 'public', path.slice(1));
    assert.equal(existsSync(file), true, `missing SVG asset ${path}`);
    const svg = readFileSync(file, 'utf8');
    assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 120 120"/);
    assert.match(svg, /role="img"/);
    for (const forbidden of ['<script', '<foreignObject', '<image', 'href="http', 'https://', 'url(', 'onload=']) {
      assert.equal(svg.includes(forbidden), false, `${path} must not contain ${forbidden}`);
    }
  }
  assert.equal(imagePathForObject('  Apple '), '/activity-v2/apple.svg');
  assert.equal(imagePathForObject('towel'), null);
  assert.equal(imagePathForObject('not-a-real-word'), null);
  assert.equal(imagePathForObject(undefined), null);
  const activity = buildVisualActivityV2({ concepts, targetConceptId: 'word:apple', turnId: 'turn-assets' });
  const withImage = activity.options.filter((option) => option.imagePath !== null);
  assert.equal(withImage.length, 3);
  assert.equal(withImage.every((option) => option.imagePath.startsWith('/activity-v2/')), true);
});

test('visual activity is separately default off, preserves core fields and records choices as supported choice evidence', async () => {
  const off = serviceWith();
  const on = serviceWith({ YAYA_ACTIVITY_V2_ENABLED: '1' });
  const offTeach = await off.turn(request('教我 apple', 'flag-parity'));
  const onTeach = await on.turn(request('教我 apple', 'flag-parity'));
  assert.equal(offTeach.status, 200);
  assert.equal(onTeach.status, 200);
  assert.equal('activityV2' in offTeach.body, false);
  assert.equal('activityV2' in onTeach.body, true);
  const { activityV2, ...onCore } = onTeach.body;
  assert.deepEqual(onCore, offTeach.body, 'activity attachment must not change the core turn');
  assert.equal(activityV2.providerCalls, 0);
  assert.equal(activityV2.notMastery, true);
  assert.equal(activityV2.options.length, 3);
  assert.equal(activityV2.options[0].visual.length > 0, true);

  const wrong = await on.turn(request('Banana', 'flag-parity', 'activity_choice'));
  assert.equal(wrong.status, 200);
  assert.equal(wrong.body.intent, 'answer');
  assert.equal(wrong.body.action, 'hint');
  assert.equal(wrong.body.evidenceProposal.kind, 'attempt');
  assert.equal(wrong.body.evidenceProposal.evidenceType, 'choice');
  assert.equal(wrong.body.evidenceProposal.outcome, 'incorrect');
  assert.equal(wrong.body.evidenceProposal.countsAsCorrectEvidence, false);
  assert.equal(wrong.body.evidenceProposal.independent, false);
  assert.equal(wrong.body.evidenceProposal.supported, false);
  assert.equal(wrong.body.state.pending.attempts, 1);
  assert.equal('activityV2' in wrong.body, true, 'a wrong visual choice keeps the same word scaffold available');

  const correct = await on.turn(request('Apple', 'flag-parity', 'activity_choice'));
  assert.equal(correct.status, 200);
  assert.equal(correct.body.action, 'encourage');
  assert.equal(correct.body.evidenceProposal.kind, 'attempt');
  assert.equal(correct.body.evidenceProposal.evidenceType, 'choice');
  assert.equal(correct.body.evidenceProposal.outcome, 'correct');
  assert.equal(correct.body.evidenceProposal.countsAsCorrectEvidence, true);
  assert.equal(correct.body.evidenceProposal.independent, false, 'a visual hit is not independent spoken repetition');
  assert.equal(correct.body.evidenceProposal.supported, true, 'correct choice is recorded as scaffolded/supported');
  assert.equal(correct.body.evidenceProposal.confidence, 0.45);
  assert.equal(correct.body.state.pending, null);
  assert.equal('activityV2' in correct.body, false, 'no activity remains after the pending target is cleared');

  const disabled = await serviceWith({ YAYA_TUTOR_V2_ENABLED: '0', YAYA_ACTIVITY_V2_ENABLED: '1' })
    .turn(request('教我 apple', 'flag-disabled'));
  assert.equal(disabled.status, 503);
  assert.equal(disabled.body.error.code, 'tutor_disabled');
});

test('visual-choice retry does not loop and never promotes supported point-and-click to independent recall', async () => {
  const service = serviceWith({
    YAYA_ACTIVITY_V2_ENABLED: '1',
    YAYA_TUTOR_STRATEGY_V2_ENABLED: '1',
    YAYA_TUTOR_STRATEGY_EXECUTION_V2_ENABLED: '1',
  });
  const session = 'choice-retry';
  const teach = await service.turn(request('教我 apple', session));
  assert.equal(teach.body.activityV2.kind, 'visual_choice');
  assert.equal(teach.body.state.pending.attempts, 0);

  const first = await service.turn(request('Apple', session, 'activity_choice'));
  assert.equal(first.body.evidenceProposal.evidenceType, 'choice');
  assert.equal(first.body.evidenceProposal.independent, false);
  assert.equal(first.body.evidenceProposal.supported, true);
  assert.equal(first.body.strategyV2.nextStrategy, 'supported_retry');
  assert.equal(first.body.strategyExecution.retryScheduled, true);
  assert.equal(first.body.state.pending.supportedRetryUsed, true);
  assert.equal(first.body.state.pending.attempts, 1);
  assert.equal(first.body.action, 'hint');
  assert.match(first.body.responseText, /try it once more by yourself/);
  assert.equal('activityV2' in first.body, true);

  const second = await service.turn(request('Apple', session, 'activity_choice'));
  assert.equal(second.body.evidenceProposal.evidenceType, 'choice');
  assert.equal(second.body.evidenceProposal.outcome, 'correct');
  assert.equal(second.body.evidenceProposal.independent, false);
  assert.equal(second.body.evidenceProposal.supported, true);
  assert.equal(second.body.strategyExecution.retryScheduled, false);
  assert.match(second.body.strategyExecution.rationale.join(' '), /额度已用尽/);
  assert.equal(second.body.state.pending, null);
  assert.equal(second.body.action, 'encourage');
  assert.equal('activityV2' in second.body, false);
  assert.equal(JSON.stringify(second.body.state).includes('Apple'), false, 'state keeps IDs/counts, not selected text');
});

test('activity attaches only to pending word repeat opportunities, not recall, sentences, chat or cleared targets', async () => {
  const service = serviceWith({ YAYA_ACTIVITY_V2_ENABLED: '1' });

  const sentence = await service.turn(request('教我 Hello! I am Yaya today.', 'sentence-session'));
  assert.equal(sentence.body.targetConceptIds[0], 'sentence:hello-yaya');
  assert.equal('activityV2' in sentence.body, false);

  const practiceRequest = { ...request('我想练一练', 'recall-session'), mode: 'practice' };
  const recall = await service.turn(practiceRequest);
  assert.equal(recall.body.intent, 'practice');
  assert.equal(recall.body.state.pending.expectedEvidenceType, 'recall');
  assert.equal('activityV2' in recall.body, false, 'a visual choice must not satisfy recall evidence');

  const chat = await service.turn(request('你好', 'chat-session'));
  assert.equal(chat.body.intent, 'chat');
  assert.equal('activityV2' in chat.body, false);

  const teach = await service.turn(request('教我 apple', 'cleared-session'));
  assert.equal('activityV2' in teach.body, true);
  const answered = await service.turn(request('apple', 'cleared-session', 'text'));
  assert.equal(answered.body.evidenceProposal.independent, true);
  assert.equal(answered.body.state.pending, null);
  assert.equal('activityV2' in answered.body, false);
});

test('visual activity carries no raw child input or audio URL and rejects choice input without a pending target', async () => {
  const service = serviceWith({ YAYA_ACTIVITY_V2_ENABLED: '1' });
  const raw = 'raw-child-utterance-must-not-leak';
  const teach = await service.turn(request('教我 apple', 'privacy-activity'));
  const payload = JSON.stringify(teach.body.activityV2);
  assert.equal(payload.includes(raw), false);
  assert.equal(payload.includes('"audioUrl"'), false);
  assert.equal(payload.includes('"transcript"'), false);
  assert.equal(teach.body.activityV2.audioAsset, null);

  const stray = await service.turn(request(raw, 'stray-choice', 'activity_choice'));
  assert.equal(stray.status, 200);
  assert.equal(stray.body.intent, 'clarify');
  assert.equal('activityV2' in stray.body, false);
  assert.equal(JSON.stringify(stray.body).includes(raw), false);
});
