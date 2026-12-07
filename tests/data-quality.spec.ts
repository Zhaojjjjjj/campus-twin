import { test, expect, type Page } from '@playwright/test';

async function ready(page: Page) {
  await page.clock.install({ time: 1700000000000 });
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__twin?.engine));
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
}

const openSearch = (page: Page) => page.getByRole('button', { name: '搜索设备', exact: true }).click();

async function loadPresenter(page: Page) {
  await page.route('**/__data-quality-fixture', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><html lang="zh-CN"><body>quality presenter fixture</body></html>'
  }));
  await page.goto('/__data-quality-fixture');
  return undefined;
}

test.beforeEach(async ({ page }) => {
  await page.route('**/@vite/client', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
});

test('共享presenter区分业务状态、TTL、来源异常和两种设备时间', async ({ page }) => {
  await loadPresenter(page);
  const { presented, deviceTime, receiveTime, stale, unsynced } = await page.evaluate(async () => {
    const { presentDataQuality } = await import('/src/ui/dataQuality.ts');
    const presented = presentDataQuality({
      state: { status: 'unknown' },
      freshness: { synced: true, stale: false },
      source: { kind: 'ws', status: 'degraded', error: '记录格式异常', lastReceivedAtMs: 1700000000000 }
    });
    const deviceTime = presentDataQuality({
      state: { status: 'warning', ts: 1700000000 },
      freshness: { synced: true, stale: false, receivedAtMs: 1700000000000 },
      source: { kind: 'ws', status: 'connected', lastReceivedAtMs: 1700000000000 }
    });
    const receiveTime = presentDataQuality({
      state: { status: 'online' },
      freshness: { synced: true, stale: false, receivedAtMs: 1700000001000 },
      source: { kind: 'ws', status: 'connected', lastReceivedAtMs: 1700000002000 }
    });
    const stale = presentDataQuality({
      state: { status: 'online' },
      freshness: { synced: true, stale: true, receivedAtMs: 1700000001000, staleAfterMs: 1000 },
      source: { kind: 'ws', status: 'connected' }
    });
    const unsynced = presentDataQuality({
      freshness: { synced: false, stale: false },
      source: { kind: 'ws', status: 'connected', lastReceivedAtMs: 1700000002000 }
    });
    return { presented, deviceTime, receiveTime, stale, unsynced };
  });
  expect(presented).toMatchObject({
    statusLabel: '待同步', syncLabel: '已同步', freshnessLabel: '未配置过期判断',
    sourceLabel: '来源异常', sourceError: '记录格式异常', timestamp: { kind: 'none' }
  });
  expect(await page.evaluate(async () => {
    const { presentStatus } = await import('/src/ui/dataQuality.ts');
    return [presentStatus('warning'), presentStatus('alarm'), presentStatus('unknown')];
  })).toEqual(['预警', '告警', '待同步']);
  expect(deviceTime).toMatchObject({
    statusLabel: '预警', timestamp: { kind: 'device', label: '设备时间', datetime: '2023-11-14T22:13:20.000Z' }
  });
  expect(receiveTime.timestamp).toMatchObject({
    kind: 'received', label: '接收时间', datetime: '2023-11-14T22:13:21.000Z'
  });
  expect(stale.freshnessLabel).toBe('数据已过期');
  expect(unsynced).toMatchObject({ statusLabel: '待同步', syncLabel: '尚未同步', timestamp: { kind: 'none' } });
  expect(presented.sourceLabel).not.toMatch(/离线|断开|中断/);
});

test('真实非法远端记录显示来源异常与错误上下文而不推断设备离线', async ({ page }) => {
  await page.route('**/src/config/campus.ts', async route => {
    const response = await route.fetch();
    const original = await response.text();
    const body = original.replace(/const DATA_SOURCE = [^;]+;/,
      `const DATA_SOURCE = ${JSON.stringify({ mode: 'rest', restUrl: 'https://twin.test', restPollMs: 3000 })};`);
    if (body === original) throw new Error('数据源测试配置未命中实际导出');
    await route.fulfill({ response, body });
  });
  await page.route('https://twin.test/snapshot', route => route.fulfill({
    headers: { 'access-control-allow-origin': '*' },
    json: { states: { 'A-F3-L1': { status: 'invalid' } } }
  }));
  await page.clock.install({ time: 1700000000000 });
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__twin?.engine));
  await expect.poll(() => page.evaluate(() => window.__twin.store.sourceHealth.status)).toBe('degraded');
  await expect(page.locator('#src-label')).toContainText('来源异常');
  await expect(page.locator('#src-label')).not.toContainText('连接中断');
  await expect(page.locator('#src-label').locator('..')).toHaveAttribute('title', /业务状态无效/);
  await page.evaluate(() => window.__twin.showAssetDetail('A-F3-L1'));
  await expect(page.locator('.d-health')).toContainText('来源异常');
  await expect(page.locator('.d-health')).toContainText('业务状态无效');
  await expect(page.locator('.d-health')).not.toContainText('连接已断开');
  await expect(page.locator('.d-status')).toHaveText('状态待同步');
  expect(await page.evaluate(() => window.__twin.store.getState('A-F3-L1') ?? null)).toBeNull();
});

