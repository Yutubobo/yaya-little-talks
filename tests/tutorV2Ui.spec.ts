import { test, expect, type Page } from './fixtures';
import { completeResponse, emitRealtime, installRealtimeHarness, realtimeEvents, startRealtime } from './realtimeHarness';
import { migrateEvidenceLedger } from '../src/lib/evidence';
import { deriveKnowledgeStates } from '../src/lib/learningEvidence';
import { TUTOR_V2_SESSION_RECOVERY_STORAGE_KEY } from '../src/lib/tutorV2SessionRecovery';

async function readEvidenceLedger(page: Page) {
  return migrateEvidenceLedger(await page.evaluate(() => localStorage.getItem('yaya-evidence-v1')));
}

function mockTurn(body: Record<string, any>, index: number) {
  const isVoice = body.input.type === 'voice_transcript';
  return {
    turnId: `mock-turn-${index}`,
    action: isVoice ? 'demonstrate' : 'explain',
    responseText: isVoice ? 'This is "cat". Can you say "cat"?' : 'A mocked V2 explanation.',
    translation: isVoice ? '这是“cat”。你能跟着说一遍吗？' : '这是模拟的 V2 讲解。',
    targetConceptIds: ['word:cat'],
    difficulty: 'easy',
    expectedEvidence: { evidenceType: 'repeat', expectedConceptId: 'word:cat' },
    nextStep: 'ask',
    sourceRefs: isVoice ? [] : [{
      sourceId: 'obsidian:vault-demo:cat', sourceTitle: 'Approved Cat Note', sourceType: 'obsidian',
      headingPath: ['Pets'], chunkId: 'chunk-cat', charStart: 0, charEnd: 16, excerpt: 'A cat can nap.',
    }],
    rationale: isVoice ? '语音转写命中 ConceptGraph 目标。' : '文字演练命中同一个 V2 会话。',
    phaseTrace: ['observe', 'plan', 'teach'],
    inputType: body.input.type,
    intent: isVoice ? 'teach' : 'explain',
    decision: {
      strategyId: 'mock-strategy',
      why: [isVoice ? '这是一个结构化 V2 决策。' : '文字演练与语音共享会话状态。'],
      retrieval: { requested: !isVoice, attempted: !isVoice, used: !isVoice, reason: isVoice ? 'not_requested' : 'ok', resultCount: isVoice ? 0 : 1 },
      graph: { matchedConceptIds: ['word:cat'], selectedConceptId: 'word:cat' },
      token: { providerCalls: 0, estimatedPromptTokens: 30, sourceExcerptChars: isVoice ? 0 : 22, remainingBudget: 2370 },
    },
    ...(isVoice ? {
      strategyV2: {
        policyVersion: 'yaya-tutor-strategy-v2-rules-v1',
        mode: 'advisory_shadow',
        baseDifficulty: 'easy',
        recommendedDifficulty: 'easy',
        difficultyAdjusted: false,
        errorType: 'exposure_only',
        nextStrategy: 'exposure_continue',
        rationale: ['只有讲解/示范曝光，不算答对，也不提升建议难度。'],
        providerCalls: 0,
        notMastery: true,
      },
      evidenceProposal: {
        id: 'mock-turn-1:word:cat:exposure', conceptId: 'word:cat', kind: 'exposure', evidenceType: 'explanation',
        outcome: 'exposed', countsAsCorrectEvidence: false, independent: false, supported: false, confidence: 0.9,
        at: '2026-12-25T02:00:00.000Z', source: 'tutor_v2',
      },
    } : {
      evidenceProposal: {
        id: 'mock-turn-2:word:cat:attempt', conceptId: 'word:cat', kind: 'attempt', evidenceType: 'repeat',
        outcome: 'correct', countsAsCorrectEvidence: true, independent: true, supported: false, confidence: 0.55,
        at: '2026-12-25T02:00:01.000Z', source: 'tutor_v2',
      },
    }),
    state: {
      sessionId: body.sessionId, learnerId: body.learnerId, phase: 'teach', intent: isVoice ? 'teach' : 'answer',
      currentConceptIds: ['word:cat'], recentEvidenceIds: [], retrievedChunkIds: [], memoryIds: [],
      remainingTokenBudget: 2370, schemaVersion: 2, turnCount: index + 1, targetConceptId: 'word:cat',
      pending: null, lastAction: isVoice ? 'demonstrate' : 'explain', lastIntent: isVoice ? 'teach' : 'explain',
      lastRationale: 'mock rationale', lastDifficulty: 'easy', updatedAt: '2026-12-25T02:00:01.000Z',
    },
    ...(isVoice ? {
      readAloudV2: {
        policyVersion: 'yaya-read-aloud-feedback-v2-rules-v1',
        mode: 'text_match_only',
        match: 'target_heard',
        label: '转写包含目标文字',
        message: '这次语音转写里检测到了目标文字；它只代表文字重合，不是发音/音素/声调评分，也不等于已经掌握。',
        pronunciationScored: false,
        audioStored: false,
        transcriptEchoed: false,
        providerCalls: 0,
        notMastery: true,
      },
    } : {}),
    shadow: true,
  };
}

async function enableTutorV2Config(
  page: Page,
  extraFeatures: Record<string, boolean> = {},
  extraConfig: Record<string, unknown> = {},
) {
  await page.route('**/api/config', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({
      configured: true, region: 'cn-beijing', realtimeModel: 'qwen3.8-omni-flash-realtime',
      visionModel: 'qwen3.8-omni-flash', ttsModel: 'qwen3-tts-flash',
      v2Features: { knowledge: false, tutor: true, memory: false, obsidian: false, strategy: true, ...extraFeatures },
      ...extraConfig,
    }),
  }));
}

async function startTutorV2Chat(page: Page, extraFeatures: Record<string, boolean>) {
  await installRealtimeHarness(page);
  await enableTutorV2Config(page, extraFeatures, { liveMode: 'chat' });
  await page.goto('/');
  await page.getByRole('button', { name: '实时', exact: true }).click();
  await page.getByRole('button', { name: '开始和芽芽对话' }).click();
  await expect.poll(() => page.evaluate(() => Boolean((window as unknown as { fakeChannel?: unknown }).fakeChannel))).toBe(true);
  await emitRealtime(page, { type: 'session.created' });
  await expect.poll(async () => (await realtimeEvents(page)).some((event) => event.type === 'session.update')).toBe(true);
  await emitRealtime(page, { type: 'session.updated' });
  await expect(page.getByRole('button', { name: '我在听，直接说' })).toBeVisible();
}

