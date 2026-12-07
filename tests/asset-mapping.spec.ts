import { test, expect, type Page } from '@playwright/test';

async function fixture(page: Page) {
  await page.route('**/__asset-mapping-fixture', route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><html lang="zh-CN"><body>asset mapping fixture</body></html>'
  }));
  await page.goto('/__asset-mapping-fixture');
  await page.clock.install({ time: 1700000000000 });
  await page.clock.pauseAt(1700000000000);
  await page.evaluate(async () => {
    const transformed = await (await fetch('/src/data/remoteSource.ts')).text();
    const storeUrl = transformed.match(/from ["']([^"']*\/src\/data\/store\.ts[^"']*)["']/)?.[1] ?? '/src/data/store.ts';
    const { store } = await import(/* @vite-ignore */ storeUrl);
    const mapping = await import('/src/data/assetMapping.ts');
    const remote = await import('/src/data/remoteSource.ts');
    const sockets: any[] = [];
    class FakeSocket {
      static OPEN = 1;
      readyState = 0;
      onopen: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;
      sent: string[] = [];
      constructor(readonly url: string) { sockets.push(this); }
      send(text: string) {
        if (this.readyState !== 1) throw new Error('socket is not open');
        this.sent.push(text);
      }
      close() { this.readyState = 3; this.onclose?.(); }
      open() { this.readyState = 1; this.onopen?.(); }
      message(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }); }
    }
    window.WebSocket = FakeSocket as any;
    const register = (type: string, id = type) => {
      store.register({
        id,
        type: type as any,
        name: id,
        buildingId: 'A',
        buildingName: 'A座',
        floorIdx: 0,
        meta: type === 'elevator' ? { floors: 3, floorH: 3.8 } : {}
      });
      return id;
    };
    (window as any).__mapping = { store, ...mapping, ...remote, sockets, register };
  });
}

test.beforeEach(async ({ page }) => {
  await page.route('**/@vite/client', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
});

test('映射配置严格校验并拒绝canonical ID绕过', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const d = (window as any).__mapping;
    d.register('light', 'canonical-light');
    const valid = d.compileAssetMapping({
      entries: [{ externalId: 'vendor-light', assetId: 'canonical-light' }]
    }, d.store.assets);
    const bad = [
      { entries: [{ externalId: '', assetId: 'canonical-light' }] },
      { entries: [{ externalId: 'vendor-light', assetId: '' }] },
      { entries: [{ externalId: ' vendor-light', assetId: 'canonical-light' }] },
      { entries: [{ externalId: `vendor-${'x'.repeat(161)}`, assetId: 'canonical-light' }] },
      { entries: [{ externalId: `vendor-${String.fromCharCode(0)}light`, assetId: 'canonical-light' }] },
      { entries: [{ externalId: `vendor-${String.fromCharCode(0x85)}light`, assetId: 'canonical-light' }] },
      { entries: [{ externalId: 'vendor-light', assetId: 'missing' }] },
      { entries: [
        { externalId: 'vendor-light', assetId: 'canonical-light' },
        { externalId: 'vendor-light', assetId: 'canonical-light' }
      ] },
      { entries: [
        { externalId: 'vendor-a', assetId: 'canonical-light' },
        { externalId: 'vendor-b', assetId: 'canonical-light' }
      ] },
      { entries: [{ externalId: 'canonical-light', assetId: 'canonical-light' }] },
      { entries: [] },
      { entries: [{ externalId: 'vendor-light', assetId: 'canonical-light', extra: true }] },
      { entries: [{ externalId: 'vendor-light', assetId: 'canonical-light' }], extra: true },
      { entries: Array.from({ length: 20001 }, (_, i) => ({ externalId: `external-${i}`, assetId: 'canonical-light' })) },
      null, [], {}, { entries: null }, { entries: [null] },
      { entries: [{ externalId: 'vendor-light', assetId: 'canonical-light ' }] },
      { entries: [{ externalId: `vendor-${String.fromCharCode(127)}light`, assetId: 'canonical-light' }] }
    ].map(input => d.compileAssetMapping(input, d.store.assets));
    return {
      valid: valid.ok,
      mapped: valid.ok ? valid.value.resolve('vendor-light') : null,
      canonicalBypass: valid.ok ? valid.value.resolve('canonical-light') : null,
      bad: bad.map((item: any) => item.ok)
    };
  });
  expect(result).toEqual({
    valid: true,
    mapped: 'canonical-light',
    canonicalBypass: undefined,
    bad: [false, false, false, false, false, false, false, false, false, true, false, false, false, false, false, false, false, false, false, false, false]
  });
});

