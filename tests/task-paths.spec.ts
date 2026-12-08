import { test, expect, type Page, type TestInfo } from '@playwright/test';

// Keep source edits from reloading an in-flight task; all pages belong to isolated headless contexts.
const freezeHmr = (page: Page) => page.route('**/@vite/client', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
test.beforeEach(async ({ page }) => { await freezeHmr(page); });
async function ready(page: Page, hash = '') {
  await page.goto(`/${hash}`);
  await page.waitForFunction(() => Boolean(window.__twin?.engine));
}
const openSearch = (page: Page) => page.getByRole('button', { name: '搜索设备', exact: true }).click();
const openEvents = (page: Page) => page.getByRole('button', { name: /^会话事件/ }).first().click();
const dialog = (page: Page) => page.locator('#workspace-dialog');
const spatial = (page: Page) => page.evaluate(() => (window.__twin as any).context);
async function incident(page: Page) {
  return page.evaluate(() => {
    window.dispatchEvent(new Event('pagehide'));
    const store = window.__twin.store as any;
    store.setState('A-F3-L1', { status: 'online', on: true });
    store.setState('A-F3-L1', { status: 'alarm' });
    return store.events.active.find((row: any) => row.assetId === 'A-F3-L1').id as string;
  });
}
function recorder() {
  const started = performance.now();
  const steps: { action: string; elapsedMs: number; result: unknown }[] = [];
  return {
    async step(action: string, run: () => Promise<unknown>) {
      const start = performance.now();
      const result = await run();
      steps.push({ action, elapsedMs: performance.now() - start, result: result ?? 'ok' });
      return result;
    },
    async finish(info: TestInfo, result: unknown) {
      const data = { kind: 'automated-task-baseline-not-human-research', revision: process.env.TASK_BASELINE_REVISION ?? 'working-tree',
        elapsedMs: performance.now() - started, steps, result };
      console.log(`TASK_BASELINE ${JSON.stringify(data)}`);
      await info.attach('automated-task-baseline.json', { body: JSON.stringify(data, null, 2), contentType: 'application/json' });
    }
  };
}

test('自动化基线：搜索指定设备定位', async ({ page }, info) => {
  await ready(page);
  const record = recorder();
  await record.step('打开搜索设备', () => openSearch(page));
  await record.step('输入指定编号 A-F3-L1', () => dialog(page).getByRole('searchbox').fill('A-F3-L1'));
  await record.step('激活匹配设备行并验证登记楼层', async () => {
    await dialog(page).locator('[data-asset-id="A-F3-L1"]').click();
    await expect(page.locator('#detail')).toContainText('A-F3-L1');
    expect(await spatial(page)).toMatchObject({ mode: 'floor', buildingId: 'A', floorIdx: 2, selectedId: 'A-F3-L1' });
    return spatial(page);
  });
  await record.finish(info, { outcome: 'located', url: page.url(), steps: 3 });
});

test('自动化基线：会话异常定位', async ({ page }, info) => {
  await ready(page);
  const id = await incident(page);
  const record = recorder();
  await record.step('打开会话事件（受控注入异常）', () => openEvents(page));
  await record.step('从活动异常行定位设备并验证登记楼层', async () => {
    await dialog(page).locator(`[data-event-id="${id}"] [data-action="locate"]`).click();
    await expect(page.locator('#detail')).toContainText('A-F3-L1');
    expect(await spatial(page)).toMatchObject({ mode: 'floor', buildingId: 'A', floorIdx: 2, selectedId: 'A-F3-L1' });
    return spatial(page);
  });
  await record.finish(info, { outcome: 'located', eventId: id, steps: 2 });
});

test('自动化基线：位置链接交给另一个隔离context', async ({ page, browser }, info) => {
  await ready(page, '#v1/floor/A/3?asset=A-F3-L1&view=top&time=1440');
  const record = recorder();
  await record.step('打开收藏与分享', () => page.getByRole('button', { name: '收藏与分享', exact: true }).click());
  await record.step('切换分享链接栏目', () => dialog(page).getByRole('button', { name: '分享链接', exact: true }).click());
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('Denied in isolated test'); } } }));
  await record.step('复制被拒后显示可手动选择的完整链接', async () => {
    await dialog(page).getByRole('button', { name: '复制当前视图链接', exact: true }).click();
    await expect(page.locator('#share-feedback')).toContainText('手动复制');
    await expect(page.locator('#workspace-share-link')).toBeFocused();
  });
  const link = await page.locator('#workspace-share-link').inputValue();
  const receiver = await browser.newContext();
  try {
    await record.step('将完整链接交给全新临时context并验证目标/视角/时间', async () => {
      const received = await receiver.newPage();
      await freezeHmr(received);
      await received.goto(link);
      await received.waitForFunction(() => Boolean(window.__twin?.engine));
      expect(await spatial(received)).toMatchObject({ mode: 'floor', buildingId: 'A', floorIdx: 2, selectedId: 'A-F3-L1', view: 'top', timeMinutes: 1440 });
      return spatial(received);
    });
    await record.finish(info, { outcome: 'handoff-located', link, steps: 4, clipboard: 'fallback' });
  } finally { await receiver.close(); }
});

