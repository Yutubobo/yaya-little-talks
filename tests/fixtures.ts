import { test as base, expect } from '@playwright/test';

export { expect };
export type { Page } from '@playwright/test';

/**
 * 业务内 `window.confirm` 的测试夹具。
 * - 默认 `accept`：只自动接受本轮新增的“确认结束/跳过/退出…”按钮级二次确认，
 *   其余原生确认（导入/清空/全清/卸载）仍走真实 dialog 事件，供原有 dismiss/accept 测试控制。
 * - `native`：全部交给真实 dialog 事件，用于新测试逐项断言取消/确认。
 */
export const test = base.extend<{ exitConfirmMode: 'accept' | 'native' }>({
  exitConfirmMode: ['accept', { option: true }],
  page: async ({ page, exitConfirmMode }, use) => {
    if (exitConfirmMode === 'accept') {
      await page.addInitScript(() => {
        const nativeConfirm = window.confirm.bind(window);
        window.confirm = (message?: string) => {
          if (typeof message === 'string' && /^确认(结束|跳过|退出)/.test(message)) return true;
          return nativeConfirm(message);
        };
      });
    }
    await use(page);
  },
});