async function expectSpokenText(page: Page, text: string) {
  await expect.poll(async () => (await realtimeEvents(page)).filter((event) => {
    const item = event.item as { content?: Array<{ type?: string; text?: string }> } | undefined;
    return event.type === 'conversation.item.create'
      && item?.content?.[0]?.type === 'input_text'
      && item.content[0].text === text;
  }).length).toBeGreaterThanOrEqual(1);
}

test('Tutor V2 panel is hidden by default when the tutor flag is off', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  await expect(page.getByTestId('tutor-v2-panel')).toHaveCount(0);
});

test('Tutor V2 panel sends text with a bounded context and reports errors', async ({ page }) => {
  await enableTutorV2Config(page);
  let calls = 0;
  await page.route('**/api/teaching/turn', async (route) => {
    calls += 1;
    await route.fulfill({ status: 503, json: { error: { code: 'tutor_unavailable', message: '本地教学回合暂不可用。' } } });
  });
  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  const panel = page.getByTestId('tutor-v2-panel');
  await expect(panel).toContainText('影子模式');
  await expect(panel.getByTestId('tutor-v2-session')).toContainText('tutor-v2-');
  await panel.getByTestId('tutor-v2-input').fill('教我 apple');
  await panel.getByRole('button', { name: '发送演练' }).click();
  await expect(panel.getByRole('alert')).toContainText('本地教学回合暂不可用。');
  expect(calls).toBe(1);
  await expect(panel.getByTestId('tutor-v2-input')).toHaveValue('');
});

test('voice transcript shadow and text exercise share the same V2 session from the settings panel', async ({ page }) => {
  await installRealtimeHarness(page);
  await enableTutorV2Config(page, { readAloudFeedback: true });
  const bodies: Array<Record<string, any>> = [];
  await page.route('**/api/teaching/turn', async (route) => {
    const body = route.request().postDataJSON() as Record<string, any>;
    bodies.push(body);
    await route.fulfill({ status: 200, json: mockTurn(body, bodies.length - 1) });
  });

  await startRealtime(page);
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'cat' });
  await expect.poll(() => bodies.length).toBe(1);
  expect(bodies[0].input).toEqual({ type: 'voice_transcript', text: 'cat' });
  expect(bodies[0].context.concepts.some((concept: { conceptId: string }) => concept.conceptId === 'word:cat')).toBe(true);

  await page.getByRole('button', { name: '家长设置' }).click();
  const panel = page.getByTestId('tutor-v2-panel');
  await expect(panel.getByTestId('tutor-v2-result')).toContainText('This is "cat".');
  await expect(panel.getByTestId('tutor-v2-strategy')).toContainText('Phase 5 教学策略建议（只读影子）');
  await expect(panel.getByTestId('tutor-v2-strategy')).toContainText('只有讲解/示范曝光');
  await expect(panel.getByTestId('tutor-v2-strategy')).toContainText('不写 LearningEvidence/Mastery');
  await expect(panel.getByTestId('tutor-v2-read-aloud')).toContainText('跟读文字反馈（不是发音评分）');
  await expect(panel.getByTestId('tutor-v2-read-aloud')).toContainText('转写包含目标文字');
  await expect(panel.getByTestId('tutor-v2-read-aloud')).toContainText('不写 LearningEvidence/Mastery');
  const sessionId = (await panel.getByTestId('tutor-v2-session').textContent())?.trim();
  expect(sessionId).toBeTruthy();
  expect(bodies[0].sessionId).toBe(sessionId);
  expect(bodies[0].input.type).toBe('voice_transcript');
  expect(bodies[0].turnId).toMatch(/^turn-v2-/);

  await panel.getByTestId('tutor-v2-input').fill('cat');
  await panel.getByRole('button', { name: '发送演练' }).click();
  await expect.poll(() => bodies.length).toBe(2);
  expect(bodies[1].sessionId).toBe(sessionId);
  expect(bodies[1].turnId).toMatch(/^turn-v2-/);
  expect(bodies[1].turnId).not.toBe(bodies[0].turnId);
  expect(bodies[1].input).toEqual({ type: 'text', text: 'cat' });
  expect(bodies[1].context.knowledgeStates).toEqual(expect.any(Array));
  await expect(panel.getByTestId('tutor-v2-result')).toContainText('A mocked V2 explanation.');
  await expect(panel.getByTestId('tutor-v2-result')).toContainText('Approved Cat Note');
  await expect(panel.getByTestId('tutor-v2-result')).toContainText('独立正确证据');
  await expect(panel.getByTestId('tutor-v2-result')).toContainText('文字');
  await expect(panel.getByTestId('tutor-v2-read-aloud')).toHaveCount(0);

  await panel.getByRole('button', { name: '新会话', exact: true }).click();
  await expect(panel.getByTestId('tutor-v2-session')).not.toHaveText(sessionId || '');
  await expect(panel.getByTestId('tutor-v2-result')).toHaveCount(0);
});

