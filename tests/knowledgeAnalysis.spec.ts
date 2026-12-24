import { expect, test } from './fixtures';
import { emitRealtime, installRealtimeHarness, realtimeEvents } from './realtimeHarness';

const TRACKED_KEYS = [
  'yaya-evidence-v1', 'yaya-teaching-decisions-v1', 'yaya-lesson-plan-runs-v1',
  'yaya-classroom-v1', 'yaya-learning-v1', 'yaya-replan-usage-v1',
];

test('家长设置的知识点解析：规则模板分析、先备、来源、语音分段试听与 AgentRun，且不写学习状态', async ({ page }) => {
  await page.addInitScript(() => {
    const synthesis = window.speechSynthesis;
    synthesis.speak = (utterance) => {
      (window as unknown as { lastKnowledgeUtterance?: string }).lastKnowledgeUtterance = utterance.text;
      utterance.onstart?.(new SpeechSynthesisEvent('start', { utterance }));
      window.setTimeout(() => utterance.onend?.(new SpeechSynthesisEvent('end', { utterance })), 20);
    };
  });
  await page.goto('/');
  const storageBefore = await page.evaluate((keys) => Object.fromEntries(keys.map((key) => [key, localStorage.getItem(key)])), TRACKED_KEYS);
  const allStorageBefore = await page.evaluate(() => Object.fromEntries(Object.keys(localStorage).map((key) => [key, localStorage.getItem(key)])));

  await page.getByRole('button', { name: '家长设置' }).click();
  const settings = page.getByRole('dialog');
  const section = settings.getByRole('region', { name: '知识点解析与语音脚本' });
  await expect(section).toContainText('基于概念图与课程来源的规则模板');
  const picker = section.getByLabel('选择知识点');
  await expect(picker).toBeVisible();
  await expect(picker).toHaveValue('word:ball');

  await picker.selectOption('word:milk');
  const analysis = section.locator('.knowledge-analysis');
  await expect(analysis).toHaveAttribute('data-concept-id', 'word:milk');
  await expect(analysis).toHaveAttribute('data-model-version', 'rule-template-v1');
  await expect(analysis).toContainText('milk');
  await expect(analysis).toContainText('规则模板 · 0 次模型调用');
  await expect(analysis).toContainText('yaya-knowledge-analyst-prompt-v1');
  await expect(analysis).toContainText('confidence');
  await expect(analysis).toContainText('More milk');
  await expect(analysis).toContainText('water');
  await expect(analysis).toContainText('独立点选命中');
  await expect(analysis).toContainText('不是儿童掌握概率');

  // 来源可展开看到课程 document/chunk/quoteHash。
  await analysis.locator('.knowledge-sources summary').click();
  await expect(analysis).toContainText('course:yaya-starter-23-36@1');
  await expect(analysis).toContainText('unit-23-meals::unit-23-meals-lesson-1::unit-23-meals-words');
  await expect(analysis).toContainText('fnv1a-');

  // 分段语音脚本：逐段试听，只读不写。
  const scripts = analysis.locator('.knowledge-voice ol > li');
  expect(await scripts.count()).toBeGreaterThanOrEqual(3);
  expect(await scripts.count()).toBeLessThanOrEqual(6);
  await expect(scripts.first()).toContainText('认识这个知识点');
  const preview = analysis.getByRole('button', { name: '试听本段：认识这个知识点' });
  await expect(preview).toBeEnabled();
  await preview.click();
  await expect.poll(() => page.evaluate(() => (window as unknown as { lastKnowledgeUtterance?: string }).lastKnowledgeUtterance)).toContain('我们来认识「milk」');

  // AgentRun 显示两个只读规则模板 Agent；没有模型调用。
  await analysis.locator('.knowledge-agent-runs summary').click();
  await expect(analysis).toContainText('knowledge_analyst');
  await expect(analysis).toContainText('voice_script');
  await expect(analysis).toContainText('rule-template-v1');
  await expect(analysis).toContainText('yaya-voice-script-prompt-v1');
  await expect(analysis).toContainText('0ms');

  // C：统一 Agent 职责登记 + 本会话任务诊断（仅内存摘要；不记原文、不落 localStorage）。
  const diagnostics = settings.getByRole('region', { name: 'Agent 职责与任务诊断' });
  await expect(diagnostics).toBeVisible();
  await diagnostics.locator('.agent-role-registry summary').click();
  await expect(diagnostics).toContainText('学习规划 Agent（逻辑职责）');
  await expect(diagnostics).toContainText('可独立调用：是');
  await expect(diagnostics).toContainText('Teaching Tutor 的 chat 回合已接入 AgentTask');
  await expect(diagnostics).toContainText('实时传输/cards 仍既有服务');
  await expect(diagnostics).toContainText('不虚构自由协作');
  await diagnostics.locator('.agent-task-log summary').click();
  await expect(diagnostics).toContainText('本会话 Agent 任务');
  await expect(diagnostics).toContainText('knowledge_analyst');
  await expect(diagnostics).toContainText('voice_script');
  await expect(diagnostics).toContainText('只记录摘要与关联 ID');

  // 切换共读页概念：显示直接先备与对应页来源。
  await picker.selectOption('reading:bathtub-safari:2');
  await expect(analysis).toHaveAttribute('data-concept-id', 'reading:bathtub-safari:2');
  await expect(analysis).toContainText('直接先备');
  await expect(analysis).toContainText('water');
  await expect(analysis).toContainText('第 3 页');
  await expect(analysis).toContainText('第 2 页');

  // 解析/试听不写证据、决策、run、课堂进度、学习记忆或 usage。
  const storageAfter = await page.evaluate((keys) => Object.fromEntries(keys.map((key) => [key, localStorage.getItem(key)])), TRACKED_KEYS);
  expect(storageAfter).toEqual(storageBefore);
  const agentStorageKeys = await page.evaluate(() => Object.keys(localStorage).filter((key) => /agent|analysis|voice-script/i.test(key)));
  expect(agentStorageKeys).toEqual([]);
  const allStorageAfter = await page.evaluate(() => Object.fromEntries(Object.keys(localStorage).map((key) => [key, localStorage.getItem(key)])));
  const changedKeys = [...new Set([...Object.keys(allStorageBefore), ...Object.keys(allStorageAfter)])]
    .filter((key) => allStorageBefore[key] !== allStorageAfter[key]);
  // 设备语音不写日志；允许设备 TTS 的性能日志（非学习状态），其余所有 localStorage 必须不变。
  expect(changedKeys.filter((key) => key !== 'yaya-performance-v1')).toEqual([]);
});