test('搜索结果展示独立质量和可追溯设备时间', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => window.__twin.store.setState('A-F3-L1', { status: 'warning', ts: 1700000000 }));
  await openSearch(page);
  await page.locator('#asset-search').fill('A-F3-L1');

  const row = page.locator('.search-result[data-asset-id="A-F3-L1"]');
  await expect(row.locator('.workspace-quality')).toContainText('设备时间');
  await expect(row.locator('.workspace-quality time')).toHaveAttribute('datetime', '2023-11-14T22:13:20.000Z');
  await expect(row.locator('.workspace-status')).toHaveText('预警');
});

test('历史事件明确显示资产当前质量，无资产记录不虚构设备质量', async ({ page }) => {
  await ready(page);
  const ids = await page.evaluate(() => {
    const store = window.__twin.store as any;
    store.setState('A-F3-L1', { status: 'warning' });
    const incidentId = store.events.active.find((event: any) => event.assetId === 'A-F3-L1').id;
    store.setState('A-F3-L1', { status: 'online' });
    store.applyEvent({ kind: 'log', text: '无关联设备的测试记录' });
    return { incidentId, logId: store.events.history.find((event: any) => event.title === '无关联设备的测试记录')?.id };
  });
  await page.getByRole('button', { name: /^会话事件/ }).first().click();
  const dialog = page.locator('#workspace-dialog');
  await dialog.getByRole('button', { name: '全部事件', exact: true }).click();
  const incident = dialog.locator(`.session-event-row[data-event-id="${ids.incidentId}"]`);
  await expect(incident.locator('.workspace-status')).toHaveText('已恢复');
  await expect(incident.locator('.workspace-event-quality')).toContainText('设备当前数据：在线');
  await page.evaluate(() => {
    const store = window.__twin.store as any;
    let publishHealth!: (health: { kind: 'ws'; status: 'connected' | 'degraded'; error?: string }) => void;
    store.bindSource({ label: '历史事件质量测试源', kind: 'ws', health: { kind: 'ws', status: 'connected' },
      start() {}, stop() {}, command() {}, injectAlarm() {}, onEvent() {},
      onHealth(cb: typeof publishHealth) { publishHealth = cb; return () => {}; } });
    store.setState('A-F3-L1', { status: 'online' });
    store.setStaleAfter('A-F3-L1', 1000);
    (window as any).__eventQualityHealth = publishHealth;
  });
  await page.clock.runFor(1001);
  await expect(incident.locator('.workspace-event-quality')).toContainText('数据已过期');
  await page.evaluate(() => (window as any).__eventQualityHealth({ kind: 'ws', status: 'degraded', error: '记录校验失败' }));
  await expect(incident.locator('.workspace-event-quality')).toContainText('来源异常');
  await expect(incident.locator('.workspace-event-quality')).toContainText('记录校验失败');
  await expect(incident.locator('.workspace-status')).toHaveText('已恢复');
  const noAsset = dialog.locator(`.session-event-row[data-event-id="${ids.logId}"]`);
  await expect(noAsset).toBeVisible();
  await expect(noAsset.locator('.workspace-event-quality')).toBeHidden();
});