test('Tutor V2 panel shows the applied strategy execution without claiming mastery or V1 changes', async ({ page }) => {
  await installRealtimeHarness(page);
  await enableTutorV2Config(page, { strategyExecution: true });
  await page.route('**/api/teaching/turn', async (route) => {
    const body = route.request().postDataJSON() as Record<string, any>;
    const turn = mockTurn(body, 0);
    turn.action = 'hint';
    turn.intent = 'answer';
    turn.difficulty = 'easy';
    turn.responseText = 'Let us make it easier. Listen: "Apple". Now you say it.';
    turn.translation = '我们把它变简单一点：先听“Apple”，然后你来说。';
    turn.expectedEvidence = { evidenceType: 'repeat', expectedConceptId: 'word:cat' };
    turn.nextStep = 'ask';
    turn.strategyV2 = {
      policyVersion: 'yaya-tutor-strategy-v2-rules-v1',
      mode: 'advisory_shadow',
      baseDifficulty: 'challenge',
      recommendedDifficulty: 'easy',
      difficultyAdjusted: true,
      errorType: 'incorrect_response',
      nextStrategy: 'scaffold_down',
      rationale: ['回答未匹配目标：下一步降低一步支架并给一次重试机会，失败本身只记尝试。'],
      providerCalls: 0,
      notMastery: true,
    };
    turn.strategyExecution = {
      policyVersion: 'yaya-tutor-strategy-execution-v2-rules-v1',
      mode: 'executed',
      applied: true,
      changes: ['difficulty', 'template'],
      errorType: 'incorrect_response',
      nextStrategy: 'scaffold_down',
      baseDifficulty: 'challenge',
      executedDifficulty: 'easy',
      originalAction: 'hint',
      executedAction: 'hint',
      retryScheduled: false,
      rationale: ['已执行难度调整：challenge → easy（只下调或按年龄阶段设上限，不自动升难度）。', '已执行降低支架：保留 hint 与同一待答目标，换成更短的提示文本，不改变本轮尝试证据。'],
      providerCalls: 0,
      notMastery: true,
    };
    await route.fulfill({ status: 200, json: turn });
  });

  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  const panel = page.getByTestId('tutor-v2-panel');
  await panel.getByTestId('tutor-v2-input').fill('教我 apple');
  await panel.getByRole('button', { name: '发送演练' }).click();
  const strategy = panel.getByTestId('tutor-v2-strategy');
  await expect(strategy).toContainText('Phase 5 教学策略执行（仅本 V2 演练回合）');
  await expect(strategy.getByTestId('tutor-v2-strategy-execution')).toContainText('调整难度、调整提示文本');
  await expect(strategy.getByTestId('tutor-v2-strategy-execution')).toContainText('难度：挑战 → 简单');
  await expect(strategy.getByTestId('tutor-v2-strategy-execution')).toContainText('动作：提示 → 提示');
  await expect(strategy).toContainText('已执行降低支架');
  await expect(strategy).toContainText('不自动升难度，不写 LearningEvidence/Mastery');
  await expect(panel.getByTestId('tutor-v2-result')).toContainText('Let us make it easier.');
});

test('Tutor V2 visual-choice activity sends a distinct choice input and keeps evidence non-independent', async ({ page }) => {
  await enableTutorV2Config(page, { activity: true });
  const bodies: Array<Record<string, any>> = [];
  await page.route('**/api/teaching/turn', async (route) => {
    const body = route.request().postDataJSON() as Record<string, any>;
    bodies.push(body);
    const turn = mockTurn(body, bodies.length - 1);
    if (body.input.type === 'activity_choice') {
      turn.action = 'encourage';
      turn.intent = 'answer';
      turn.inputType = 'activity_choice';
      turn.responseText = 'That\'s right! You got "Apple" with a little help. Let\'s try it again later.';
      turn.evidenceProposal = {
        id: 'mock-choice-answer:word:cat:attempt', conceptId: 'word:cat', kind: 'attempt', evidenceType: 'choice',
        outcome: 'correct', countsAsCorrectEvidence: true, independent: false, supported: true, confidence: 0.45,
        at: '2026-12-25T08:00:01.000Z', source: 'tutor_v2',
      };
    } else {
      turn.action = 'demonstrate';
      turn.intent = 'teach';
      turn.activityV2 = {
        policyVersion: 'yaya-tutor-visual-activity-v2-rules-v1',
        activityId: 'visual-choice:mock-turn-0:word:cat',
        kind: 'visual_choice',
        modality: 'text+emoji',
        prompt: 'Find the cat!',
        targetConceptId: 'word:cat',
        options: [
          { optionId: 'option-1', conceptId: 'word:banana', label: 'Banana', visual: '🍌', imagePath: null },
          { optionId: 'option-2', conceptId: 'word:cat', label: 'Cat', visual: '🐱', imagePath: '/activity-v2/cat.svg' },
          { optionId: 'option-3', conceptId: 'word:apple', label: 'Apple', visual: '🍎', imagePath: '/activity-v2/apple.svg' },
        ],
        audioAsset: null,
        providerCalls: 0,
        notMastery: true,
      };
    }
    await route.fulfill({ status: 200, json: turn });
  });

  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  const panel = page.getByTestId('tutor-v2-panel');
  await panel.getByTestId('tutor-v2-input').fill('教我 apple');
  await panel.getByRole('button', { name: '发送演练' }).click();
  const activity = panel.getByTestId('tutor-v2-activity');
  await expect(activity).toContainText('视觉选择活动（文字 + emoji + 自绘图像）');
  await expect(activity).toContainText('Find the cat!');
  await expect(activity).toContainText('不按独立口语重复计');
  await expect(activity).toContainText('无音频、无模型调用');
  await expect(activity.locator('img')).toHaveCount(2);
  await expect(activity.getByTestId('tutor-v2-activity-option-option-2').locator('img')).toHaveAttribute('src', '/activity-v2/cat.svg');
  await activity.getByTestId('tutor-v2-activity-option-option-2').click();
  await expect.poll(() => bodies.length).toBe(2);
  expect(bodies[1].input).toEqual({ type: 'activity_choice', text: 'Cat' });
  expect(bodies[1].sessionId).toBe(bodies[0].sessionId);
  await expect(panel).toContainText('最近输入 视觉选择');
  await expect(panel.getByTestId('tutor-v2-result')).toContainText('提示后支持证据');
  await expect(panel.getByTestId('tutor-v2-activity')).toHaveCount(0);
});

