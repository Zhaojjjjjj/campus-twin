import { test, expect, type Page } from '@playwright/test';
import type { SourceHealth, TwinSource } from '../src/data/types';

async function configure(page: Page, config: { mode: 'ws' | 'rest'; wsUrl?: string; restUrl?: string; restPollMs?: number }) {
  await page.route('**/src/config/campus.ts', async route => {
    const response = await route.fetch();
    const original = await response.text();
    const body = original.replace(/const DATA_SOURCE = [^;]+;/, `const DATA_SOURCE = ${JSON.stringify(config)};`);
    if (body === original) throw new Error('数据源测试配置未命中实际导出');
    await route.fulfill({ response, body });
  });
}

async function ready(page: Page) {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__twin?.store));
}

const headers = { 'access-control-allow-origin': '*' };

// A test context must not reload halfway through an assertion when another task edits source.
test.beforeEach(async ({ page }) => {
  await page.route('**/@vite/client', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
});

test('显式远端缺地址不静默回模拟，资产档案保留但控制待同步', async ({ page }) => {
  await configure(page, { mode: 'ws' });
  await ready(page);
  await page.evaluate(() => window.__twin.showAssetDetail('A-F3-L1'));
  await expect(page.locator('#src-label')).toContainText('WebSocket');
  await expect(page.locator('.d-status')).toHaveText('状态待同步');
  await expect(page.locator('.d-health')).toContainText('配置');
  await expect(page.locator('.d-actions button')).toBeDisabled();
  await expect(page.locator('#btn-alarm')).toBeDisabled();
});

test('REST连接成功不代表设备同步，空快照不伪造在线', async ({ page }) => {
  await configure(page, { mode: 'rest', restUrl: 'https://twin.test', restPollMs: 3000 });
  await page.route('https://twin.test/snapshot', route => route.fulfill({ headers, json: { states: {} } }));
  await ready(page);
  await page.evaluate(() => window.__twin.showAssetDetail('A-F3-L1'));
  await expect(page.locator('.d-health')).toContainText('已连接');
  await expect(page.locator('.d-status')).toHaveText('状态待同步');
  await expect(page.locator('.d-action-note')).toHaveText('等待设备状态同步');
  await expect(page.locator('.d-actions button')).toBeDisabled();
});

test('真实详情消费HTTP失败，原始设备时间不被接收时间覆盖', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await configure(page, { mode: 'rest', restUrl: 'https://twin.test', restPollMs: 3000 });
  await page.route('https://twin.test/snapshot', route => route.fulfill({ headers, json: { states: { 'A-F3-L1': { status: 'online', on: true, ts: 1700000000 } } } }));
  await page.route('https://twin.test/command', route => route.fulfill({ headers, status: 503, body: 'unavailable' }));
  await ready(page);
  await expect.poll(() => page.evaluate(() => window.__twin.store.getState('A-F3-L1')?.status)).toBe('online');
  await page.evaluate(() => window.__twin.showAssetDetail('A-F3-L1'));
  await expect(page.locator('.d-updated time')).toHaveAttribute('datetime', '2023-11-14T22:13:20.000Z');
  await page.locator('.d-actions button').click();
  await expect(page.locator('.d-action-feedback')).toContainText('503');
  await expect(page.locator('.d-action-feedback')).toHaveAttribute('role', 'alert');
  expect(errors).toEqual([]);
});

test('连接健康独立更新已打开详情，断线不伪造业务离线或设备时间', async ({ page }) => {
  await configure(page, { mode: 'rest', restUrl: 'https://twin.test', restPollMs: 3000 });
  await page.route('https://twin.test/snapshot', route => route.fulfill({ headers, json: { states: { 'A-F3-L1': { status: 'online', on: true, ts: 1700000000 } } } }));
  await ready(page);
  await expect.poll(() => page.evaluate(() => window.__twin.store.getState('A-F3-L1')?.status)).toBe('online');
  await page.evaluate(() => {
    window.__twin.showAssetDetail('A-F3-L1');
    document.querySelector('.d-actions button')!.setAttribute('data-identity', 'stable');
    window.dispatchEvent(new PageTransitionEvent('pagehide'));
  });
  await expect(page.locator('.d-health')).toContainText('连接已停止');
  await expect(page.locator('.d-actions button')).toBeDisabled();
  await expect(page.locator('.d-actions button')).toHaveAttribute('data-identity', 'stable');
  await expect(page.locator('.d-status')).toHaveText('在线');
  expect(await page.evaluate(() => window.__twin.store.getState('A-F3-L1')?.ts)).toBe(1700000000);
});