test('映射只读能力在自定义健康来源上阻止store写入', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(async () => {
    const d = (window as any).__mapping;
    d.register('light', 'canonical-light');
    let calls = 0;
    const health = { kind: 'unknown', status: 'connected' } as const;
    const source = {
      label: '只读自定义来源', kind: 'unknown', health,
      capabilities: { readOnly: true, reason: '映射只读' },
      start() {}, stop() {}, onEvent() { return () => {}; },
      onHealth(cb: (value: typeof health) => void) { cb(health); return () => {}; },
      command() { calls++; return { status: 'sent' }; },
      injectAlarm() { calls++; return { status: 'sent' }; }
    };
    d.store.bindSource(source);
    const command = await Promise.resolve(d.store.command({ type: 'light.toggle', id: 'canonical-light' }));
    const drill = await Promise.resolve(d.store.injectAlarm(true));
    let writableCalls = 0;
    const writableHealth = { kind: 'unknown', status: 'connected' } as const;
    const writableSource = {
      label: '普通来源', kind: 'unknown', health: writableHealth,
      capabilities: { readOnly: false },
      start() {}, stop() {}, onEvent() { return () => {}; },
      onHealth(cb: (value: typeof writableHealth) => void) { cb(writableHealth); return () => {}; },
      command() { writableCalls++; return { status: 'sent' as const }; },
      injectAlarm() { return { status: 'failed' as const }; }
    };
    d.store.bindSource(writableSource);
    const writableCommand = await Promise.resolve(d.store.command({ type: 'light.toggle', id: 'canonical-light' }));
    return { command, drill, calls, health: d.store.sourceHealth, writableCommand, writableCalls, capabilities: d.store.sourceCapabilities };
  });
  expect(result.command).toMatchObject({ status: 'failed', reason: '映射只读' });
  expect(result.drill).toMatchObject({ status: 'failed', reason: '映射只读' });
  expect(result.calls).toBe(0);
  expect(result.health.status).toBe('connected');
  expect(result.writableCommand).toEqual({ status: 'sent' });
  expect(result.writableCalls).toBe(1);
  expect(result.capabilities.readOnly).toBe(false);
});