test('Tutor V2 original story uses narrativeV2 choices in the same session without claiming mastery', async ({ page }) => {
  await enableTutorV2Config(page, { narrative: true });
  const bodies: Array<Record<string, any>> = [];
  await page.route('**/api/teaching/turn', async (route) => {
    const body = route.request().postDataJSON() as Record<string, any>;
    bodies.push(body);
    const turn = mockTurn(body, bodies.length - 1);
    if (body.input.type === 'narrative_choice') {
      turn.action = 'story';
      turn.intent = 'chat';
      turn.inputType = 'narrative_choice';
      turn.responseText = 'The seed stretched and grew a little green leaf.';
      turn.translation = '小种子伸了个懒腰，长出了一片嫩绿的小叶子。';
      turn.narrativeV2 = {
        policyVersion: 'yaya-tutor-narrative-v2-rules-v1',
        narrativeId: 'story:little-seed', kind: 'story', title: 'The Little Seed',
        stepId: 'sprout', stepNumber: 2, totalSteps: 3,
        text: turn.responseText, translation: turn.translation,
        choices: [
          { choiceId: 'smile', label: 'Smile at it', translation: '对它微笑' },
          { choiceId: 'wave', label: 'Wave hello', translation: '挥挥手问好' },
        ],
        completed: false, audioAsset: null, providerCalls: 0, notMastery: true,
      };
    } else {
      turn.action = 'story';
      turn.intent = 'chat';
      turn.inputType = 'text';
      turn.responseText = 'Once upon a time, a little seed woke up in the warm sun.';
      turn.translation = '很久以前，一颗小种子在暖暖的阳光下醒来了。';
      turn.narrativeV2 = {
        policyVersion: 'yaya-tutor-narrative-v2-rules-v1',
        narrativeId: 'story:little-seed', kind: 'story', title: 'The Little Seed',
        stepId: 'wake', stepNumber: 1, totalSteps: 3,
        text: turn.responseText, translation: turn.translation,
        choices: [
          { choiceId: 'water', label: 'Give it water', translation: '给它浇水' },
          { choiceId: 'sing', label: 'Sing to it', translation: '给它唱首歌' },
        ],
        completed: false, audioAsset: null, providerCalls: 0, notMastery: true,
      };
    }
    await route.fulfill({ status: 200, json: turn });
  });

  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  const panel = page.getByTestId('tutor-v2-panel');
  await panel.getByTestId('tutor-v2-input').fill('给我讲个故事');
  await panel.getByRole('button', { name: '发送演练' }).click();
  const narrative = panel.getByTestId('tutor-v2-narrative');
  await expect(narrative).toContainText('原创故事 · The Little Seed');
  await expect(narrative).toContainText('第 1/3 步');
  await expect(narrative).toContainText('不写 LearningEvidence/Mastery');
  await narrative.getByTestId('tutor-v2-narrative-choice-water').click();
  await expect.poll(() => bodies.length).toBe(2);
  expect(bodies[1].input).toEqual({ type: 'narrative_choice', text: 'water' });
  expect(bodies[1].sessionId).toBe(bodies[0].sessionId);
  await expect(panel).toContainText('最近输入 叙事选择');
  await expect(panel.getByTestId('tutor-v2-narrative')).toContainText('第 2/3 步');
  await expect(panel.getByTestId('tutor-v2-narrative')).toContainText('Smile at it');
  await expect(panel.getByTestId('tutor-v2-result')).toContainText('a little green leaf');
});

test('Tutor V2 song suggestion shows original license metadata only, with no audio or lyrics playback', async ({ page }) => {
  await enableTutorV2Config(page, { songs: true });
  const bodies: Array<Record<string, any>> = [];
  await page.route('**/api/teaching/turn', async (route) => {
    const body = route.request().postDataJSON() as Record<string, any>;
    bodies.push(body);
    const turn = mockTurn(body, bodies.length - 1);
    if (body.input.text.includes('唱')) {
      turn.action = 'sing';
      turn.intent = 'chat';
      turn.responseText = "Let's make up a short happy song together! La la la, hello to you!";
      turn.translation = '我们一起编一首短短的快乐歌吧！啦啦啦，你好呀！';
      turn.targetConceptIds = [];
      turn.sourceRefs = [];
      turn.songSuggestion = {
        id: 'song:hello-little-hands',
        title: 'Hello, Little Hands',
        language: 'en',
        theme: 'greeting',
        license: {
          id: 'license:yaya-original-2026-001',
          type: 'project-owned-original',
          rightsHolder: 'Yaya Little Talks project',
          sourceRef: 'docs/architecture/v2-song-library.md',
        },
        audioPlayback: false,
        lyricsIncluded: false,
        providerCalls: 0,
        notMastery: true,
      };
    }
    await route.fulfill({ status: 200, json: turn });
  });

  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  const panel = page.getByTestId('tutor-v2-panel');
  await panel.getByTestId('tutor-v2-input').fill('教我 apple');
  await panel.getByRole('button', { name: '发送演练' }).click();
  await expect(panel.getByTestId('tutor-v2-result')).toContainText('A mocked V2 explanation.');
  await expect(panel.getByTestId('tutor-v2-song')).toHaveCount(0);

  await panel.getByTestId('tutor-v2-input').fill('唱个歌');
  await panel.getByRole('button', { name: '发送演练' }).click();
  await expect.poll(() => bodies.length).toBe(2);
  expect(bodies[1].sessionId).toBe(bodies[0].sessionId);
  const song = panel.getByTestId('tutor-v2-song');
  await expect(song).toBeVisible();
  await expect(song).toContainText('原创歌曲授权元数据（无音频播放）');
  await expect(song).toContainText('Hello, Little Hands');
  await expect(song).toContainText('project-owned-original');
  await expect(song).toContainText('Yaya Little Talks project');
  await expect(song).toContainText('docs/architecture/v2-song-library.md');
  await expect(song).toContainText('audioPlayback:false');
  await expect(song).toContainText('lyricsIncluded:false');
  await expect(song).toContainText('providerCalls:0');
  await expect(song).toContainText('不把普通 TTS 当唱歌');
  await expect(panel.locator('audio')).toHaveCount(0);
});

test('Tutor V2 panel labels Phase 1A generated text and its rule-decision boundary', async ({ page }) => {
  await enableTutorV2Config(page, { tutorGenerative: true });
  await page.route('**/api/teaching/turn', async (route) => {
    const body = route.request().postDataJSON() as Record<string, any>;
    const turn = mockTurn(body, 0);
    turn.intent = 'teach';
    turn.action = 'demonstrate';
    turn.responseText = 'Look! This is an apple. Say apple!';
    turn.translation = '看！这是苹果。说 apple！';
    turn.decision.token.providerCalls = 1;
    turn.generationV2 = {
      policyVersion: 'yaya-tutor-generative-v2-v2',
      promptVersion: 'yaya-tutor-generative-v2-prompt-v2',
      mode: 'model',
      model: 'qwen4-max',
      attempted: true,
      generated: true,
      fallbackUsed: false,
      providerCalls: 1,
    };
    await route.fulfill({ status: 200, json: turn });
  });
  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  const panel = page.getByTestId('tutor-v2-panel');
  await panel.getByTestId('tutor-v2-input').fill('教我 apple');
  await panel.getByRole('button', { name: '发送演练' }).click();
  const generation = panel.getByTestId('tutor-v2-generation');
  await expect(generation).toContainText('Phase 1A 生成式文本（仅改写表达）');
  await expect(generation).toContainText('模型 qwen4-max 已生成回应');
  await expect(generation).toContainText('provider 调用 1');
  await expect(generation).toContainText('不改变动作/难度/目标/证据提案');
  await expect(generation).toContainText('不写 LearningEvidence/Mastery');
  await expect(panel.getByTestId('tutor-v2-result')).toContainText('Look! This is an apple. Say apple!');
});

