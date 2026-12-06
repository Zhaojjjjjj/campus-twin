import { test, expect, type Page } from '@playwright/test';

async function ready(page: Page) {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__twin?.engine));
}
const openEvents = (page: Page) => page.getByRole('button', { name: /^会话事件/ }).first().click();

test('ticker按事件ID原位更新，已读和恢复不插入或重播同条记录', async ({ page }) => {
  await ready(page);
  const id = await page.evaluate(() => {
    const store = window.__twin.store as any;
    store.setState('A-F3-L1', { status: 'warning' });
    return store.events.active.find((row: any) => row.assetId === 'A-F3-L1').id;
  });
  const row = page.locator(`#ticker .log-row[data-event-id="${id}"]`);
  await expect(row).toBeVisible();
  await row.evaluate(el => { (window as any).__tickerRow = el; });
  await page.evaluate(id => {
    const store = window.__twin.store as any;
    store.events.markRead(id);
    store.setState('A-F3-L1', { status: 'online' });
  }, id);
  await expect(row).toContainText('已恢复');
  expect(await row.evaluate(el => el === (window as any).__tickerRow && el.getAnimations().length === 0)).toBe(true);
  await expect(page.locator(`#ticker [data-event-id="${id}"]`)).toHaveCount(1);
});

test('真实UI告警定位与本会话已读不改变设备状态', async ({ page }) => {
  await ready(page);
  const id = await page.evaluate(() => {
    const store = window.__twin.store as any;
    store.setState('A-F3-L1', { status: 'alarm' });
    return store.events?.active.find((row: any) => row.assetId === 'A-F3-L1')?.id;
  });
  await openEvents(page);
  const dialog = page.locator('#workspace-dialog');
  await expect(dialog).toContainText('不代表设备恢复');
  const row = dialog.locator(`.session-event-row[data-event-id="${id}"]`);
  await expect(row).toBeVisible();
  await row.getByRole('button', { name: '本会话已读', exact: true }).click();
  expect(await page.evaluate(() => window.__twin.store.getState('A-F3-L1')?.status)).toBe('alarm');
  await expect(row).toContainText('已读');
  await row.getByRole('button', { name: '定位设备', exact: true }).click();
  await expect(dialog).not.toBeVisible();
  await expect(page.locator('#detail')).toContainText('A-F3-L1');
  await expect(page.locator('#detail .d-close')).toBeFocused();
  expect(await page.evaluate(() => (window.__twin as any).context)).toMatchObject({ mode: 'floor', buildingId: 'A', floorIdx: 2, selectedId: 'A-F3-L1' });
});

test('事件列表分页有界，恢复和已读只更新原有行且不会重播入场', async ({ page }) => {
  await ready(page);
  const id = await page.evaluate(() => {
    const store = window.__twin.store as any;
    store.setState('A-F3-L1', { status: 'warning' });
    for (let i = 0; i < 260; i++) store.applyEvent({ kind: 'log', text: `会话日志 ${i}` });
    return store.events?.active.find((row: any) => row.assetId === 'A-F3-L1')?.id;
  });
  await openEvents(page);
  const dialog = page.locator('#workspace-dialog');
  await dialog.getByRole('button', { name: '全部事件', exact: true }).click();
  await expect(dialog.locator('.session-event-row')).toHaveCount(50);
  const row = dialog.locator(`.session-event-row[data-event-id="${id}"]`);
  await expect(row).toBeVisible();
  await row.evaluate(el => { (window as any).__eventIdentity = el; });
  await row.getByRole('button', { name: '本会话已读', exact: true }).click();
  expect(await row.evaluate(el => el === (window as any).__eventIdentity)).toBe(true);
  await page.evaluate(() => (window.__twin.store as any).setState('A-F3-L1', { status: 'online' }));
  await expect(row).toContainText('已恢复');
  expect(await row.evaluate(el => el === (window as any).__eventIdentity)).toBe(true);
  await expect(dialog.locator('.session-event-row')).toHaveCount(50);
  await dialog.getByRole('button', { name: '下一页', exact: true }).click();
  await expect(dialog.locator('.workspace-page-label')).toContainText('2 /');
});

test('演练和烟感自检标注用途，原三条ticker只消费一次日志', async ({ page }) => {
  await ready(page);
  await page.getByRole('button', { name: '消防演练', exact: true }).click();
  await openEvents(page);
  const dialog = page.locator('#workspace-dialog');
  await expect(dialog.locator('.session-event-row', { hasText: '演练' })).toHaveCount(1);
  expect(await page.evaluate(() => (window.__twin.store as any).events.active.filter((row: any) => row.kind === 'incident').length)).toBe(0);
  await dialog.getByRole('button', { name: '关闭空间工作台', exact: true }).click();
  await page.getByRole('button', { name: '结束演练', exact: true }).click();
  await page.evaluate(() => (window.__twin.store as any).applyEvent({ kind: 'log', text: '唯一测试日志 <img src=x>' }));
  await expect(page.locator('#ticker .log-row', { hasText: '唯一测试日志' })).toHaveCount(1);
  await expect(page.locator('#ticker img')).toHaveCount(0);
  expect(await page.locator('#ticker .log-row').count()).toBeLessThanOrEqual(3);
});

test('手机事件入口先关闭抽屉，Escape不丢当前空间且焦点回可见按钮', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await ready(page);
  await page.evaluate(() => { window.__twin.enterBuilding('A'); window.__twin.enterFloor(2); });
  await page.getByRole('button', { name: '打开空间导航', exact: true }).click();
  await openEvents(page);
  await expect(page.locator('#space-nav')).toBeHidden();
  await expect(page.locator('#workspace-dialog')).toBeVisible();
  const url = page.url();
  await page.keyboard.press('Escape');
  await expect(page.locator('#workspace-dialog')).not.toBeVisible();
  await expect(page.getByRole('button', { name: '打开空间导航', exact: true })).toBeFocused();
  expect(page.url()).toBe(url);
});

test('批量事件逐条更新ticker但仅合帧计算摘要，不逐条复制全部活动记录', async ({ page }) => {
  await ready(page);
  const result = await page.evaluate(async () => {
    window.dispatchEvent(new Event('pagehide'));
    const store = window.__twin.store as any;
    const ids = [...store.assets.keys()].slice(0, 120) as string[];
    for (const id of ids) store.setState(id, { status: 'online' });
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const events = store.events;
    const active = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(events), 'active')!.get!;
    let reads = 0;
    Object.defineProperty(events, 'active', { configurable: true, get() { reads++; return active.call(this); } });
    try {
      for (const id of ids) store.setState(id, { status: 'warning' });
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
      return {
        reads, count: active.call(events).length,
        badge: document.getElementById('event-count')!.textContent,
        tickerRows: document.querySelectorAll('#ticker .log-row').length
      };
    } finally { delete events.active; }
  });
  expect(result.reads).toBeLessThanOrEqual(4);
  expect(result.badge).toBe(String(result.count));
  expect(result.count).toBeGreaterThanOrEqual(120);
  expect(result.tickerRows).toBeLessThanOrEqual(3);
});
