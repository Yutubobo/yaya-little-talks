import { expect, test } from '@playwright/test';

test.use({ timezoneId: 'Asia/Shanghai' });

const REVIEW_KEY = 'unit-23-play::unit-23-play-lesson-1::unit-23-play-words';

test('知识状态为需要再复习时，实际导学入口优先选择包含该概念的另一活动并记录决策理由', async ({ page }) => {
  await page.addInitScript((activityKey) => {
    const synthesis = window.speechSynthesis;
    synthesis.speak = (utterance) => {
      utterance.onstart?.(new SpeechSynthesisEvent('start', { utterance }));
      window.setTimeout(() => utterance.onend?.(new SpeechSynthesisEvent('end', { utterance })), 20);
    };
    localStorage.setItem('yaya-evidence-v1', JSON.stringify({
      version: 1,
      nextSeq: 3,
      events: [
        {
          id: 'evt-toy-1', at: '2026-12-19T08:00:00.000Z', kind: 'selection', context: 'guided_words',
          activityKey, targetId: 'toy', outcome: 'hit', independent: true, supported: false, revealed: false,
        },
        {
          id: 'evt-toy-2', at: '2026-12-19T08:05:00.000Z', kind: 'selection', context: 'guided_words',
          activityKey, targetId: 'toy', outcome: 'miss', independent: false, supported: false, revealed: false,
        },
      ],
    }));
  }, REVIEW_KEY);
  await page.goto('/');
  const progress = page.getByRole('region', { name: '教材进度' });
  await expect(progress).toContainText('最近一次明确理解未成功');

  await page.getByRole('button', { name: '跟芽芽上课' }).click();
  const lesson = page.getByRole('region', { name: '导学小课堂' });
  await expect(lesson).toContainText('轮流与收拾玩具 · 听词点图');
  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}').entries?.at(-1)?.decision)).toMatchObject({
    action: 'review',
    strategyId: 'review-needs',
    activityKey: REVIEW_KEY,
    difficulty: 'easier',
  });
  expect(await page.evaluate(() => {
    const log = JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}');
    const decision = log.entries?.at(-1)?.decision;
    return {
      hasEvidenceIds: Array.isArray(decision?.evidenceIds) && decision.evidenceIds.length >= 2,
      hasRationale: typeof decision?.rationale === 'string' && decision.rationale.includes('复习'),
      policyVersion: decision?.policyVersion,
    };
  })).toEqual({ hasEvidenceIds: true, hasRationale: true, policyVersion: 'yaya-learning-policy-v1' });
});