test('Tutor V2 mainline pilot sends realtime chat turns to /api/teaching/turn without calling V1 /api/talk for that turn', async ({ page }) => {
  const teachingBodies: Array<Record<string, any>> = [];
  const talkBodies: Array<Record<string, any>> = [];
  await startTutorV2Chat(page, { tutorMainline: true });
  await page.route('**/api/teaching/turn', async (route) => {
    const body = route.request().postDataJSON() as Record<string, any>;
    teachingBodies.push(body);
    const turn = mockTurn({ ...body, input: { ...body.input, type: 'text' } }, 0);
    await route.fulfill({ status: 200, json: turn });
  });
  await page.route('**/api/talk', async (route) => {
    talkBodies.push(route.request().postDataJSON() as Record<string, any>);
    await route.fulfill({ status: 200, json: { en: 'V1 answer.', zh: 'V1 回答。', state: 'model' } });
  });

  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'cat' });
  await expect.poll(() => teachingBodies.length).toBe(1);
  expect(teachingBodies[0].learnerId).toBe('local-learner');
  expect(teachingBodies[0].sessionId).toMatch(/^tutor-v2-/);
  expect(teachingBodies[0].turnId).toMatch(/^turn-v2-/);
  expect(teachingBodies[0].input).toEqual({ type: 'text', text: 'cat' });
  expect(teachingBodies[0].mode).toBe('interactive');
  expect(teachingBodies[0].context.concepts.some((concept: { conceptId: string }) => concept.conceptId === 'word:cat')).toBe(true);
  expect(talkBodies).toHaveLength(0);
  await expectSpokenText(page, 'A mocked V2 explanation.');
  await page.getByRole('button', { name: '家长设置' }).click();
  await expect(page.getByTestId('tutor-v2-panel').getByTestId('tutor-v2-result')).toContainText('A mocked V2 explanation.');
});

test('Tutor V2 mainline pilot falls back to V1 /api/talk when the V2 endpoint is unavailable', async ({ page }) => {
  const teachingBodies: Array<Record<string, any>> = [];
  const talkBodies: Array<Record<string, any>> = [];
  await startTutorV2Chat(page, { tutorMainline: true });
  await page.route('**/api/teaching/turn', async (route) => {
    teachingBodies.push(route.request().postDataJSON() as Record<string, any>);
    await route.fulfill({
      status: 503,
      json: { error: { code: 'tutor_disabled', message: 'V2 不可用。' } },
    });
  });
  await page.route('**/api/talk', async (route) => {
    talkBodies.push(route.request().postDataJSON() as Record<string, any>);
    await route.fulfill({
      status: 200,
      json: { en: 'V1 fallback reply.', zh: 'V1 备用回答。', state: 'model' },
    });
  });

  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'cat' });
  await expect.poll(() => teachingBodies.length).toBe(1);
  await expect.poll(() => talkBodies.length).toBe(1);
  expect(talkBodies[0]).toMatchObject({ conversation: true, childUtterance: 'cat', state: 'model' });
  await expectSpokenText(page, 'V1 fallback reply.');
});

test('tutorMainline flag is off by default: realtime chat keeps V1 /api/talk as the response path', async ({ page }) => {
  const teachingBodies: Array<Record<string, any>> = [];
  const talkBodies: Array<Record<string, any>> = [];
  await startTutorV2Chat(page, {});
  await page.route('**/api/teaching/turn', async (route) => {
    const body = route.request().postDataJSON() as Record<string, any>;
    teachingBodies.push(body);
    await route.fulfill({ status: 200, json: mockTurn(body, 0) });
  });
  await page.route('**/api/talk', async (route) => {
    talkBodies.push(route.request().postDataJSON() as Record<string, any>);
    await route.fulfill({
      status: 200,
      json: { en: 'V1 stays primary.', zh: 'V1 仍是主路径。', state: 'model' },
    });
  });

  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'cat' });
  await expect.poll(() => talkBodies.length).toBe(1);
  await expect.poll(() => teachingBodies.length).toBe(1);
  expect(talkBodies[0]).toMatchObject({ conversation: true, childUtterance: 'cat' });
  expect(teachingBodies[0].input.type).toBe('voice_transcript');
  expect(talkBodies[0]).not.toHaveProperty('turnId');
  expect(teachingBodies[0]).not.toHaveProperty('sessionBindingKey');
  await expectSpokenText(page, 'V1 stays primary.');
});

test('tutorEvidence is off by default: mainline V2 proposals stay out of the local evidence ledger', async ({ page }) => {
  const teachingBodies: Array<Record<string, any>> = [];
  await startTutorV2Chat(page, { tutorMainline: true });
  await page.route('**/api/teaching/turn', async (route) => {
    const body = route.request().postDataJSON() as Record<string, any>;
    teachingBodies.push(body);
    await route.fulfill({ status: 200, json: mockTurn({ ...body, input: { ...body.input, type: 'text' } }, 0) });
  });

  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'cat' });
  await expect.poll(() => teachingBodies.length).toBe(1);
  await expectSpokenText(page, 'A mocked V2 explanation.');
  await page.waitForTimeout(200);
  expect((await readEvidenceLedger(page)).events.filter((event) => event.targetId === 'cat')).toHaveLength(0);
  await page.getByRole('button', { name: '家长设置' }).click();
  const panel = page.getByTestId('tutor-v2-panel');
  await expect(panel.getByTestId('tutor-v2-evidence-closure')).toHaveCount(0);
  await expect(panel).toContainText('不自动修改 LearningEvidence/Mastery');
});