test('遥测仅刷新当前资产一次，接收时间变化不重写HUD或无关详情', async ({ page }) => {
  await ready(page);
  const result = await page.evaluate(() => {
    const { store } = window.__twin;
    let publishHealth!: (health: SourceHealth) => void;
    const source: TwinSource = {
      label: 'WebSocket 测试', kind: 'ws', health: { kind: 'ws', status: 'connected' },
      start() {}, stop() {}, command() {}, injectAlarm() {}, onEvent() {},
      onHealth(cb) { publishHealth = cb; return () => {}; }
    };
    store.bindSource(source);
    store.setState('A-F3-L1', { status: 'online', on: true });
    window.__twin.showAssetDetail('A-F3-L1');
    const scroll = document.querySelector<HTMLElement>('.d-scroll')!;
    const descriptor = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!;
    let reads = 0;
    Object.defineProperty(scroll, 'scrollTop', {
      configurable: true,
      get() { reads++; return descriptor.get!.call(this) as number; },
      set(value: number) { descriptor.set!.call(this, value); }
    });
    const observer = new MutationObserver(() => {});
    observer.observe(document.querySelector('#src-label')!.parentElement!, { childList: true, subtree: true, attributes: true });
    observer.observe(document.querySelector('#btn-alarm')!, { childList: true, subtree: true, attributes: true });
    store.setState('A-F3-L1', { on: false });
    const selected = reads;
    reads = 0;
    store.setState('A-F3-L2', { status: 'online', on: true });
    publishHealth({ kind: 'ws', status: 'connected', lastReceivedAtMs: 1700000000000 });
    publishHealth({ kind: 'ws', status: 'connected', lastReceivedAtMs: 1700000000001 });
    const unrelated = reads;
    const hudMutations = observer.takeRecords().length;
    observer.disconnect();
    return { selected, unrelated, hudMutations, value: document.querySelector('.state-row dd')!.textContent };
  });
  expect(result).toEqual({ selected: 1, unrelated: 0, hudMutations: 0, value: '已关闭' });
});

for (const viewport of [{ width: 1440, height: 960 }, { width: 390, height: 844 }, { width: 812, height: 375 }]) {
  test(`${viewport.width}×${viewport.height}关闭再打开同资产仍等待原命令，不重复发送toggle`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await configure(page, { mode: 'rest', restUrl: 'https://twin.test', restPollMs: 3000 });
    await page.route('https://twin.test/snapshot', route => route.fulfill({ headers, json: { states: { 'A-F3-L1': { status: 'online', on: true } } } }));
    let sends = 0;
    let finish!: () => void;
    const pending = new Promise<void>(resolve => { finish = resolve; });
    await page.route('https://twin.test/command', async route => {
      sends++;
      await pending;
      await route.fulfill({ headers, status: 204 });
    });
    await ready(page);
    await expect.poll(() => page.evaluate(() => window.__twin.store.getState('A-F3-L1')?.status)).toBe('online');
    await page.evaluate(() => { window.__twin.enterBuilding('A'); window.__twin.enterFloor(2); window.__twin.showAssetDetail('A-F3-L1'); });
    await page.locator('.d-actions button').click();
    await expect.poll(() => sends).toBe(1);
    await expect(page.locator('.d-action-feedback')).toBeVisible();
    await expect(page.locator('.d-action-feedback')).toContainText('正在发送');
    await expect(page.locator('.d-action-feedback')).toHaveAttribute('role', 'status');
    await expect(page.locator('.d-action-feedback')).toHaveAttribute('aria-live', 'polite');
    await expect(page.locator('.d-source')).toBeVisible();
    await expect(page.locator('.d-health')).toBeVisible();
    if (viewport.width <= 820) {
      await expect(page.locator('.d-summary-toggle')).toHaveAttribute('aria-expanded', 'false');
      await expect(page.locator('.d-scroll')).toBeHidden();
    }
    await page.locator('.d-close').click();
    await page.evaluate(() => window.__twin.showAssetDetail('A-F3-L1'));
    await expect(page.locator('.d-actions button')).toBeDisabled();
    await expect(page.locator('.d-action-note')).toContainText('等待');
    await expect(page.locator('.d-source')).toBeVisible();
    await expect(page.locator('.d-health')).toBeVisible();
    finish();
    await expect(page.locator('.d-actions button')).toBeEnabled();
    expect(sends).toBe(1);
  });
}

test('BFCache恢复幂等重启数据源，默认模拟的操作和演练仍可用', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => {
    window.dispatchEvent(new PageTransitionEvent('pagehide'));
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    window.dispatchEvent(new PageTransitionEvent('pageshow', { persisted: true }));
    window.__twin.showAssetDetail('A-F3-L1');
  });
  await expect(page.locator('.d-health')).toContainText('本地模拟');
  await expect(page.locator('.d-actions button')).toBeEnabled();
  await page.locator('.d-actions button').click();
  await expect(page.locator('.d-action-feedback')).toContainText('已调用：');
  await page.locator('#btn-alarm').click();
  await expect(page.locator('#btn-alarm')).toHaveAttribute('aria-pressed', 'true');
});