test('实时课堂进行中不把知识脚本发给实时模型：知识试听禁用并提示，不新增 realtime 事件', async ({ page }) => {
  await installRealtimeHarness(page);
  await page.goto('/');
  await page.getByRole('button', { name: '实时', exact: true }).click();
  await page.getByRole('button', { name: '开始和芽芽对话' }).click();
  await expect.poll(() => page.evaluate(() => Boolean((window as unknown as { fakeChannel?: unknown }).fakeChannel))).toBe(true);
  await emitRealtime(page, { type: 'session.created' });
  await expect.poll(async () => (await realtimeEvents(page)).some((event) => event.type === 'session.update')).toBe(true);
  await emitRealtime(page, { type: 'session.updated' });
  await expect(page.getByRole('button', { name: '我在听，直接说' })).toBeVisible();

  await page.getByRole('button', { name: '家长设置' }).click();
  const section = page.getByRole('dialog').getByRole('region', { name: '知识点解析与语音脚本' });
  await section.getByLabel('选择知识点').selectOption('word:milk');
  await expect(section).toContainText('我们来认识「milk」');
  const preview = section.getByRole('button', { name: '试听本段：认识这个知识点' });
  await expect(preview).toBeDisabled();
  await expect(section).toContainText('实时课堂进行中：知识脚本试听已暂停，不会把脚本发送给实时模型');

  // 实时循环自身可能产生合法事件（如自动切换话题）；关键断言是任何 realtime 事件都不得携带知识脚本文本。
  await page.waitForTimeout(300);
  const realtimePayloads = (await realtimeEvents(page)).map((event) => JSON.stringify(event));
  expect(realtimePayloads.some((payload) => payload.includes('我们来认识') || payload.includes('认识这个知识点'))).toBe(false);
  expect(await page.evaluate(() => Object.keys(localStorage).filter((key) => /agent|analysis|voice-script/i.test(key)))).toEqual([]);
});