test('tutorEvidence on writes one mainline attempt into the existing ledger, derives FSRS state and feeds the next V2 context', async ({ page }) => {
  const teachingBodies: Array<Record<string, any>> = [];
  await startTutorV2Chat(page, { tutorMainline: true, tutorEvidence: true });
  await page.route('**/api/teaching/turn', async (route) => {
    const body = route.request().postDataJSON() as Record<string, any>;
    teachingBodies.push(body);
    await route.fulfill({ status: 200, json: mockTurn({ ...body, input: { ...body.input, type: 'text' } }, 0) });
  });

  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'cat' });
  await expect.poll(() => teachingBodies.length).toBe(1);
  await expectSpokenText(page, 'A mocked V2 explanation.');
  await expect.poll(async () => (await readEvidenceLedger(page)).events.filter((event) => event.targetId === 'cat').length).toBe(1);

  const ledgerAfterFirst = await readEvidenceLedger(page);
  const catEvents = ledgerAfterFirst.events.filter((event) => event.targetId === 'cat');
  expect(catEvents).toHaveLength(1);
  expect(catEvents[0].kind).toBe('selection');
  expect(catEvents[0]).toMatchObject({ context: 'guided_words', outcome: 'hit', independent: true, supported: false });
  expect(catEvents[0].id).toMatch(/^tutor-v2-[0-9a-f]{16}$/);
  const derived = deriveKnowledgeStates(ledgerAfterFirst).find((state) => state.conceptId === 'word:cat');
  expect(derived?.comprehensionEvidenceCount).toBe(1);
  expect(derived?.status).toBe('developing');
  expect(typeof derived?.nextReviewAt).toBe('string');
  expect(Number.isFinite(Date.parse(derived?.nextReviewAt || ''))).toBe(true);

  await page.getByRole('button', { name: '家长设置' }).click();
  const panel = page.getByTestId('tutor-v2-panel');
  const closure = panel.getByTestId('tutor-v2-evidence-closure');
  await expect(closure).toContainText('已写入本机 LearningEvidence');
  await expect(closure).toContainText('不直接写 mastery');
  await expect(closure).toContainText('FSRS');
  await page.getByRole('button', { name: '关闭设置' }).click();

  await completeResponse(page, 'chat-answer-1', ['A mocked V2 explanation.']);
  await emitRealtime(page, { type: 'input_audio_buffer.speech_started' });
  await emitRealtime(page, { type: 'input_audio_buffer.speech_stopped' });
  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'cat' });
  await expect.poll(() => teachingBodies.length).toBe(2);

  const nextKnowledgeState = teachingBodies[1].context.knowledgeStates.find((state: { conceptId: string }) => state.conceptId === 'word:cat');
  expect(nextKnowledgeState).toMatchObject({ status: 'developing' });
  expect(nextKnowledgeState.evidenceCount).toBeGreaterThanOrEqual(1);
  expect(typeof nextKnowledgeState.nextReviewAt).toBe('string');
  await expect.poll(async () => (await readEvidenceLedger(page)).events.filter((event) => event.targetId === 'cat').length).toBe(1);
  await page.getByRole('button', { name: '家长设置' }).click();
  await expect(page.getByTestId('tutor-v2-evidence-closure')).toContainText('重复提案');
  await expect(page.getByTestId('tutor-v2-evidence-closure')).toContainText('已幂等跳过');
});

test('tutorEvidence without tutorMainline leaves V1 chat in place and does not apply shadow or text-drill proposals', async ({ page }) => {
  const teachingBodies: Array<Record<string, any>> = [];
  const talkBodies: Array<Record<string, any>> = [];
  await startTutorV2Chat(page, { tutorEvidence: true });
  await page.route('**/api/teaching/turn', async (route) => {
    const body = route.request().postDataJSON() as Record<string, any>;
    teachingBodies.push(body);
    await route.fulfill({ status: 200, json: mockTurn(body, 0) });
  });
  await page.route('**/api/talk', async (route) => {
    talkBodies.push(route.request().postDataJSON() as Record<string, any>);
    await route.fulfill({ status: 200, json: { en: 'V1 stays primary.', zh: 'V1 仍是主路径。', state: 'model' } });
  });

  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'cat' });
  await expect.poll(() => talkBodies.length).toBe(1);
  await expect.poll(() => teachingBodies.length).toBe(1);
  expect(talkBodies[0]).toMatchObject({ conversation: true, childUtterance: 'cat' });
  expect(teachingBodies[0].input.type).toBe('voice_transcript');
  await expectSpokenText(page, 'V1 stays primary.');
  await page.getByRole('button', { name: '家长设置' }).click();
  const panel = page.getByTestId('tutor-v2-panel');
  await expect(panel.getByTestId('tutor-v2-result')).toContainText('This is "cat". Can you say "cat"?');
  await panel.getByTestId('tutor-v2-input').fill('教我 cat');
  await expect(panel.getByTestId('tutor-v2-submit')).toBeEnabled();
  await panel.getByTestId('tutor-v2-submit').click();
  await expect.poll(() => teachingBodies.length).toBe(2);
  await expect(panel.getByTestId('tutor-v2-evidence-closure')).toHaveCount(0);
  await page.waitForTimeout(200);
  expect((await readEvidenceLedger(page)).events.filter((event) => event.targetId === 'cat')).toHaveLength(0);
});

test('V1 fallback after a failed mainline V2 request does not apply any V2 evidence when tutorEvidence is on', async ({ page }) => {
  const teachingBodies: Array<Record<string, any>> = [];
  const talkBodies: Array<Record<string, any>> = [];
  await startTutorV2Chat(page, { tutorMainline: true, tutorEvidence: true });
  await page.route('**/api/teaching/turn', async (route) => {
    teachingBodies.push(route.request().postDataJSON() as Record<string, any>);
    await route.fulfill({ status: 503, json: { error: { code: 'tutor_disabled', message: 'V2 不可用。' } } });
  });
  await page.route('**/api/talk', async (route) => {
    talkBodies.push(route.request().postDataJSON() as Record<string, any>);
    await route.fulfill({ status: 200, json: { en: 'V1 fallback reply.', zh: 'V1 备用回答。', state: 'model' } });
  });

  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'cat' });
  await expect.poll(() => teachingBodies.length).toBe(1);
  await expect.poll(() => talkBodies.length).toBe(1);
  await expectSpokenText(page, 'V1 fallback reply.');
  await page.waitForTimeout(200);
  expect((await readEvidenceLedger(page)).events).toHaveLength(0);
  await page.getByRole('button', { name: '家长设置' }).click();
  await expect(page.getByTestId('tutor-v2-evidence-closure')).toHaveCount(0);
});