test('隐藏栏目忽略质量通知，打开时读取最新资产和健康数据', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => {
    const store = window.__twin.store as any;
    let publishHealth!: (health: { kind: 'ws'; status: 'connected' | 'degraded'; error?: string }) => void;
    store.bindSource({ label: '隐藏栏目测试源', kind: 'ws', health: { kind: 'ws', status: 'connected' },
      start() {}, stop() {}, command() {}, injectAlarm() {}, onEvent() {},
      onHealth(cb: typeof publishHealth) { publishHealth = cb; return () => {}; } });
    store.setState('A-F3-L1', { status: 'online' });
    (window as any).__hiddenHealth = publishHealth;
  });
  await openSearch(page);
  await page.locator('#asset-search').fill('A-F3-L1');
  const row = page.locator('.search-result[data-asset-id="A-F3-L1"]');
  await row.evaluate(node => { (window as any).__hiddenRow = node; });
  await page.locator('#workspace-tab-bookmarks').click();
  await page.evaluate(() => {
    const row = (window as any).__hiddenRow as HTMLElement;
    const records: MutationRecord[] = [];
    const observer = new MutationObserver(changes => records.push(...changes));
    observer.observe(row, { childList: true, characterData: true, subtree: true, attributes: true });
    (window as any).__hiddenObserver = observer;
    (window as any).__hiddenRecords = records;
    window.__twin.store.setStaleAfter('A-F3-L1', 1);
    (window as any).__hiddenHealth({ kind: 'ws', status: 'degraded', error: '数据格式异常' });
  });
  await page.clock.runFor(2);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  expect(await page.evaluate(() => (window as any).__hiddenRecords.length)).toBe(0);
  await page.locator('#workspace-tab-search').click();
  await expect(row.locator('.workspace-quality')).toContainText('数据已过期');
  await expect(row.locator('.workspace-quality')).toContainText('来源异常');
  expect(await row.evaluate(node => node === (window as any).__hiddenRow)).toBe(true);
});

test('关闭期间无质量DOM读取，重开获取最新值且销毁释放订阅', async ({ page }) => {
  await loadPresenter(page);
  await page.evaluate(async () => {
    const { createWorkspace } = await import('/src/ui/workspace.ts');
    const id = 'fixture-asset';
    const asset = { id, name: '测试照明', type: 'light', buildingId: 'A', buildingName: 'A座', floorIdx: 0, roomName: '测试间', meta: {} };
    const current = {
      state: { status: 'online', ts: 1700000000 } as any,
      freshness: { synced: true, stale: false, receivedAtMs: 1700000000000, staleAfterMs: 1000 } as any,
      health: { kind: 'ws', status: 'connected' } as any
    };
    const reads = { state: 0, freshness: 0, health: 0 };
    const subscriptions = { state: new Set<Function>(), freshness: new Set<Function>(), health: new Set<Function>(), bookmarks: new Set<Function>(), events: new Set<Function>() };
    const subscribe = (set: Set<Function>, callback: Function) => { set.add(callback); return () => set.delete(callback); };
    const root = document.createElement('div');
    document.body.append(root);
    const workspace = createWorkspace(root, {
      buildings: [{ id: 'A', name: 'A座', floors: 1 }], assets: new Map([[id, asset]]),
      getState() { reads.state++; return current.state; },
      getFreshness() { reads.freshness++; return current.freshness; },
      getHealth() { reads.health++; return current.health; },
      onState: (callback: Function) => subscribe(subscriptions.state, callback),
      onFreshness: (callback: Function) => subscribe(subscriptions.freshness, callback),
      onHealth: (callback: Function) => subscribe(subscriptions.health, callback),
      bookmarks: { mode: 'memory', items: [], onChange: (callback: Function) => subscribe(subscriptions.bookmarks, callback) },
      events: { active: [], history: [], onChange: (callback: Function) => subscribe(subscriptions.events, callback) },
      getView: () => ({}), locateAsset() {}, applyView() {}, beforeOpen() {}, onOriginChange() {}
    } as any);
    workspace.open('search');
    const row = root.querySelector<HTMLElement>('.search-result')!;
    const observer = new MutationObserver(records => { (window as any).__closedQualityMutations.push(...records); });
    (window as any).__closedQualityMutations = [];
    observer.observe(row.querySelector('.workspace-quality')!, { childList: true, characterData: true, attributes: true, subtree: true });
    reads.state = reads.freshness = reads.health = 0;
    (window as any).__qualityLifetime = {
      current, reads, subscriptions, workspace, row, observer,
      notify() {
        for (const callback of subscriptions.state) callback();
        for (const callback of subscriptions.freshness) callback(id, current.freshness);
        for (const callback of subscriptions.health) callback(current.health);
      },
      resetReads() { reads.state = reads.freshness = reads.health = 0; },
      open() { workspace.open('search'); },
      destroy() { workspace.destroy(); }
    };
  });
  await page.locator('#workspace-dialog .workspace-close').click();
  await page.evaluate(() => {
    const q = (window as any).__qualityLifetime;
    q.current.state = { status: 'warning' };
    q.current.freshness = { synced: true, stale: true, receivedAtMs: 1700000000000, staleAfterMs: 1000 };
    q.current.health = { kind: 'ws', status: 'degraded', error: '字段校验失败' };
    q.notify();
  });
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  expect(await page.evaluate(() => ({
    reads: (window as any).__qualityLifetime.reads,
    mutations: (window as any).__closedQualityMutations.length
  }))).toEqual({ reads: { state: 0, freshness: 0, health: 0 }, mutations: 0 });

  await page.evaluate(() => (window as any).__qualityLifetime.open());
  const row = page.locator('#workspace-dialog .search-result[data-asset-id="fixture-asset"]');
  await expect(row.locator('.workspace-status')).toHaveText('预警');
  await expect(row.locator('.workspace-quality')).toContainText('数据已过期');
  await expect(row.locator('.workspace-quality')).toContainText('来源异常');
  await expect(row.locator('.workspace-quality')).toContainText('字段校验失败');
  expect(await row.evaluate(node => node === (window as any).__qualityLifetime.row)).toBe(true);

  await page.evaluate(() => (window as any).__qualityLifetime.destroy());
  expect(await page.evaluate(() => {
    const q = (window as any).__qualityLifetime;
    return {
      subscriptions: Object.fromEntries(Object.entries(q.subscriptions).map(([key, set]: [string, any]) => [key, set.size])),
      dialogCount: document.querySelectorAll('#workspace-dialog').length
    };
  })).toEqual({ subscriptions: { state: 0, freshness: 0, health: 0, bookmarks: 0, events: 0 }, dialogCount: 0 });
});