test('WS映射在资产校验前归一化state和elevator，并隔离未命中记录', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const d = (window as any).__mapping;
    d.register('light', 'canonical-light');
    d.register('desk', 'canonical-desk');
    d.register('elevator', 'canonical-elevator');
    const compiled = d.compileAssetMapping({
      entries: [
        { externalId: 'vendor-light', assetId: 'canonical-light' },
        { externalId: 'vendor-desk', assetId: 'canonical-desk' },
        { externalId: 'vendor-elevator', assetId: 'canonical-elevator' }
      ]
    }, d.store.assets);
    if (!compiled.ok) throw new Error(compiled.reason);
    const source = new d.WsTwinSource('ws://fixture', { mapping: compiled.value });
    d.store.bindSource(source);
    source.start();
    d.sockets[0].open();
    d.sockets[0].message({ kind: 'state', id: 'canonical-light', state: { status: 'alarm' } });
    d.sockets[0].message({ kind: 'state', id: 'vendor-light', state: { status: 'online', open: true } });
    const rejectedState = d.store.getState('canonical-light') ?? null;
    const rejectedFreshness = d.store.getFreshness('canonical-light');
    d.sockets[0].message({ kind: 'state', id: 'vendor-light', state: { status: 'online', on: true, ts: 12 } });
    d.sockets[0].message({ kind: 'elevator', tel: {
      id: 'vendor-elevator', y: 0.3, floor: 1, targetFloor: 1, door: 0, loadPct: 0, status: 'idle'
    }});
    const acceptedElevator = d.store.elevatorTel.get('canonical-elevator');
    const acceptedElevatorFreshness = d.store.getFreshness('canonical-elevator');
    const acceptedSourceReceivedAt = source.health?.lastReceivedAtMs;
    const originalNow = Date.now;
    Date.now = () => (acceptedSourceReceivedAt ?? originalNow()) + 1000;
    d.sockets[0].message({ kind: 'elevator', tel: {
      id: 'vendor-elevator', y: 8, floor: 4, targetFloor: 4, door: 0, loadPct: 0, status: 'idle'
    }});
    Date.now = originalNow;
    d.sockets[0].message({ kind: 'state', id: 'canonical-light', state: { status: 'alarm' } });
    const result = {
      state: d.store.getState('canonical-light'),
      elevator: d.store.elevatorTel.get('canonical-elevator'),
      acceptedElevator,
      acceptedElevatorFreshness,
      rejectedElevatorFreshness: d.store.getFreshness('canonical-elevator'),
      sourceReceivedAtBeforeReject: acceptedSourceReceivedAt,
      sourceReceivedAtAfterReject: source.health?.lastReceivedAtMs,
      unknownState: d.store.getState('vendor-light') ?? null,
      rejectedState,
      rejectedFreshness,
      health: source.health,
      sent: d.sockets[0].sent
    };
    source.stop();
    return result;
  });
  expect(result.state).toEqual({ status: 'online', on: true, ts: 12 });
  expect(result.elevator).toMatchObject({ id: 'canonical-elevator', floor: 1 });
  expect(result.elevator).toEqual(result.acceptedElevator);
  expect(result.rejectedElevatorFreshness.receivedAtMs).toBe(result.acceptedElevatorFreshness.receivedAtMs);
  expect(result.sourceReceivedAtAfterReject).toBe(result.sourceReceivedAtBeforeReject);
  expect(result.unknownState).toBeNull();
  expect(result.rejectedState).toBeNull();
  expect(result.rejectedFreshness.synced).toBe(false);
  expect(result.health).toMatchObject({ status: 'degraded' });
  expect(result.sent).toEqual([]);
});

test('映射模式WS命令层硬拒绝且不写socket', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(async () => {
    const d = (window as any).__mapping;
    d.register('light', 'canonical-light');
    const compiled = d.compileAssetMapping({
      entries: [{ externalId: 'vendor-light', assetId: 'canonical-light' }]
    }, d.store.assets);
    if (!compiled.ok) throw new Error(compiled.reason);
    const source = new d.WsTwinSource('ws://fixture', { mapping: compiled.value });
    d.store.bindSource(source);
    source.start();
    d.sockets[0].open();
    const receipt = await Promise.resolve(source.command({ type: 'light.toggle', id: 'canonical-light' }));
    const drill = await Promise.resolve(source.injectAlarm(true));
    source.stop();
    return { receipt, drill, sent: d.sockets[0].sent, capabilities: source.capabilities };
  });
  expect(result.receipt).toMatchObject({ status: 'failed' });
  expect(result.receipt.reason).toContain('只读');
  expect(result.drill).toMatchObject({ status: 'failed' });
  expect(result.sent).toEqual([]);
  expect(result.capabilities).toMatchObject({ readOnly: true });
});