test('tutorSessionBinding sends one per-session key on mainline and text drills, and rotates it with a new session', async ({ page }) => {
  const teachingBodies: Array<Record<string, any>> = [];
  await startTutorV2Chat(page, { tutorMainline: true, tutorSessionBinding: true });
  await page.route('**/api/teaching/turn', async (route) => {
    const body = route.request().postDataJSON() as Record<string, any>;
    teachingBodies.push(body);
    await route.fulfill({
      status: 200,
      json: mockTurn({ ...body, input: { ...body.input, type: 'text' } }, teachingBodies.length - 1),
    });
  });

  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'cat' });
  await expect.poll(() => teachingBodies.length).toBe(1);
  await expectSpokenText(page, 'A mocked V2 explanation.');
  expect(teachingBodies[0].sessionBindingKey).toMatch(/^tutor-bind-[A-Za-z0-9_-]{16,100}$/);
  const firstKey = teachingBodies[0].sessionBindingKey;
  const firstSession = teachingBodies[0].sessionId;

  await page.getByRole('button', { name: '家长设置' }).click();
  const panel = page.getByTestId('tutor-v2-panel');
  await panel.getByTestId('tutor-v2-input').fill('教我 cat');
  await panel.getByTestId('tutor-v2-submit').click();
  await expect.poll(() => teachingBodies.length).toBe(2);
  await expect(panel.getByTestId('tutor-v2-input')).toBeEnabled();
  expect(teachingBodies[1].input.type).toBe('text');
  expect(teachingBodies[1].sessionId).toBe(firstSession);
  expect(teachingBodies[1].sessionBindingKey).toBe(firstKey);

  await panel.getByRole('button', { name: '新会话', exact: true }).click();
  await expect(panel.getByTestId('tutor-v2-session')).not.toHaveText(firstSession);
  const nextSession = ((await panel.getByTestId('tutor-v2-session').textContent()) || '').trim();
  expect(nextSession).not.toBe(firstSession);
  await panel.getByTestId('tutor-v2-input').fill('教我 cat');
  await expect(panel.getByTestId('tutor-v2-submit')).toBeEnabled();
  await panel.getByTestId('tutor-v2-submit').click();
  await expect.poll(() => teachingBodies.length).toBe(3);
  await expect(panel.getByTestId('tutor-v2-input')).toBeEnabled();
  expect(teachingBodies[2].sessionId).toBe(nextSession);
  expect(teachingBodies[2].sessionBindingKey).toMatch(/^tutor-bind-/);
  expect(teachingBodies[2].sessionBindingKey).not.toBe(firstKey);
});

test('tutorSessionBinding also covers the shadow voice transcript and text drill when tutorMainline is off', async ({ page }) => {
  const teachingBodies: Array<Record<string, any>> = [];
  const talkBodies: Array<Record<string, any>> = [];
  await startTutorV2Chat(page, { tutorSessionBinding: true });
  await page.route('**/api/teaching/turn', async (route) => {
    const body = route.request().postDataJSON() as Record<string, any>;
    teachingBodies.push(body);
    await route.fulfill({ status: 200, json: mockTurn(body, teachingBodies.length - 1) });
  });
  await page.route('**/api/talk', async (route) => {
    talkBodies.push(route.request().postDataJSON() as Record<string, any>);
    await route.fulfill({ status: 200, json: { en: 'V1 stays primary.', zh: 'V1 仍是主路径。', state: 'model' } });
  });

  await emitRealtime(page, { type: 'conversation.item.input_audio_transcription.completed', transcript: 'cat' });
  await expect.poll(() => teachingBodies.length).toBe(1);
  await expect.poll(() => talkBodies.length).toBe(1);
  expect(teachingBodies[0].input.type).toBe('voice_transcript');
  expect(teachingBodies[0].sessionBindingKey).toMatch(/^tutor-bind-[A-Za-z0-9_-]{16,100}$/);
  const firstKey = teachingBodies[0].sessionBindingKey;
  const firstSession = teachingBodies[0].sessionId;
  await expectSpokenText(page, 'V1 stays primary.');

  await page.getByRole('button', { name: '家长设置' }).click();
  const panel = page.getByTestId('tutor-v2-panel');
  await expect(panel.getByTestId('tutor-v2-result')).toContainText('This is "cat". Can you say "cat"?');
  await panel.getByTestId('tutor-v2-input').fill('教我 cat');
  await expect(panel.getByTestId('tutor-v2-submit')).toBeEnabled();
  await panel.getByTestId('tutor-v2-submit').click();
  await expect.poll(() => teachingBodies.length).toBe(2);
  await expect(panel.getByTestId('tutor-v2-input')).toBeEnabled();
  expect(teachingBodies[1].input.type).toBe('text');
  expect(teachingBodies[1].sessionId).toBe(firstSession);
  expect(teachingBodies[1].sessionBindingKey).toBe(firstKey);
});

test('tutorSession recovers the same tab sessionId and binding key across reload and persists the rotated new session', async ({ page }) => {
  const teachingBodies: Array<Record<string, any>> = [];
  await enableTutorV2Config(page, { tutorSession: true, tutorSessionBinding: true });
  await page.route('**/api/teaching/turn', async (route) => {
    const body = route.request().postDataJSON() as Record<string, any>;
    teachingBodies.push(body);
    await route.fulfill({ status: 200, json: mockTurn(body, teachingBodies.length - 1) });
  });

  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  let panel = page.getByTestId('tutor-v2-panel');
  const firstSession = ((await panel.getByTestId('tutor-v2-session').textContent()) || '').trim();
  expect(firstSession).toMatch(/^tutor-v2-/);
  await panel.getByTestId('tutor-v2-input').fill('教我 cat');
  await panel.getByTestId('tutor-v2-submit').click();
  await expect.poll(() => teachingBodies.length).toBe(1);
  await expect(panel.getByTestId('tutor-v2-input')).toBeEnabled();
  const firstKey = teachingBodies[0].sessionBindingKey;
  expect(teachingBodies[0].sessionId).toBe(firstSession);
  expect(firstKey).toMatch(/^tutor-bind-/);

  const storedBeforeReload = JSON.parse(await page.evaluate(
    (key) => sessionStorage.getItem(key) ?? '',
    TUTOR_V2_SESSION_RECOVERY_STORAGE_KEY,
  ));
  expect(storedBeforeReload).toMatchObject({ version: 1, sessionId: firstSession, bindingKey: firstKey });

  await page.reload();
  await page.getByRole('button', { name: '家长设置' }).click();
  panel = page.getByTestId('tutor-v2-panel');
  await expect(panel.getByTestId('tutor-v2-session')).toHaveText(firstSession);
  await panel.getByTestId('tutor-v2-input').fill('教我 cat');
  await panel.getByTestId('tutor-v2-submit').click();
  await expect.poll(() => teachingBodies.length).toBe(2);
  await expect(panel.getByTestId('tutor-v2-input')).toBeEnabled();
  expect(teachingBodies[1].sessionId).toBe(firstSession);
  expect(teachingBodies[1].sessionBindingKey).toBe(firstKey);
  expect(teachingBodies[1].turnId).not.toBe(teachingBodies[0].turnId);

  await panel.getByRole('button', { name: '新会话', exact: true }).click();
  await expect(panel.getByTestId('tutor-v2-session')).not.toHaveText(firstSession);
  const secondSession = ((await panel.getByTestId('tutor-v2-session').textContent()) || '').trim();
  const storedAfterRotate = JSON.parse(await page.evaluate(
    (key) => sessionStorage.getItem(key) ?? '',
    TUTOR_V2_SESSION_RECOVERY_STORAGE_KEY,
  ));
  expect(storedAfterRotate.sessionId).toBe(secondSession);
  const secondKey = storedAfterRotate.bindingKey;
  expect(secondKey).toMatch(/^tutor-bind-/);
  expect(secondKey).not.toBe(firstKey);
  await panel.getByTestId('tutor-v2-input').fill('教我 cat');
  await panel.getByTestId('tutor-v2-submit').click();
  await expect.poll(() => teachingBodies.length).toBe(3);
  await expect(panel.getByTestId('tutor-v2-input')).toBeEnabled();
  expect(teachingBodies[2].sessionId).toBe(secondSession);
  expect(teachingBodies[2].sessionBindingKey).toBe(secondKey);

  await page.reload();
  await page.getByRole('button', { name: '家长设置' }).click();
  panel = page.getByTestId('tutor-v2-panel');
  await expect(panel.getByTestId('tutor-v2-session')).toHaveText(secondSession);
  await panel.getByTestId('tutor-v2-input').fill('教我 cat');
  await panel.getByTestId('tutor-v2-submit').click();
  await expect.poll(() => teachingBodies.length).toBe(4);
  expect(teachingBodies[3].sessionId).toBe(secondSession);
  expect(teachingBodies[3].sessionBindingKey).toBe(secondKey);
});