const returnSearch = (page: Page) => page.locator('#detail').getByRole('button', { name: '返回搜索结果', exact: true });
const returnEvents = (page: Page) => page.locator('#detail').getByRole('button', { name: '返回事件结果', exact: true });
const share = (page: Page) => page.locator('#detail').getByRole('button', { name: '分享位置', exact: true });
async function locateSearch(page: Page, id = 'A-F3-L1') {
  await openSearch(page);
  await dialog(page).getByRole('searchbox').fill(id);
  await dialog(page).locator(`[data-asset-id="${id}"]`).click();
}
async function watchSpatialWrites(page: Page) {
  return page.evaluate(() => {
    const t = window.__twin;
    const fly = t.engine!.flyTo;
    (window as any).__taskFlies = 0;
    t.engine!.flyTo = (...args) => { (window as any).__taskFlies++; return fly(...args); };
    return { url: location.href, length: history.length, context: (t as any).context };
  });
}
async function expectNoSpatialWrites(page: Page, before: Awaited<ReturnType<typeof watchSpatialWrites>>) {
  expect(page.url()).toBe(before.url);
  expect(await spatial(page)).toEqual(before.context);
  expect(await page.evaluate(() => ({ flies: (window as any).__taskFlies, length: history.length })))
    .toEqual({ flies: 0, length: before.length });
}

test('阶段1：搜索保留过滤页码稳定行焦点与列表滚动，返回不导航', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  await openSearch(page);
  const d = dialog(page);
  await d.getByRole('searchbox').fill('A-');
  await d.getByLabel('搜索楼栋').selectOption('A');
  await d.getByLabel('设备类型').selectOption('light');
  await d.locator('#workspace-search-next').click();
  const label = await d.locator('#workspace-search-page').textContent();
  const row = d.locator('.search-result').nth(12);
  const id = await row.getAttribute('data-asset-id');
  await row.scrollIntoViewIfNeeded();
  const scroll = await row.evaluate(el => {
    (window as any).__taskSearchRow = el;
    return el.closest('.workspace-list-scroll')!.scrollTop;
  });
  expect(scroll).toBeGreaterThan(0);
  await row.click();
  await expect(returnSearch(page)).toBeVisible();
  await expect(page.locator('#detail .d-actions button')).toHaveCount(1);
  expect(await returnSearch(page).evaluate(el => el.closest('.d-actions'))).toBeNull();
  const before = await watchSpatialWrites(page);
  await returnSearch(page).click();
  await expect(d).toBeVisible();
  await expect(d.getByRole('searchbox')).toHaveValue('A-');
  await expect(d.getByLabel('搜索楼栋')).toHaveValue('A');
  await expect(d.getByLabel('设备类型')).toHaveValue('light');
  await expect(d.locator('#workspace-search-page')).toHaveText(label!);
  const restored = d.locator(`[data-asset-id="${id}"]`);
  await expect(restored).toBeFocused();
  expect(await restored.evaluate(el => el === (window as any).__taskSearchRow)).toBe(true);
  expect(await restored.evaluate(el => el.closest('.workspace-list-scroll')!.scrollTop)).toBeCloseTo(scroll, 0);
  await expectNoSpatialWrites(page, before);
});

