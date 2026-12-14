import { expect, test } from '@playwright/test';

type TestHealth = { kind: 'rest'; status: 'connecting' | 'connected' | 'degraded'; error?: string };
interface TestSource { setHealth(health: TestHealth): void }

test('工作台打开期间实时反映数据源健康状态变化', async ({ page }) => {
  test.setTimeout(90000);
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as unknown as { __twin?: unknown }).__twin));
  await page.evaluate(() => {
    const target = window as unknown as { __twin: { store: { bindSource(source: unknown): void } }; __testSource?: TestSource };
    let publishHealth: ((health: TestHealth) => void) | undefined;
    const source = {
      kind: 'rest',
      label: 'QA telemetry gateway',
      health: { kind: 'rest', status: 'connecting' },
      start() {},
      stop() {},
      command() {},
      injectAlarm() {},
      onEvent() { return () => {}; },
      onHealth(callback: typeof publishHealth) { publishHealth = callback; return () => {}; }
    };
    target.__testSource = {
      setHealth(health) {
        source.health = health;
        publishHealth?.(health);
      }
    };
    target.__twin.store.bindSource(source);
  });

  await page.getByRole('button', { name: '搜索设备' }).click();
  const status = page.locator('#workspace-source-status');
  await expect(status).toContainText('QA telemetry gateway · 来源连接中');

  await page.evaluate(() => (window as unknown as { __testSource: TestSource }).__testSource.setHealth({ kind: 'rest', status: 'connected' }));
  await expect(status).toContainText('QA telemetry gateway · 来源已连接');

  await page.evaluate(() => (window as unknown as { __testSource: TestSource }).__testSource.setHealth({ kind: 'rest', status: 'degraded', error: '网关暂不可用' }));
  await expect(status).toContainText('QA telemetry gateway · 来源异常 · 网关暂不可用');
});