test('质量行在桌面、平板、手机与短横屏保持可读', async ({ browser }, testInfo) => {
  for (const viewport of [
    { width: 1440, height: 960 }, { width: 820, height: 960 },
    { width: 390, height: 844 }, { width: 812, height: 375 }
  ]) {
    const context = await browser.newContext({ baseURL: 'http://127.0.0.1:5185', viewport, reducedMotion: 'reduce' });
    const page = await context.newPage();
    try {
      await page.route('**/@vite/client', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
      await ready(page);
      await page.evaluate(() => window.__twin.store.setState('A-F3-L19', { status: 'warning', ts: 1700000000 }));
      if (viewport.width <= 820) await page.getByRole('button', { name: '打开空间导航' }).click();
      await openSearch(page);
      await page.locator('#asset-search').fill('A-F3-L19');
      const row = page.locator('.search-result[data-asset-id="A-F3-L19"]');
      await expect(row.locator('.workspace-quality')).toContainText('设备时间');
      await expect(row).toBeVisible();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await page.screenshot({ path: testInfo.outputPath(`quality-${viewport.width}x${viewport.height}.png`) });
    } finally { await context.close(); }
  }
});

test('独立TTL和来源健康通知刷新可见搜索行且不产生状态事件', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => {
    const store = window.__twin.store as any;
    let publishHealth!: (health: { kind: 'ws'; status: 'connected' | 'degraded'; error?: string }) => void;
    store.bindSource({
      label: '阶段2测试源', kind: 'ws', health: { kind: 'ws', status: 'connected' },
      start() {}, stop() {}, command() {}, injectAlarm() {}, onEvent() {},
      onHealth(cb: typeof publishHealth) { publishHealth = cb; return () => {}; }
    });
    store.setState('A-F3-L1', { status: 'online' });
    let anyCount = 0;
    store.onAny(() => anyCount++);
    (window as any).__stage2Quality = {
      setTtl() { store.setStaleAfter('A-F3-L1', 1000); },
      publishHealth,
      anyCount() { return anyCount; }
    };
  });
  await openSearch(page);
  await page.locator('#asset-search').fill('A-F3-L1');
  const row = page.locator('.search-result[data-asset-id="A-F3-L1"]');
  await expect(row.locator('.workspace-quality')).toContainText('已同步');
  await page.evaluate(() => {
    const store = window.__twin.store as any;
    const calls = { state: [] as string[], freshness: [] as string[], health: 0 };
    const getState = store.getState.bind(store);
    const getFreshness = store.getFreshness.bind(store);
    const sourceHealthGetter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(store), 'sourceHealth')!.get!.bind(store);
    store.getState = (id: string) => { calls.state.push(id); return getState(id); };
    store.getFreshness = (id: string) => { calls.freshness.push(id); return getFreshness(id); };
    Object.defineProperty(store, 'sourceHealth', { configurable: true, get() { calls.health++; return sourceHealthGetter(); } });
    (window as any).__qualityReadCalls = calls;
  });
  await page.evaluate(() => {
    const row = document.querySelector<HTMLElement>('.search-result[data-asset-id="A-F3-L1"]')!;
    const input = document.querySelector<HTMLInputElement>('#asset-search')!;
    input.focus(); input.setSelectionRange(1, 1);
    (window as any).__stage2Row = row;
    const records: MutationRecord[] = [];
    const observer = new MutationObserver(changes => records.push(...changes));
    observer.observe(row.querySelector('.workspace-quality')!, { childList: true, characterData: true, subtree: true });
    (window as any).__stage2Observer = observer;
    (window as any).__stage2Records = records;
  });
  await page.evaluate(() => {
    const calls = (window as any).__qualityReadCalls;
    calls.state.length = 0; calls.freshness.length = 0; calls.health = 0;
    const publish = (window as any).__stage2Quality.publishHealth;
    publish({ kind: 'ws', status: 'degraded', error: '格式异常A' });
    publish({ kind: 'ws', status: 'connected' });
    publish({ kind: 'ws', status: 'degraded', error: '格式异常B' });
    (window as any).__stage2BeforeFrame = (window as any).__stage2Observer.takeRecords().length;
  });
  expect(await page.evaluate(() => (window as any).__stage2BeforeFrame)).toBe(0);
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve())));
  const healthReads = await page.evaluate(() => ({
    calls: (window as any).__qualityReadCalls,
    visible: [...document.querySelectorAll<HTMLElement>('.search-result')].map(row => row.dataset.assetId)
  }));
  expect(healthReads.calls.state).toEqual(healthReads.visible);
  expect(healthReads.calls.freshness).toEqual(healthReads.visible);
  expect(healthReads.calls.health).toBe(healthReads.visible.length);
  await expect(row.locator('.workspace-quality')).toContainText('来源异常');
  await expect(row.locator('.workspace-quality')).toContainText('格式异常B');
  expect(await page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('#asset-search')!;
    const row = document.querySelector<HTMLElement>('.search-result[data-asset-id="A-F3-L1"]')!;
    const records = (window as any).__stage2Records;
    return {
      sameRow: row === (window as any).__stage2Row,
      focus: document.activeElement === input,
      selection: [input.selectionStart, input.selectionEnd],
      qualityTargets: records.map((record: MutationRecord) => (record.target as Element).closest('.workspace-quality') !== null)
    };
  })).toMatchObject({ sameRow: true, focus: true, selection: [1, 1], qualityTargets: [true] });

  await page.evaluate(() => {
    const calls = (window as any).__qualityReadCalls;
    calls.state.length = 0; calls.freshness.length = 0; calls.health = 0;
    (window as any).__stage2Quality.setTtl();
    calls.state.length = 0; calls.freshness.length = 0; calls.health = 0;
  });
  await expect(row.locator('.workspace-quality')).toContainText('已配置过期判断');
  expect(await page.evaluate(() => (window as any).__qualityReadCalls)).toMatchObject({
    state: ['A-F3-L1'], freshness: ['A-F3-L1'], health: 1
  });
  await page.clock.runFor(1001);
  await expect(row.locator('.workspace-quality')).toContainText('数据已过期');
  await page.evaluate(() => (window as any).__stage2Quality.publishHealth({
    kind: 'ws', status: 'degraded', error: '记录格式异常'
  }));
  await expect(row.locator('.workspace-quality')).toContainText('来源异常');
  await expect(row.locator('.workspace-quality')).toContainText('记录格式异常');
  expect(await page.evaluate(() => (window as any).__stage2Quality.anyCount())).toBe(0);
});