test('阶段1：事件保留未读筛选页码与稳定事件行，不依赖当前排序序号', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => {
    window.dispatchEvent(new Event('pagehide'));
    const store = window.__twin.store as any;
    const ids = [...store.assets.values()].filter((asset: any) => asset.type === 'light').slice(0, 80).map((asset: any) => asset.id);
    for (const id of ids) { store.setState(id, { status: 'online' }); store.setState(id, { status: 'warning' }); }
  });
  await openEvents(page);
  const d = dialog(page);
  await d.getByRole('button', { name: '未读', exact: true }).click();
  await d.locator('#workspace-event-next').click();
  const row = d.locator('.session-event-row').nth(9);
  const id = await row.getAttribute('data-event-id');
  const locate = row.locator('[data-action="locate"]');
  await locate.scrollIntoViewIfNeeded();
  const scroll = await row.evaluate(el => {
    (window as any).__taskEventRow = el;
    return el.closest('.workspace-list-scroll')!.scrollTop;
  });
  await locate.click();
  await expect(returnEvents(page)).toBeVisible();
  const before = await watchSpatialWrites(page);
  await returnEvents(page).click();
  await expect(d.locator('[data-event-filter="unread"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(d.locator('#workspace-event-page')).toHaveText('2 / 2');
  const restored = d.locator(`[data-event-id="${id}"]`);
  await expect(restored.locator('[data-action="locate"]')).toBeFocused();
  expect(await restored.evaluate(el => el === (window as any).__taskEventRow)).toBe(true);
  expect(await restored.evaluate(el => el.closest('.workspace-list-scroll')!.scrollTop)).toBeCloseTo(scroll, 0);
  await expectNoSpatialWrites(page, before);
});

test('阶段1：搜索原行因状态过滤消失时回主控件并提示，不复活旧数据', async ({ page }) => {
  await ready(page);
  await incident(page);
  await openSearch(page);
  await dialog(page).getByRole('searchbox').fill('A-F3-L1');
  await dialog(page).getByLabel('设备状态').selectOption('alarm');
  await dialog(page).locator('[data-asset-id="A-F3-L1"]').click();
  await expect(returnSearch(page)).toBeVisible();
  await page.evaluate(() => (window.__twin.store as any).setState('A-F3-L1', { status: 'online' }));
  await returnSearch(page).click();
  await expect(dialog(page).getByRole('searchbox')).toBeFocused();
  await expect(dialog(page).getByLabel('设备状态')).toHaveValue('alarm');
  await expect(dialog(page).locator('[data-asset-id="A-F3-L1"]')).toHaveCount(0);
  await expect(dialog(page).getByRole('status').filter({ hasText: '原结果已不在当前列表' })).toBeVisible();
});

for (const removed of ['recovered', 'read'] as const) {
  test(`阶段1：事件原行${removed}后安全fallback且不复活记录`, async ({ page }) => {
    await ready(page);
    const id = await incident(page);
    await openEvents(page);
    if (removed === 'read') await dialog(page).getByRole('button', { name: '未读', exact: true }).click();
    await dialog(page).locator(`[data-event-id="${id}"] [data-action="locate"]`).click();
    await expect(returnEvents(page)).toBeVisible();
    await page.evaluate(({ id, removed }) => {
      const store = window.__twin.store as any;
      if (removed === 'read') store.events.markRead(id);
      else store.setState('A-F3-L1', { status: 'online' });
    }, { id, removed });
    await returnEvents(page).click();
    await expect(dialog(page).locator(`[data-event-filter="${removed === 'read' ? 'unread' : 'active'}"]`)).toBeFocused();
    await expect(dialog(page).locator(`[data-event-id="${id}"]`)).toHaveCount(0);
    await expect(dialog(page).getByRole('status').filter({ hasText: '原结果已不在当前列表' })).toBeVisible();
    await expect(page.locator('#detail .d-return')).toBeHidden();
  });
}