test('same-tab session recovery stays off without tutorSession or tutorSessionBinding flags', async ({ page }) => {
  await enableTutorV2Config(page);
  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  let panel = page.getByTestId('tutor-v2-panel');
  const firstSession = ((await panel.getByTestId('tutor-v2-session').textContent()) || '').trim();
  expect(firstSession).toMatch(/^tutor-v2-/);
  expect(await page.evaluate(
    (key) => sessionStorage.getItem(key),
    TUTOR_V2_SESSION_RECOVERY_STORAGE_KEY,
  )).toBeNull();

  await page.reload();
  await page.getByRole('button', { name: '家长设置' }).click();
  panel = page.getByTestId('tutor-v2-panel');
  const secondSession = ((await panel.getByTestId('tutor-v2-session').textContent()) || '').trim();
  expect(secondSession).toMatch(/^tutor-v2-/);
  expect(secondSession).not.toBe(firstSession);
  expect(await page.evaluate(
    (key) => sessionStorage.getItem(key),
    TUTOR_V2_SESSION_RECOVERY_STORAGE_KEY,
  )).toBeNull();
});

test('tutor binding lifecycle buttons rotate the stored key and revoke into a new session through the real client calls', async ({ page }) => {
  const teachingBodies: Array<Record<string, any>> = [];
  const rotateBodies: Array<Record<string, any>> = [];
  const revokeBodies: Array<Record<string, any>> = [];
  await enableTutorV2Config(page, { tutorSession: true, tutorSessionBinding: true });
  await page.route('**/api/teaching/turn', async (route) => {
    const body = route.request().postDataJSON() as Record<string, any>;
    teachingBodies.push(body);
    await route.fulfill({ status: 200, json: mockTurn(body, teachingBodies.length - 1) });
  });
  await page.route('**/api/teaching/session/bindings/rotate', async (route) => {
    rotateBodies.push(route.request().postDataJSON() as Record<string, any>);
    await route.fulfill({ status: 200, json: { ok: true, rotated: true, changed: true } });
  });
  await page.route('**/api/teaching/session/bindings/revoke', async (route) => {
    revokeBodies.push(route.request().postDataJSON() as Record<string, any>);
    await route.fulfill({ status: 200, json: { ok: true, revoked: true, changed: true } });
  });

  await page.goto('/');
  await page.getByRole('button', { name: '家长设置' }).click();
  const panel = page.getByTestId('tutor-v2-panel');
  const firstSession = ((await panel.getByTestId('tutor-v2-session').textContent()) || '').trim();
  await panel.getByTestId('tutor-v2-input').fill('教我 cat');
  await panel.getByTestId('tutor-v2-submit').click();
  await expect.poll(() => teachingBodies.length).toBe(1);
  await expect(panel.getByTestId('tutor-v2-input')).toBeEnabled();
  const firstKey = teachingBodies[0].sessionBindingKey;
  expect(firstKey).toMatch(/^tutor-bind-/);

  await panel.getByRole('button', { name: '轮换密钥', exact: true }).click();
  await expect(panel.locator('.tutor-v2-binding-notice')).toContainText('会话绑定密钥已轮换');
  expect(rotateBodies).toHaveLength(1);
  expect(rotateBodies[0].sessionId).toBe(firstSession);
  expect(rotateBodies[0].sessionBindingKey).toBe(firstKey);
  const secondKey = rotateBodies[0].newSessionBindingKey;
  expect(secondKey).toMatch(/^tutor-bind-/);
  expect(secondKey).not.toBe(firstKey);
  const recoveryAfterRotate = JSON.parse(await page.evaluate(
    (key) => sessionStorage.getItem(key) ?? '',
    TUTOR_V2_SESSION_RECOVERY_STORAGE_KEY,
  ));
  expect(recoveryAfterRotate).toMatchObject({ sessionId: firstSession, bindingKey: secondKey });

  await panel.getByTestId('tutor-v2-input').fill('教我 cat');
  await panel.getByTestId('tutor-v2-submit').click();
  await expect.poll(() => teachingBodies.length).toBe(2);
  await expect(panel.getByTestId('tutor-v2-input')).toBeEnabled();
  expect(teachingBodies[1].sessionId).toBe(firstSession);
  expect(teachingBodies[1].sessionBindingKey).toBe(secondKey);

  await panel.getByRole('button', { name: '撤销并新会话', exact: true }).click();
  await expect.poll(() => revokeBodies.length).toBe(1);
  await expect(panel.locator('.tutor-v2-binding-notice')).toContainText('当前会话绑定已撤销并已开始新会话');
  expect(revokeBodies[0]).toMatchObject({ sessionId: firstSession, sessionBindingKey: secondKey });
  await expect(panel.getByTestId('tutor-v2-session')).not.toHaveText(firstSession);
  const nextSession = ((await panel.getByTestId('tutor-v2-session').textContent()) || '').trim();
  expect(nextSession).toMatch(/^tutor-v2-/);
  expect(nextSession).not.toBe(firstSession);
});