test('多个合法复习候选时模型只能在其中选择，服务端返回的选择真正改变活动并写入选择来源', async ({ page }) => {
  const MEAL_KEY = 'unit-23-meals::unit-23-meals-lesson-1::unit-23-meals-words';
  const choiceRequests: Array<{ ageMonths?: number; candidates?: Array<{ candidateId?: string; activityKey?: string; action?: string }> }> = [];
  await page.route('**/api/config', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({
      configured: true, region: 'cn-beijing', realtimeModel: '', visionModel: '', ttsModel: '', guideMode: 'js',
    }),
  }));
  await page.route('**/api/teaching/choose', async (route) => {
    choiceRequests.push(route.request().postDataJSON());
    await route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify({ candidateId: 'c2', selectedBy: 'model', promptVersion: 'test-prompt-v1', model: 'test-planner' }),
    });
  });
  await page.addInitScript(({ mealKey, toyKey }) => {
    const synthesis = window.speechSynthesis;
    synthesis.speak = (utterance) => {
      utterance.onstart?.(new SpeechSynthesisEvent('start', { utterance }));
      window.setTimeout(() => utterance.onend?.(new SpeechSynthesisEvent('end', { utterance })), 20);
    };
    const events = [
      { key: mealKey, targetId: 'milk', prefix: 'evt-milk', time: '08:00' },
      { key: toyKey, targetId: 'toy', prefix: 'evt-toy', time: '08:10' },
    ].flatMap(({ key, targetId, prefix, time }) => [
      { id: `${prefix}-1`, at: `2026-12-19T${time}:00.000Z`, kind: 'selection', context: 'guided_words', activityKey: key, targetId, outcome: 'hit', independent: true, supported: false, revealed: false },
      { id: `${prefix}-2`, at: `2026-12-19T${time}:05.000Z`, kind: 'selection', context: 'guided_words', activityKey: key, targetId, outcome: 'miss', independent: false, supported: false, revealed: false },
    ]);
    localStorage.setItem('yaya-evidence-v1', JSON.stringify({ version: 1, nextSeq: 5, events }));
  }, { mealKey: MEAL_KEY, toyKey: REVIEW_KEY });
  await page.goto('/');
  await expect(page.getByRole('region', { name: '教材进度' })).toContainText('最近一次明确理解未成功');

  await page.getByRole('button', { name: '跟芽芽上课' }).click();
  await expect(page.getByRole('region', { name: '导学小课堂' })).toContainText('轮流与收拾玩具 · 听词点图');
  await expect.poll(() => choiceRequests.length).toBe(1);
  expect(choiceRequests[0]).toMatchObject({ ageMonths: 23 });
  expect(choiceRequests[0].candidates).toHaveLength(2);
  expect(choiceRequests[0].candidates?.[0]).toMatchObject({ candidateId: 'c1', activityKey: MEAL_KEY, action: 'review' });
  expect(choiceRequests[0].candidates?.[1]).toMatchObject({ candidateId: 'c2', activityKey: REVIEW_KEY, action: 'review' });

  const log = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}').entries?.at(-1));
  expect(log.decision).toMatchObject({ action: 'review', activityKey: REVIEW_KEY, strategyId: 'review-needs' });
  expect(log.decision.conceptIds).toContain('word:toy');
  expect(log.selection).toMatchObject({
    mode: 'model',
    candidateIds: ['c1', 'c2'],
    chosenCandidateId: 'c2',
    promptVersion: 'test-prompt-v1',
    model: 'test-planner',
  });
});

test('模型选择接口失败或返回候选外 ID 时，实际导学回退到规则首选并记录回退原因', async ({ page }) => {
  const MEAL_KEY = 'unit-23-meals::unit-23-meals-lesson-1::unit-23-meals-words';
  await page.route('**/api/config', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({
      configured: true, region: 'cn-beijing', realtimeModel: '', visionModel: '', ttsModel: '', guideMode: 'js',
    }),
  }));
  await page.route('**/api/teaching/choose', (route) => route.fulfill({
    contentType: 'application/json',
    body: JSON.stringify({ candidateId: 'c9', selectedBy: 'model' }),
  }));
  await page.addInitScript(({ mealKey, toyKey }) => {
    const synthesis = window.speechSynthesis;
    synthesis.speak = (utterance) => {
      utterance.onstart?.(new SpeechSynthesisEvent('start', { utterance }));
      window.setTimeout(() => utterance.onend?.(new SpeechSynthesisEvent('end', { utterance })), 20);
    };
    localStorage.setItem('yaya-evidence-v1', JSON.stringify({
      version: 1,
      nextSeq: 5,
      events: [
        { id: 'evt-milk-1', at: '2026-12-19T08:00:00.000Z', kind: 'selection', context: 'guided_words', activityKey: mealKey, targetId: 'milk', outcome: 'hit', independent: true, supported: false, revealed: false },
        { id: 'evt-milk-2', at: '2026-12-19T08:05:00.000Z', kind: 'selection', context: 'guided_words', activityKey: mealKey, targetId: 'milk', outcome: 'miss', independent: false, supported: false, revealed: false },
        { id: 'evt-toy-1', at: '2026-12-19T08:10:00.000Z', kind: 'selection', context: 'guided_words', activityKey: toyKey, targetId: 'toy', outcome: 'hit', independent: true, supported: false, revealed: false },
        { id: 'evt-toy-2', at: '2026-12-19T08:15:00.000Z', kind: 'selection', context: 'guided_words', activityKey: toyKey, targetId: 'toy', outcome: 'miss', independent: false, supported: false, revealed: false },
      ],
    }));
  }, { mealKey: MEAL_KEY, toyKey: REVIEW_KEY });
  await page.goto('/');
  await page.getByRole('button', { name: '跟芽芽上课' }).click();
  await expect(page.getByRole('region', { name: '导学小课堂' })).toContainText('吃饭与喝水 · 听词点图');
  await expect.poll(() => page.evaluate(() => {
    const entry = JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}').entries?.at(-1);
    return { activityKey: entry?.decision?.activityKey, selection: entry?.selection };
  })).toEqual({
    activityKey: MEAL_KEY,
    selection: {
      mode: 'fallback',
      candidateIds: ['c1', 'c2'],
      chosenCandidateId: 'c1',
      fallbackReason: 'invalid_choice_response',
    },
  });
});