for (const reducedMotion of ['reduce', 'no-preference'] as const) {
  test(`阶段1：同资产搜索事件来源替换不重建详情与阅读按钮 ${reducedMotion}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion });
    await ready(page);
    const id = await incident(page);
    await page.evaluate(() => {
      const store = window.__twin.store as any;
      store.assets.get('A-F3-L1').meta = Object.fromEntries(Array.from({ length: 24 }, (_, i) => [`档案${i}`, `参数${i}`]));
    });
    await locateSearch(page);
    await expect(returnSearch(page)).toBeVisible();
    await page.locator('#detail .d-meta-summary').click();
    const reading = await page.locator('#detail').evaluate(el => {
      const scroll = el.querySelector<HTMLElement>('.d-scroll')!;
      scroll.scrollTop = 90;
      (window as any).__taskDetailNodes = ['.d-close', '.d-scroll', '.d-meta-details', '.d-actions button', '.d-return', '.d-share'].map(s => el.querySelector(s));
      return scroll.scrollTop;
    });
    expect(reading).toBeGreaterThan(0);
    await openEvents(page);
    await dialog(page).locator(`[data-event-id="${id}"] [data-action="locate"]`).click();
    await expect(returnEvents(page)).toBeVisible();
    await expect(returnSearch(page)).toHaveCount(0);
    await expect(page.locator('#detail .d-meta-details')).toHaveAttribute('open', '');
    expect(await page.locator('#detail .d-scroll').evaluate(el => el.scrollTop)).toBe(reading);
    expect(await page.locator('#detail').evaluate(el => ['.d-close', '.d-scroll', '.d-meta-details', '.d-actions button', '.d-return', '.d-share']
      .every((s, i) => el.querySelector(s) === (window as any).__taskDetailNodes[i]))).toBe(true);
    await returnEvents(page).click();
    await expect(dialog(page).locator(`[data-event-id="${id}"] [data-action="locate"]`)).toBeFocused();
    await dialog(page).getByRole('button', { name: '搜索设备', exact: true }).click();
    await dialog(page).locator('[data-asset-id="A-F3-L1"]').click();
    await expect(returnSearch(page)).toBeVisible();
    await returnSearch(page).click();
    await expect(dialog(page).locator('[data-asset-id="A-F3-L1"]')).toBeFocused();
  });
}

test('阶段1：展示调整保留来源，history与同hash重放清来源但不重建同目标详情', async ({ page }) => {
  await ready(page);
  await locateSearch(page);
  await page.locator('#detail .d-close').evaluate(el => { (window as any).__taskClose = el; });
  await page.locator('#btn-view-top').click();
  await page.locator('#time-slider').evaluate(el => {
    (el as HTMLInputElement).value = '12'; el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await page.setViewportSize({ width: 1400, height: 900 });
  await expect(returnSearch(page)).toBeVisible();
  await page.goBack();
  await expect(page.locator('#detail')).toContainText('A-F3-L1');
  await expect(returnSearch(page)).toHaveCount(0);
  expect(await page.locator('#detail .d-close').evaluate(el => el === (window as any).__taskClose)).toBe(true);
  await page.goForward();
  await expect(returnSearch(page)).toHaveCount(0);
  await locateSearch(page);
  await expect(returnSearch(page)).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new HashChangeEvent('hashchange')));
  await expect(returnSearch(page)).toHaveCount(0);
  await locateSearch(page);
  await page.evaluate(() => window.__twin.showAssetDetail('A-F3-L2'));
  await expect(returnSearch(page)).toHaveCount(0);
  await locateSearch(page);
  await page.locator('#detail .d-close').click();
  await page.evaluate(() => window.__twin.showAssetDetail('A-F3-L1'));
  await expect(returnSearch(page)).toHaveCount(0);
});

test('阶段1：普通拾取不继承来源，关闭只清selection且不改变hash', async ({ page }) => {
  await ready(page, '#v1/floor/A/3?time=600');
  await page.evaluate(() => {
    window.dispatchEvent(new Event('pagehide'));
    const e = window.__twin.engine!;
    (window as any).__taskOverview = { position: e.camera.position.toArray(), target: e.controls.target.toArray() };
  });
  await locateSearch(page);
  await expect(returnSearch(page)).toBeVisible();
  const point = await page.evaluate(() => {
    const { engine: e, buildings } = window.__twin;
    const saved = (window as any).__taskOverview;
    e!.flyTo(e!.camera.position.clone().fromArray(saved.position), e!.controls.target.clone().fromArray(saved.target), 0);
    e!.scene.updateMatrixWorld(true); e!.camera.updateMatrixWorld(true);
    const pick = buildings!.find(b => b.cfg.id === 'A')!.floors[2].instPicks.find(p => p.resolve(0) === 'A-F3-L1')!;
    const mesh = pick.mesh as import('three').InstancedMesh;
    const matrix = mesh.matrix.clone(); mesh.getMatrixAt(0, matrix);
    const p = mesh.position.clone().setFromMatrixPosition(matrix).applyMatrix4(mesh.matrixWorld).project(e!.camera);
    const rect = e!.renderer.domElement.getBoundingClientRect();
    return { x: rect.left + (p.x + 1) * rect.width / 2, y: rect.top + (1 - p.y) * rect.height / 2 };
  });
  await page.mouse.click(point.x, point.y);
  await expect(page.locator('#detail')).toContainText('A-F3-L1');
  await expect(returnSearch(page)).toHaveCount(0);
  const before = await watchSpatialWrites(page);
  await page.locator('#detail .d-close').click();
  await expect(page.locator('#detail')).toBeHidden();
  expect(page.url()).toBe(before.url);
  expect(await page.evaluate(() => (window as any).__taskFlies)).toBe(0);
  expect(await spatial(page)).toMatchObject({ mode: 'floor', floorIdx: 2, selectedId: null });
});

for (const unavailable of ['disconnected', 'offline', 'stale', 'pending'] as const) {
  test(`阶段1：${unavailable}仅禁用设备操作，返回与分享仍可用`, async ({ page }) => {
    await ready(page);
    await page.evaluate(unavailable => {
      const store = window.__twin.store as any;
      let finish: (receipt: unknown) => void;
      store.bindSource({
        label: '任务导航测试源', kind: 'ws', health: { kind: 'ws', status: unavailable === 'disconnected' ? 'degraded' : 'connected' },
        start() {}, stop() {}, onEvent() {}, injectAlarm() {},
        command() { return new Promise(resolve => { finish = resolve; (window as any).__taskFinish = finish; }); }
      });
      store.setState('A-F3-L1', { status: unavailable === 'offline' ? 'offline' : 'online', on: true });
      if (unavailable === 'stale') store.setStaleAfter('A-F3-L1', 1);
      if (unavailable === 'pending') void store.command({ type: 'light.toggle', id: 'A-F3-L1' });
    }, unavailable);
    await locateSearch(page);
    if (unavailable === 'stale') await expect(page.locator('#detail .d-health')).toContainText('状态已过期');
    await expect(page.locator('#detail .d-actions button')).toHaveCount(1);
    await expect(page.locator('#detail .d-actions button')).toBeDisabled();
    await expect(returnSearch(page)).toBeEnabled();
    await expect(share(page)).toBeEnabled();
    await returnSearch(page).click();
    await expect(dialog(page).locator('[data-asset-id="A-F3-L1"]')).toBeFocused();
    await dialog(page).locator('[data-asset-id="A-F3-L1"]').click();
    await share(page).click();
    await expect(dialog(page).getByLabel('当前视图链接')).toHaveValue(/asset=A-F3-L1/);
    if (unavailable === 'pending') await page.evaluate(() => (window as any).__taskFinish({ status: 'sent' }));
  });
}

test('阶段1：手机Escape先关返回或分享dialog，再关闭明确定位至overview', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page, '#v1/floor/A/3?time=600');
  await page.keyboard.press('/');
  await dialog(page).getByRole('searchbox').fill('A-F3-L1');
  await dialog(page).locator('[data-asset-id="A-F3-L1"]').click();
  const url = page.url();
  await returnSearch(page).click();
  await page.keyboard.press('Escape');
  await expect(dialog(page)).not.toBeVisible();
  // Preserve prepareWorkspace()'s existing narrow-screen restoration contract.
  await expect(page.getByRole('button', { name: '打开空间导航', exact: true })).toBeFocused();
  expect(page.url()).toBe(url);
  await share(page).click();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('button', { name: '打开空间导航', exact: true })).toBeFocused();
  expect(page.url()).toBe(url);
  await page.keyboard.press('Escape');
  await expect(page.locator('#detail')).toBeHidden();
  expect(await spatial(page)).toMatchObject({ mode: 'floor', buildingId: 'A', floorIdx: 2, selectedId: null });
  await expect(page).not.toHaveURL(/asset=/);
  await page.goBack();
  await expect(page.locator('#detail')).toContainText('A-F3-L1');
  await expect(returnSearch(page)).toHaveCount(0);
});

test('阶段1：详情分享复用clipboard降级，另一个临时context只恢复位置不带来源', async ({ page, browser }) => {
  await ready(page);
  await locateSearch(page);
  await page.locator('#btn-view-top').click();
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('Denied'); } } }));
  const before = await watchSpatialWrites(page);
  await share(page).click();
  await dialog(page).getByRole('button', { name: '复制当前视图链接', exact: true }).click();
  await expect(page.locator('#share-feedback')).toContainText('手动复制');
  const link = page.locator('#workspace-share-link');
  await expect(link).toBeFocused();
  expect(await link.evaluate(el => (el as HTMLInputElement).selectionEnd)).toBe((await link.inputValue()).length);
  const receiver = await browser.newContext();
  try {
    const received = await receiver.newPage();
    await freezeHmr(received);
    await received.goto(await link.inputValue());
    await received.waitForFunction(() => Boolean(window.__twin?.engine));
    expect(await spatial(received)).toMatchObject({ mode: 'floor', buildingId: 'A', floorIdx: 2, selectedId: 'A-F3-L1', view: 'top' });
    await expect(share(received)).toBeEnabled();
    await expect(returnSearch(received)).toHaveCount(0);
    expect(await received.locator('#workspace-dialog').count()).toBe(0); // still lazy
  } finally { await receiver.close(); }
  await expectNoSpatialWrites(page, before);
  await page.keyboard.press('Escape');
  await expect(share(page)).toBeFocused();
  await expect(returnSearch(page)).toBeVisible();
});

test('阶段1：事件排序变化后按稳定ID而非旧行号恢复焦点', async ({ page }) => {
  await ready(page);
  const id = await incident(page);
  await page.evaluate(() => {
    const store = window.__twin.store as any;
    for (let i = 2; i <= 5; i++) store.setState(`A-F3-L${i}`, { status: 'warning' });
  });
  await openEvents(page);
  const row = dialog(page).locator(`[data-event-id="${id}"]`);
  const beforeIndex = await row.evaluate(el => [...el.parentElement!.children].indexOf(el));
  await row.locator('[data-action="locate"]').click();
  await expect(returnEvents(page)).toBeVisible();
  await page.evaluate(() => (window.__twin.store as any).setState('A-F3-L1', { status: 'warning' }));
  await returnEvents(page).click();
  await expect(row.locator('[data-action="locate"]')).toBeFocused();
  expect(await row.evaluate(el => [...el.parentElement!.children].indexOf(el))).not.toBe(beforeIndex);
});

test('阶段1：详情独立导航委托读取最新回调，遥测不换按钮或重置阅读', async ({ page }) => {
  await page.route('**/__task-detail-fixture', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html lang="zh-CN"><head><link rel="stylesheet" href="/src/styles.css"></head><body><div id="fixture" style="height:520px;width:360px"></div></body></html>' }));
  await page.goto('/__task-detail-fixture');
  const result = await page.evaluate(async () => {
    const { renderDetail } = await import('/src/ui/detail.ts');
    const el = document.querySelector<HTMLElement>('#fixture')!;
    const info = { id: 'fixture', name: '测试灯具', type: 'light' as const, buildingId: 'A', buildingName: 'A座', floorIdx: 0,
      meta: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`档案${i}`, `值${i}`])) };
    const state = { status: 'offline' as const, on: true };
    const calls: string[] = [];
    const draw = (i: number) => renderDetail(el, info, state, [{ label: '关灯', run() { calls.push(`command:${i}`); } }], () => {}, '未连接', undefined, {
      returnLabel: '返回搜索结果', onReturn() { calls.push(`return:${i}`); }, onShare() { calls.push(`share:${i}`); }
    });
    draw(0);
    el.querySelector<HTMLDetailsElement>('details')!.open = true;
    const scroll = el.querySelector<HTMLElement>('.d-scroll')!;
    scroll.scrollTop = 88;
    const reading = scroll.scrollTop;
    const selectors = ['.d-scroll', '.d-meta-details', '.d-actions button', '.d-return', '.d-share'];
    const nodes = selectors.map(s => el.querySelector(s));
    const observer = new MutationObserver(() => {});
    observer.observe(el, { subtree: true, childList: true });
    for (let i = 1; i <= 5; i++) draw(i);
    const addedButtons = observer.takeRecords().flatMap(record => [...record.addedNodes]).filter(node => node instanceof Element && (node.matches('button') || node.querySelector('button'))).length;
    observer.disconnect();
    el.querySelector<HTMLButtonElement>('.d-return')!.click();
    el.querySelector<HTMLButtonElement>('.d-share')!.click();
    el.querySelector<HTMLButtonElement>('.d-actions button')!.click();
    return { calls, reading, after: scroll.scrollTop, open: el.querySelector<HTMLDetailsElement>('details')!.open,
      identity: selectors.every((s, i) => nodes[i] === el.querySelector(s)), addedButtons,
      deviceDisabled: el.querySelector<HTMLButtonElement>('.d-actions button')!.disabled,
      navEnabled: [...el.querySelectorAll<HTMLButtonElement>('.d-navigation button')].every(button => !button.disabled) };
  });
  expect(result).toMatchObject({ calls: ['return:5', 'share:5'], identity: true, addedButtons: 0, open: true, deviceDisabled: true, navEnabled: true });
  expect(result.reading).toBeGreaterThan(0);
  expect(result.after).toBe(result.reading);
});

for (const viewport of [{ width: 1440, height: 960 }, { width: 390, height: 844 }, { width: 820, height: 960 }, { width: 812, height: 375 }]) {
  for (const reducedMotion of ['reduce', 'no-preference'] as const) {
    test(`阶段1视觉 ${viewport.width}x${viewport.height} ${reducedMotion}`, async ({ page }, info) => {
      await page.setViewportSize(viewport);
      await page.emulateMedia({ reducedMotion });
      await ready(page);
      await incident(page);
      await page.evaluate(() => {
        const store = window.__twin.store as any;
        store.assets.get('A-F3-L1').meta = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`档案${i}`, `参数${i}`]));
      });
      await page.keyboard.press('/');
      await dialog(page).getByRole('searchbox').fill('A-F3-L1');
      await dialog(page).getByLabel('设备状态').selectOption('alarm');
      await dialog(page).locator('[data-asset-id="A-F3-L1"]').click();
      await expect(returnSearch(page)).toBeVisible();
      if (viewport.width <= 820) await page.locator('.d-summary-toggle').click();
      await page.locator('#detail .d-meta-summary').click();
      // Let finite entry motion finish naturally; do not disable the normal-motion path.
      await page.locator('#detail').evaluate(async el => {
        await Promise.all(el.getAnimations({ subtree: true }).filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {})));
      });
      const geometry = await page.locator('#detail').evaluate(el => {
        const panel = el.getBoundingClientRect();
        const scroll = el.querySelector<HTMLElement>('.d-scroll')!;
        return { readingHeight: scroll.clientHeight, overflow: document.documentElement.scrollWidth > innerWidth,
          buttons: [...el.querySelectorAll<HTMLElement>('.d-navigation button')].map(button => {
            const r = button.getBoundingClientRect();
            return { height: r.height, inside: r.left >= panel.left && r.right <= panel.right && r.top >= panel.top && r.bottom <= panel.bottom && r.bottom <= innerHeight };
          }) };
      });
      expect(geometry.readingHeight).toBeGreaterThan(24);
      expect(geometry.overflow).toBe(false);
      expect(geometry.buttons.every(button => button.inside && button.height >= 44)).toBe(true);
      await page.screenshot({ path: info.outputPath('detail-navigation.png') });
      await info.attach('detail-navigation', { path: info.outputPath('detail-navigation.png'), contentType: 'image/png' });
      await page.evaluate(() => (window.__twin.store as any).setState('A-F3-L1', { status: 'online' }));
      await returnSearch(page).click();
      await expect(dialog(page).getByRole('searchbox')).toBeFocused();
      await expect(page.locator('#workspace-return-feedback')).toBeVisible();
      await dialog(page).evaluate(async el => {
        await Promise.all(el.getAnimations({ subtree: true }).filter(a => a.effect?.getTiming().iterations !== Infinity).map(a => a.finished.catch(() => {})));
      });
      await page.screenshot({ path: info.outputPath('return-fallback.png') });
      await info.attach('return-fallback', { path: info.outputPath('return-fallback.png'), contentType: 'image/png' });
    });
  }
}