test('映射模式REST只读接入仍可读快照且不发POST', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const d = (window as any).__mapping;
    d.register('light', 'canonical-light');
    d.register('desk', 'canonical-desk');
    const compiled = d.compileAssetMapping({
      entries: [
        { externalId: 'vendor-light', assetId: 'canonical-light' },
        { externalId: 'vendor-desk', assetId: 'canonical-desk' }
      ]
    }, d.store.assets);
    if (!compiled.ok) throw new Error(compiled.reason);
    const requests: Array<{ url: string; method: string }> = [];
    window.fetch = (async (url: string, init: RequestInit = {}) => {
      requests.push({ url, method: init.method ?? 'GET' });
      return new Response(JSON.stringify({
        states: {
          'vendor-light': { status: 'online', on: true, ts: 9 },
          'vendor-desk': { status: 'online', on: true, ts: 10 }
        }
      }), { status: 200 });
    }) as any;
    const source = new d.RestTwinSource('/fixture', 3000, 1000, { mapping: compiled.value });
    d.store.bindSource(source);
    source.start();
    d.rest = source;
    d.requests = requests;
  });
  await expect.poll(() => page.evaluate(() => (window as any).__mapping.store.getState('canonical-light')?.status)).toBe('online');
  const result = await page.evaluate(async () => {
    const d = (window as any).__mapping;
    const receipt = await Promise.resolve(d.rest.command({ type: 'light.toggle', id: 'canonical-light' }));
    const storeReceipt = await Promise.resolve(d.store.command({ type: 'light.toggle', id: 'canonical-light' }));
    const state = d.store.getState('canonical-light');
    const rejectedState = d.store.getState('canonical-desk') ?? null;
    const rejectedFreshness = d.store.getFreshness('canonical-desk');
    const health = d.rest.health;
    d.rest.stop();
    return { receipt, storeReceipt, state, rejectedState, rejectedFreshness, health, requests: d.requests, capabilities: d.rest.capabilities };
  });
  expect(result.storeReceipt).toMatchObject({ status: 'failed' });
  expect(result.state).toEqual({ status: 'online', on: true, ts: 9 });
  expect(result.rejectedState).toBeNull();
  expect(result.rejectedFreshness.synced).toBe(false);
  expect(result.health.status).toBe('degraded');
  expect(result.receipt).toMatchObject({ status: 'failed' });
  expect(result.receipt.reason).toContain('只读');
  expect(result.requests.every((request: any) => request.method !== 'POST')).toBe(true);
  expect(result.capabilities).toMatchObject({ readOnly: true });
});

test('REST映射保留完整metrics字典替换语义', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const d = (window as any).__mapping;
    d.register('light', 'canonical-light');
    const compiled = d.compileAssetMapping({
      entries: [{ externalId: 'vendor-light', assetId: 'canonical-light' }]
    }, d.store.assets);
    if (!compiled.ok) throw new Error(compiled.reason);
    let polls = 0;
    window.fetch = (async () => {
      polls++;
      const metrics = polls === 1 ? { 温度: 22, 湿度: 45 } : { 温度: 23 };
      return new Response(JSON.stringify({ states: { 'vendor-light': { status: 'online', metrics } } }), { status: 200 });
    }) as any;
    const source = new d.RestTwinSource('/fixture', 3000, 1000, { mapping: compiled.value });
    d.store.bindSource(source);
    source.start();
    d.rest = source;
  });
  await expect.poll(() => page.evaluate(() => (window as any).__mapping.store.getState('canonical-light')?.metrics)).toEqual({ 温度: 22, 湿度: 45 });
  await page.clock.fastForward(3001);
  await expect.poll(() => page.evaluate(() => (window as any).__mapping.store.getState('canonical-light')?.metrics)).toEqual({ 温度: 23 });
  await page.evaluate(() => (window as any).__mapping.rest.stop());
});