test('侧栏展示结构化的下一课计划：目标活动、期望证据、时间预算与完成标准', async ({ page }) => {
  await page.goto('/');
  const plan = page.getByRole('region', { name: '下一课计划' });
  await expect(plan).toHaveAttribute('data-status', 'planned');
  await expect(plan).toContainText('8 分钟 · 3 步');
  await expect(plan.locator('ol > li')).toHaveCount(3);
  await expect(plan.locator('ol > li').first()).toContainText('期望证据：曝光');
  await expect(plan.locator('ol > li').nth(1)).toContainText('期望证据：独立理解');
  await expect(plan.locator('ol > li').first()).toHaveAttribute('data-readiness', 'start_now');
  await expect(plan.locator('ol > li').nth(1)).toHaveAttribute('data-readiness', 'after_previous_step');
  await plan.locator('summary').filter({ hasText: '完成标准' }).click();
  await expect(plan).toContainText('曝光不构成理解或掌握证据');
  await expect(page.getByRole('region', { name: '教材进度' })).toContainText('建议');
});

test('FSRS 到期复习进入下一课计划与导学入口，并在家长设置显示下次复习日期', async ({ page }) => {
  const MEAL_KEY = 'unit-23-meals::unit-23-meals-lesson-1::unit-23-meals-words';
  await page.clock.install({ time: new Date('2026-12-20T12:00:00.000Z') });
  await page.addInitScript((activityKey) => {
    const synthesis = window.speechSynthesis;
    synthesis.speak = (utterance) => {
      utterance.onstart?.(new SpeechSynthesisEvent('start', { utterance }));
      window.setTimeout(() => utterance.onend?.(new SpeechSynthesisEvent('end', { utterance })), 20);
    };
    localStorage.setItem('yaya-evidence-v1', JSON.stringify({
      version: 1,
      nextSeq: 2,
      events: [{
        id: 'evt-milk-due', at: '2026-12-10T08:00:00.000Z', kind: 'selection', context: 'guided_words',
        activityKey, targetId: 'milk', outcome: 'hit', independent: true, supported: false, revealed: false,
      }],
    }));
  }, MEAL_KEY);
  await page.goto('/');
  const progress = page.getByRole('region', { name: '教材进度' });
  await expect(progress).toContainText('复习窗口已到');
  await expect(progress).toContainText('不直接宣布掌握');
  const plan = progress.getByRole('region', { name: '下一课计划' });
  await expect(plan.locator('ol > li')).toHaveCount(1);
  await expect(plan).toContainText('复习');
  await expect(plan).toContainText('独立理解');

  await page.getByRole('button', { name: '家长设置' }).click();
  const settings = page.getByRole('dialog');
  await expect(settings).toContainText('下次复习 2026-12-13');
  await settings.getByRole('button', { name: '完成', exact: true }).click();

  await page.getByRole('button', { name: '跟芽芽上课' }).click();
  await expect(page.getByRole('region', { name: '导学小课堂' })).toContainText('吃饭与喝水 · 听词点图');
  const entry = await page.evaluate(() => JSON.parse(localStorage.getItem('yaya-teaching-decisions-v1') || '{}').entries?.at(-1));
  expect(entry.decision).toMatchObject({ action: 'review', strategyId: 'review-due', activityKey: MEAL_KEY });
  expect(entry.decision.rationale).toContain('复习窗口已到');
  expect(entry.selection).toMatchObject({ mode: 'rule-only', chosenCandidateId: 'c1', candidateIds: ['c1'] });
});