test('无效映射 fail closed，不连接外部源也不回退模拟数据', async ({ page }) => {
  let snapshots = 0;
  await page.route('**/src/config/campus.ts', async route => {
    const response = await route.fetch();
    const original = await response.text();
    const body = original.replace(/const DATA_SOURCE = [^;]+;/,
      'const DATA_SOURCE = { mode: \'rest\', restUrl: \'https://twin.test\', assetMapping: { entries: [{ externalId: \'vendor-light\', assetId: \'not-registered\' }] } };');
    if (body === original) throw new Error('映射测试配置未命中实际导出');
    await route.fulfill({ response, body });
  });
  await page.route('https://twin.test/snapshot', route => {
    snapshots++;
    return route.fulfill({ json: { states: {} } });
  });
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__twin?.store));
  await expect.poll(() => page.evaluate(() => window.__twin.store.sourceHealth.status)).toBe('degraded');
  const source = await page.evaluate(() => ({
    label: window.__twin.store.sourceLabel,
    health: window.__twin.store.sourceHealth,
    state: window.__twin.store.getState('A-F3-L1') ?? null
  }));
  expect(source.label).toContain('配置错误');
  expect(source.health.error).toContain('资产映射配置错误');
  expect(source.state).toBeNull();
  expect(snapshots).toBe(0);
});

test('显式同名映射也必须只读，连接成功不代表有写能力', async ({ page }) => {
  await page.route('**/src/config/campus.ts', async route => {
    const response = await route.fetch();
    const original = await response.text();
    const body = original.replace(/const DATA_SOURCE = [^;]+;/,
      'const DATA_SOURCE = { mode: \'rest\', restUrl: \'https://twin.test\', assetMapping: { entries: [{ externalId: \'A-F3-L1\', assetId: \'A-F3-L1\' }] } };');
    if (body === original) throw new Error('映射测试配置未命中实际导出');
    await route.fulfill({ response, body });
  });
  await page.route('https://twin.test/snapshot', route => route.fulfill({
    headers: { 'access-control-allow-origin': '*' },
    json: { states: { 'A-F3-L1': { status: 'online', on: true } } }
  }));
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__twin?.store));
  await expect.poll(() => page.evaluate(() => window.__twin.store.getState('A-F3-L1')?.status)).toBe('online');
  await page.evaluate(() => window.__twin.showAssetDetail('A-F3-L1'));
  await expect(page.locator('.d-actions button')).toBeDisabled();
  await expect(page.locator('.d-action-note')).toContainText('只读');
});

test('映射只读模式在详情中显示原因并停用设备写操作', async ({ page }) => {
  await page.route('**/src/config/campus.ts', async route => {
    const response = await route.fetch();
    const original = await response.text();
    const body = original.replace(/const DATA_SOURCE = [^;]+;/,
      'const DATA_SOURCE = { mode: \'rest\', restUrl: \'https://twin.test\', assetMapping: { entries: [{ externalId: \'vendor-light\', assetId: \'A-F3-L1\' }] } };');
    if (body === original) throw new Error('映射测试配置未命中实际导出');
    await route.fulfill({ response, body });
  });
  await page.route('https://twin.test/snapshot', route => route.fulfill({
    headers: { 'access-control-allow-origin': '*' },
    json: { states: { 'vendor-light': { status: 'online', on: true, ts: 1700000000 } } }
  }));
  let writes = 0;
  await page.route('https://twin.test/command', route => {
    writes++;
    return route.fulfill({ status: 204 });
  });
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__twin?.store));
  await expect.poll(() => page.evaluate(() => window.__twin.store.getState('A-F3-L1')?.status)).toBe('online');
  await page.getByRole('button', { name: '搜索设备', exact: true }).click();
  const dialog = page.locator('#workspace-dialog');
  await dialog.getByRole('searchbox').fill('A-F3-L1');
  await dialog.locator('[data-asset-id="A-F3-L1"]').click();
  await expect(page.locator('.d-health')).toContainText('只读');
  await expect(page.locator('.d-action-note')).toContainText('只读');
  await expect(page.locator('.d-actions button')).toBeDisabled();
  await expect(page.locator('.d-return')).toBeEnabled();
  await expect(page.locator('.d-share')).toBeEnabled();
  await page.locator('.d-return').click();
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('searchbox')).toHaveValue('A-F3-L1');
  await expect(page.locator('.d-actions button')).toBeDisabled();
  expect(writes).toBe(0);
});
