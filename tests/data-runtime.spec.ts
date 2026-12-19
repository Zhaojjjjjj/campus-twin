import { test, expect, type Page } from '@playwright/test';

// Each test uses Playwright's isolated headless page, never the user's browser.
async function fixture(page: Page) {
  await page.route('**/__data-runtime-fixture', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><html lang="zh-CN"><body>data runtime fixture</body></html>'
  }));
  await page.goto('/__data-runtime-fixture');
  await page.clock.install({ time: 1700000000000 });
  await page.clock.pauseAt(1700000000000);
  await page.evaluate(async () => {
    // A shared Vite server may append an HMR timestamp to static dependencies. Import
    // the exact URL the real sources use, otherwise two store singletons are tested.
    const transformed = await (await fetch('/src/data/remoteSource.ts')).text();
    const storeUrl = transformed.match(/from ["']([^"']*\/src\/data\/store\.ts[^"']*)["']/)?.[1] ?? '/src/data/store.ts';
    const { store } = await import(/* @vite-ignore */ storeUrl);
    const remote = await import('/src/data/remoteSource.ts');
    const { MockTwinSource } = await import('/src/data/mockSource.ts');
    const sockets: any[] = [];
    class FakeSocket {
      static OPEN = 1;
      readyState = 0;
      onopen: (() => void) | null = null;
      onmessage: ((event: { data: string }) => void) | null = null;
      onclose: (() => void) | null = null;
      onerror: (() => void) | null = null;
      sent: string[] = [];
      closes = 0;
      constructor(readonly url: string) { sockets.push(this); }
      send(text: string) {
        if (this.readyState !== 1) throw new Error('socket is not open');
        this.sent.push(text);
      }
      close() { this.closes++; this.readyState = 3; this.onclose?.(); }
      open() { this.readyState = 1; this.onopen?.(); }
      message(value: unknown) { this.onmessage?.({ data: JSON.stringify(value) }); }
    }
    window.WebSocket = FakeSocket as any;
    const register = (type: string, id = type) => {
      store.register({ id, type: type as any, name: id, buildingId: 'A', buildingName: 'A座', floorIdx: 0, meta: type === 'elevator' ? { floors: 3, floorH: 3.8 } : {} });
      return id;
    };
    (window as any).__data = { store, ...remote, MockTwinSource, sockets, register };
  });
}

test('注册不假在线，首个部分补丁保持unknown，设备时间不被接收时间覆盖', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const { store, register } = (window as any).__data;
    register('light');
    const initial = { state: store.getState('light') ?? null, freshness: store.getFreshness?.('light') ?? null };
    store.setState('light', { on: false });
    const partial = { ...store.getState('light') };
    store.setState('light', { status: 'online', ts: 1234 });
    store.setState('light', { on: true });
    return { initial, partial, state: store.getState('light'), freshness: store.getFreshness?.('light') ?? null };
  });
  expect(result.initial).toEqual({ state: null, freshness: { synced: false, stale: false } });
  expect(result.partial).toEqual({ status: 'unknown', on: false });
  expect(result.state).toEqual({ status: 'online', on: true, ts: 1234 });
  expect(result.freshness).toEqual({ synced: true, stale: false, receivedAtMs: 1700000000000, sourceTsSec: 1234 });
});

test('新鲜度只在显式TTL下过期，并独立通知而不伪造遥测', async ({ page }) => {
  await fixture(page);
  const configured = await page.evaluate(() => {
    const { store, register } = (window as any).__data;
    register('light'); register('door');
    let stateNotifications = 0;
    const freshness: any[] = [];
    store.onAny(() => stateNotifications++);
    store.setState('light', { status: 'online', ts: 100 });
    store.setState('door', { status: 'online' });
    store.onFreshness?.((id: string, meta: unknown) => freshness.push({ id, meta }));
    store.setStaleAfter?.('light', 1000);
    (window as any).__data.read = () => ({ stateNotifications, freshness, light: store.getFreshness?.('light'), door: store.getFreshness?.('door'), state: store.getState('light') });
    return typeof store.setStaleAfter;
  });
  expect(configured).toBe('function');
  await page.clock.runFor(1001);
  const result = await page.evaluate(() => (window as any).__data.read());
  expect(result.light).toEqual({ synced: true, stale: true, receivedAtMs: 1700000000000, sourceTsSec: 100, staleAfterMs: 1000 });
  expect(result.door.stale).toBe(false);
  expect(result.state).toEqual({ status: 'online', ts: 100 });
  expect(result.stateNotifications).toBe(2);
  expect(result.freshness.at(-1)).toEqual({ id: 'light', meta: result.light });
});

test('store隔离非法值、未注册ID、设备类型与电梯越界，诊断聚合有界', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const { store, register } = (window as any).__data;
    register('light'); register('door'); register('elevator');
    const diagnostics: string[] = [];
    store.onLog((text: string) => diagnostics.push(text));
    store.applyEvent({ kind: 'state', id: 'light', state: { status: 'online', on: true, ts: 42 } });
    const invalid = [
      { kind: 'state', id: 'missing', state: { status: 'alarm' } },
      { kind: 'state', id: 'light', state: { on: 'yes' } },
      { kind: 'state', id: 'light', state: { metrics: { 温度: Infinity } } },
      { kind: 'state', id: 'light', state: { ts: -1 } },
      { kind: 'state', id: 'light', state: { open: true } },
      { kind: 'state', id: 'door', state: { occupied: true } },
      { kind: 'elevator', tel: { id: 'light', y: 0.3, floor: 1, targetFloor: 1, door: 0, loadPct: 0, status: 'idle' } },
      { kind: 'elevator', tel: { id: 'elevator', y: 0.3, floor: 4, targetFloor: 1, door: 0, loadPct: 0, status: 'idle' } },
      { kind: 'elevator', tel: { id: 'elevator', y: 900, floor: 1, targetFloor: 1, door: 0, loadPct: 0, status: 'idle' } },
      { kind: 'alarm', on: 'false' },
      { kind: 'log', text: 'unsafe'.repeat(10000) }, null
    ];
    for (let i = 0; i < 100; i++) for (const input of invalid) { try { store.applyEvent(input); } catch { diagnostics.push('threw'); } }
    return { light: store.getState('light'), ghost: store.getState('missing') ?? null, door: store.getState('door') ?? null, elevators: store.elevatorTel.size, alarm: store.alarmActive, diagnostics };
  });
  expect(result.light).toEqual({ status: 'online', on: true, ts: 42 });
  expect(result.ghost).toBeNull();
  expect(result.door).toBeNull();
  expect(result.elevators).toBe(0);
  expect(result.alarm).toBe(false);
  expect(result.diagnostics.length).toBeGreaterThan(0);
  expect(result.diagnostics.length).toBeLessThanOrEqual(12);
  expect(result.diagnostics.every((text: string) => text.length <= 240 && text !== 'threw' && !text.includes('unsafe'))).toBe(true);
});

test('换源忽略旧回调并退订，健康与业务状态分离且兼容void假源', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const { store, register } = (window as any).__data;
    register('light');
    let oldEvent: any, oldHealth: any, eventReleases = 0, healthReleases = 0;
    const make = (label: string) => ({ label, start() {}, stop() {}, command() {}, injectAlarm() {}, onEvent() {} });
    store.bindSource({ ...make('old'), kind: 'ws', health: { kind: 'ws', status: 'connected' }, onEvent(cb: any) { oldEvent = cb; return () => eventReleases++; }, onHealth(cb: any) { oldHealth = cb; return () => healthReleases++; } });
    oldEvent({ kind: 'state', id: 'light', state: { status: 'online' } });
    const healthNotifications: any[] = [];
    const unsubscribe = store.onHealth?.((health: unknown) => healthNotifications.push(health));
    store.bindSource(make('legacy'));
    oldEvent({ kind: 'state', id: 'light', state: { status: 'alarm' } });
    oldHealth?.({ kind: 'ws', status: 'degraded', error: 'late' });
    unsubscribe?.();
    store.bindSource({ ...make('new'), kind: 'rest', health: { kind: 'rest', status: 'stopped' } });
    return { state: store.getState('light'), health: store.sourceHealth ?? null, healthNotifications, eventReleases, healthReleases };
  });
  expect(result.state).toBeUndefined();
  expect(result.health).toEqual({ kind: 'rest', status: 'stopped' });
  expect(result.healthNotifications).toEqual([{ kind: 'unknown', status: 'idle' }]);
  expect(result.eventReleases).toBe(1);
  expect(result.healthReleases).toBe(1);
});

test('命令校验ID与资产类型，透传同步/Promise/void结果且不改写设备状态', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(async () => {
    const { store, register } = (window as any).__data;
    register('light'); register('elevator');
    const calls: any[] = [];
    const receipt = { status: 'sent' };
    const promise = Promise.resolve({ status: 'http-ok' });
    let answer: any = receipt;
    store.bindSource({ label: 'fake', start() {}, stop() {}, onEvent() {}, command(c: unknown) { calls.push(c); return answer; }, injectAlarm() { return answer; } });
    const sync = store.command({ type: 'light.toggle', id: 'light' });
    answer = promise;
    const asyncReturn = store.command({ type: 'light.toggle', id: 'light' });
    const asyncValue = await asyncReturn;
    answer = undefined;
    const legacy = store.command({ type: 'light.toggle', id: 'light' });
    const invalid = [
      { type: 'light.toggle', id: 'missing' }, { type: 'door.toggle', id: 'light' },
      { type: 'elevator.call', id: 'elevator', floor: 4 }, { type: 'elevator.call', id: 'elevator', floor: NaN },
      { type: 'alarm.drill', on: 'false' }, { type: 'unknown', id: 'light' }
    ].map(command => store.command(command));
    return { syncIdentity: sync === receipt, asyncPromise: asyncReturn instanceof Promise, asyncValue, legacy: legacy ?? null, invalid, calls, state: store.getState('light') ?? null };
  });
  expect(result.syncIdentity).toBe(true);
  expect(result.asyncPromise).toBe(true);
  expect(result.asyncValue).toEqual({ status: 'http-ok' });
  expect(result.legacy).toBeNull();
  expect(result.calls).toHaveLength(3);
  expect(result.invalid.every((receipt: any) => receipt?.status === 'failed' && receipt.reason.length <= 240)).toBe(true);
  expect(result.state).toBeNull();
});

test('WS双启动只建一连接，连接前与停止后返回失败，OPEN才返回sent且禁远端演练', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const { store, register, WsTwinSource, sockets } = (window as any).__data;
    register('light');
    const source = new WsTwinSource('ws://fixture');
    store.bindSource(source);
    source.start(); source.start();
    let before: any;
    try { before = source.command({ type: 'light.toggle', id: 'light' }); } catch { before = 'threw'; }
    sockets[0].open();
    const sent = source.command({ type: 'light.toggle', id: 'light' });
    const drill = source.injectAlarm(true);
    const directDrill = source.command({ type: 'alarm.drill', on: true });
    const health = store.sourceHealth ?? null;
    source.stop(); source.stop();
    let stopped: any;
    try { stopped = source.command({ type: 'light.toggle', id: 'light' }); } catch { stopped = 'threw'; }
    return { sockets: sockets.length, before: before ?? null, sent: sent ?? null, drill: drill ?? null, directDrill: directDrill ?? null, health, stopped: stopped ?? null, wire: sockets[0].sent, closes: sockets[0].closes };
  });
  expect(result.sockets).toBe(1);
  expect(result.before).toMatchObject({ status: 'failed' });
  expect(result.sent).toEqual({ status: 'sent' });
  expect(result.drill).toMatchObject({ status: 'failed' });
  expect(result.directDrill).toMatchObject({ status: 'failed' });
  expect(result.health).toEqual({ kind: 'ws', status: 'connected' });
  expect(result.stopped).toMatchObject({ status: 'failed' });
  expect(result.wire).toEqual([JSON.stringify({ type: 'light.toggle', id: 'light' })]);
  expect(result.closes).toBe(1);
});

test('WS停止取消重连，旧连接迟到消息/关闭/打开不写库或替换新健康', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const { store, register, WsTwinSource, sockets } = (window as any).__data;
    register('light');
    const source = new WsTwinSource('ws://fixture');
    store.bindSource(source); source.start(); sockets[0].open();
    sockets[0].message({ kind: 'state', id: 'light', state: { status: 'online', on: true } });
    const late = { message: sockets[0].onmessage, close: sockets[0].onclose, open: sockets[0].onopen };
    sockets[0].close();
    source.stop(); source.start();
    sockets.at(-1).open();
    late.message?.({ data: JSON.stringify({ kind: 'state', id: 'light', state: { status: 'alarm' } }) });
    late.close?.(); late.open?.();
    (window as any).__data.source = source;
  });
  await page.clock.runFor(10000);
  const resumed = await page.evaluate(() => {
    const { source, sockets, store } = (window as any).__data;
    const result = { sockets: sockets.length, state: store.getState('light'), health: store.sourceHealth ?? null };
    source.stop(); return result;
  });
  expect(resumed.sockets).toBe(2);
  expect(resumed.state).toEqual({ status: 'online', on: true });
  expect(resumed.health).toMatchObject({ kind: 'ws', status: 'connected' });
  await page.clock.runFor(10000);
  expect(await page.evaluate(() => (window as any).__data.sockets.length)).toBe(2);
});

test('WS仅接受旧协议有效报文，非法JSON/枚举/指标/电梯范围不污染健康接收时间', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const { store, register, WsTwinSource, sockets } = (window as any).__data;
    register('light'); register('elevator');
    const source = new WsTwinSource('ws://fixture');
    store.bindSource(source); source.start(); sockets[0].open();
    const diagnostics: string[] = [];
    store.onLog((text: string) => diagnostics.push(text));
    sockets[0].message({ kind: 'state', id: 'light', state: { status: 'online', on: false, ts: 10, metrics: { 电量: 12, 单位: 'kWh' } } });
    const accepted = { ...store.getState('light') };
    for (let i = 0; i < 100; i++) {
      sockets[0].onmessage({ data: 'not JSON ' + 'x'.repeat(10000) });
      sockets[0].message({ kind: 'state', id: 'light', state: { status: 'unknown' } });
      sockets[0].message({ kind: 'state', id: 'light', state: { metrics: { value: { nested: true } } } });
      sockets[0].message({ kind: 'elevator', tel: { id: 'elevator', y: 0.3, floor: 1, targetFloor: 1, door: 1.1, loadPct: 101, status: 'idle' } });
    }
    const health = store.sourceHealth ?? null;
    source.stop();
    return { accepted, state: store.getState('light'), elevatorCount: store.elevatorTel.size, health, diagnostics };
  });
  expect(result.state).toEqual(result.accepted);
  expect(result.elevatorCount).toBe(0);
  expect(result.health).toMatchObject({ kind: 'ws', status: 'degraded', lastReceivedAtMs: 1700000000000 });
  expect(result.diagnostics.length).toBeLessThanOrEqual(12);
  expect(result.diagnostics.every((text: string) => text.length <= 240 && !text.includes('xxxxx'))).toBe(true);
});

test('REST慢响应不重叠，下一轮在响应后延迟，缺项不等于离线', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const data = (window as any).__data;
    const { store, register, RestTwinSource } = data;
    register('light'); register('door');
    store.setState('door', { status: 'online', open: true });
    const pending: any[] = [];
    window.fetch = ((_url: string, init: any) => new Promise(resolve => pending.push({ resolve, signal: init?.signal }))) as any;
    const source = new RestTwinSource('/fixture', 1000, 20000);
    store.bindSource(source); source.start(); source.start();
    Object.assign(data, { source, pending });
  });
  await page.clock.runFor(5000);
  expect(await page.evaluate(() => (window as any).__data.pending.length)).toBe(1);
  await page.evaluate(async () => {
    (window as any).__data.pending[0].resolve(new Response(JSON.stringify({ states: { light: { on: false, ts: 123 } } }), { status: 200 }));
    await new Promise<void>(resolve => queueMicrotask(resolve));
  });
  await expect.poll(() => page.evaluate(() => (window as any).__data.store.getState('light')?.on)).toBe(false);
  await page.clock.runFor(999);
  expect(await page.evaluate(() => (window as any).__data.pending.length)).toBe(1);
  await page.clock.runFor(1);
  expect(await page.evaluate(() => (window as any).__data.pending.length)).toBe(2);
  const result = await page.evaluate(() => {
    const { store, source } = (window as any).__data;
    const result = { light: store.getState('light'), door: store.getState('door'), health: store.sourceHealth ?? null };
    source.stop(); return result;
  });
  expect(result.light).toEqual({ status: 'unknown', on: false, ts: 123 });
  expect(result.door).toEqual({ status: 'online', open: true });
  expect(result.health).toMatchObject({ kind: 'rest', status: 'connected', lastReceivedAtMs: 1700000005000 });
});

test('REST拒绝HTTP错误和畸形快照，停止中止请求且旧代次迟到响应隔离', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const data = (window as any).__data;
    const { store, register, RestTwinSource } = data;
    register('light');
    const pending: any[] = [];
    window.fetch = ((_url: string, init: any) => new Promise(resolve => pending.push({ resolve, signal: init?.signal }))) as any;
    const source = new RestTwinSource('/fixture', 1000, 10000);
    store.bindSource(source); source.start(); Object.assign(data, { pending, source });
    pending[0].resolve(new Response(JSON.stringify({ states: { light: { status: 'alarm' } } }), { status: 503 }));
  });
  await expect.poll(() => page.evaluate(() => (window as any).__data.store.sourceHealth?.status)).toBe('degraded');
  await page.clock.runFor(1000);
  await page.evaluate(() => (window as any).__data.pending[1].resolve(new Response(JSON.stringify({ states: [] }), { status: 200 })));
  await page.clock.runFor(1000);
  const result = await page.evaluate(async () => {
    const { source, pending, store } = (window as any).__data;
    source.stop(); source.start();
    const oldSignal = pending[2].signal?.aborted ?? false;
    pending[2].resolve(new Response(JSON.stringify({ states: { light: { status: 'alarm' } } }), { status: 200 }));
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    const result = { oldSignal, state: store.getState('light') ?? null, health: store.sourceHealth ?? null, requests: pending.length };
    source.stop(); return result;
  });
  expect(result.oldSignal).toBe(true);
  expect(result.state).toBeNull();
  expect(result.health).toMatchObject({ kind: 'rest', status: 'connecting' });
  expect(result.requests).toBe(4);
  await page.clock.runFor(10000);
  expect(await page.evaluate(() => (window as any).__data.pending.length)).toBe(4);
});

test('REST命令返回HTTP证据/失败，超时和停止均结算为结果未确认且不重试toggle', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const data = (window as any).__data;
    const { store, register, RestTwinSource } = data;
    register('light');
    const pending: any[] = [];
    window.fetch = ((url: string, init: any) => new Promise(resolve => pending.push({ url, init, resolve }))) as any;
    const source = new RestTwinSource('/fixture', 30000, 1000);
    store.bindSource(source); source.start();
    const results: any[] = [];
    const issue = () => Promise.resolve(store.command({ type: 'light.toggle', id: 'light' })).then(receipt => results.push(receipt ?? null));
    issue(); Object.assign(data, { source, pending, results, issue });
  });
  await page.evaluate(() => (window as any).__data.pending[1].resolve(new Response('', { status: 202 })));
  await expect.poll(() => page.evaluate(() => (window as any).__data.results)).toEqual([{ status: 'http-ok' }]);
  await page.evaluate(() => { const d = (window as any).__data; d.issue(); d.pending[2].resolve(new Response('', { status: 500 })); });
  await expect.poll(() => page.evaluate(() => (window as any).__data.results.at(-1)?.status)).toBe('failed');
  await page.evaluate(() => { (window as any).__data.issue(); });
  await page.clock.runFor(1001);
  await expect.poll(() => page.evaluate(() => (window as any).__data.results.length)).toBe(3);
  await page.evaluate(() => { const d = (window as any).__data; d.issue(); d.source.stop(); });
  await expect.poll(() => page.evaluate(() => (window as any).__data.results.length)).toBe(4);
  const result = await page.evaluate(async () => {
    const d = (window as any).__data;
    const stopped = await d.source.command({ type: 'light.toggle', id: 'light' });
    const drill = await d.source.injectAlarm(true);
    const directDrill = await d.source.command({ type: 'alarm.drill', on: true });
    for (const request of d.pending) request.resolve(new Response('', { status: 200 }));
    await Promise.resolve();
    return { results: d.results, stopped, drill, directDrill, commands: d.pending.filter((p: any) => p.init?.method === 'POST').length, aborted: d.pending[3].init.signal.aborted, state: d.store.getState('light') ?? null };
  });
  expect(result.results[0]).toEqual({ status: 'http-ok' });
  expect(result.results.slice(1).every((r: any) => r.status === 'failed' && typeof r.reason === 'string')).toBe(true);
  expect(result.results[2].reason).toContain('未确认');
  expect(result.results[3].reason).toContain('未确认');
  expect(result.stopped.status).toBe('failed');
  expect(result.drill.status).toBe('failed');
  expect(result.directDrill.status).toBe('failed');
  expect(result.commands).toBe(4);
  expect(result.aborted).toBe(true);
  expect(result.state).toBeNull();
});

test('REST快照超时后可续轮，停止后无迟到写入或额外轮询', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const d = (window as any).__data;
    d.register('light');
    const pending: any[] = [];
    window.fetch = ((_url: string, init: any) => new Promise(resolve => pending.push({ resolve, init }))) as any;
    const source = new d.RestTwinSource('/fixture', 1000, 1000);
    d.store.bindSource(source); source.start(); Object.assign(d, { pending, source });
  });
  await page.clock.runFor(1001);
  expect(await page.evaluate(() => (window as any).__data.store.sourceHealth?.status ?? null)).toBe('degraded');
  await page.clock.runFor(1000);
  const result = await page.evaluate(async () => {
    const d = (window as any).__data;
    const count = d.pending.length;
    d.source.stop();
    for (const pending of d.pending) pending.resolve(new Response(JSON.stringify({ states: { light: { status: 'alarm' } } }), { status: 200 }));
    await Promise.resolve(); await Promise.resolve();
    return { count, aborted: d.pending.every((p: any) => p.init.signal.aborted), state: d.store.getState('light') ?? null, health: d.store.sourceHealth };
  });
  expect(result.count).toBe(2);
  expect(result.aborted).toBe(true);
  expect(result.state).toBeNull();
  expect(result.health.status).toBe('stopped');
  await page.clock.runFor(10000);
  expect(await page.evaluate(() => (window as any).__data.pending.length)).toBe(2);
});

test('mock显式初始化所有类型，双启动不叠加且停止恢复保留交互与模拟时间', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const d = (window as any).__data;
    const types = ['desk', 'light', 'fireExtinguisher', 'smokeDetector', 'hydrant', 'alarmPoint', 'exitSign', 'door', 'elevator', 'cctv', 'sensor'];
    types.forEach(type => d.register(type));
    const source = new d.MockTwinSource();
    d.store.bindSource(source);
    let writes = 0;
    d.store.onAny(() => writes++);
    source.start();
    const firstWrites = writes;
    const states = types.map(id => d.store.getState(id)?.status ?? null);
    source.start();
    const secondWrites = writes;
    const command = d.store.command({ type: 'light.toggle', id: 'light' });
    source.stop(); source.stop(); source.start();
    const resumed = d.store.getState('light');
    const health = d.store.sourceHealth ?? null;
    source.stop();
    return { states, firstWrites, secondWrites, command: command ?? null, resumed, health, freshness: d.store.getFreshness?.('cctv') ?? null };
  });
  expect(result.states).toEqual(Array(11).fill('online'));
  expect(result.secondWrites).toBe(result.firstWrites);
  expect(result.command).toEqual({ status: 'simulated' });
  expect(result.resumed).toMatchObject({ status: 'online', on: false, ts: 1700000000 });
  expect(result.health).toMatchObject({ kind: 'mock', status: 'connected' });
  expect(result.freshness).toMatchObject({ synced: true, stale: false });
});

test('mock停止清理自检超时，不在停止时写入，恢复后结束过期自检且重复自检不早复位', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const d = (window as any).__data;
    d.register('smokeDetector');
    const source = new d.MockTwinSource();
    d.store.bindSource(source); source.start();
    d.store.command({ type: 'smoke.test', id: 'smokeDetector' });
    source.stop(); d.source = source;
  });
  await page.clock.runFor(6000);
  expect(await page.evaluate(() => (window as any).__data.store.getState('smokeDetector').status)).toBe('alarm');
  await page.evaluate(() => (window as any).__data.source.start());
  expect(await page.evaluate(() => (window as any).__data.store.getState('smokeDetector').status)).toBe('online');
  await page.evaluate(() => (window as any).__data.store.command({ type: 'smoke.test', id: 'smokeDetector' }));
  await page.clock.runFor(3000);
  await page.evaluate(() => (window as any).__data.store.command({ type: 'smoke.test', id: 'smokeDetector' }));
  await page.clock.runFor(2001);
  expect(await page.evaluate(() => (window as any).__data.store.getState('smokeDetector').status)).toBe('alarm');
  await page.clock.runFor(3000);
  expect(await page.evaluate(() => (window as any).__data.store.getState('smokeDetector').status)).toBe('online');
  await page.evaluate(() => (window as any).__data.source.stop());
});

test('mock演练停止后续接并按原截止时间结束，远端告警与本地演练不相互误清', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const d = (window as any).__data;
    d.register('exitSign'); d.register('alarmPoint');
    const source = new d.MockTwinSource();
    d.store.bindSource(source); source.start();
    d.receipt = d.store.injectAlarm(true); source.stop(); d.source = source;
  });
  await page.clock.runFor(16000);
  const result = await page.evaluate(() => {
    const d = (window as any).__data;
    const paused = d.store.alarmActive;
    d.source.start();
    const resumed = { alarm: d.store.alarmActive, status: d.store.getState('exitSign').status };
    d.store.applyEvent({ kind: 'alarm', on: true });
    d.store.injectAlarm(false);
    const sourceAlarmPreserved = d.store.alarmActive;
    d.source.stop();
    return { paused, resumed, receipt: d.receipt ?? null, sourceAlarmPreserved };
  });
  expect(result.paused).toBe(true);
  expect(result.resumed).toEqual({ alarm: false, status: 'online' });
  expect(result.receipt).toEqual({ status: 'simulated' });
  expect(result.sourceAlarmPreserved).toBe(true);
});

test('REST接收回调停止源后不被同轮connected覆盖，也不调度下一轮', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(async () => {
    const d = (window as any).__data;
    d.register('light');
    let requests = 0;
    window.fetch = (async () => { requests++; return new Response(JSON.stringify({ states: { light: { status: 'online' } } }), { status: 200 }); }) as any;
    const source = new d.RestTwinSource('/fixture', 1000);
    d.store.bindSource(source);
    d.store.onAny(() => source.stop());
    source.start();
    await Promise.resolve(); await Promise.resolve(); await Promise.resolve(); await Promise.resolve();
    d.source = source;
    d.requests = () => requests;
    return true;
  });
  expect(result).toBe(true);
  await expect.poll(() => page.evaluate(() => (window as any).__data.store.getState('light')?.status)).toBe('online');
  expect(await page.evaluate(() => (window as any).__data.store.sourceHealth.status)).toBe('stopped');
  await page.clock.runFor(5000);
  expect(await page.evaluate(() => (window as any).__data.requests())).toBe(1);
});

test('mock初始化回调停止源后不再写其他资产或伪报connected', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const d = (window as any).__data;
    d.register('light'); d.register('door');
    const source = new d.MockTwinSource();
    d.store.bindSource(source);
    let writes = 0;
    const release = d.store.onAny(() => { writes++; source.stop(); });
    source.start();
    const stopped = { writes, health: d.store.sourceHealth, door: d.store.getState('door') ?? null };
    release();
    source.start();
    const resumed = d.store.getState('door')?.status ?? null;
    source.stop();
    return { stopped, resumed };
  });
  expect(result.stopped).toEqual({ writes: 1, health: { kind: 'mock', status: 'stopped' }, door: null });
  expect(result.resumed).toBe('online');
});

test('WS关闭异常保留本地stopped并提供有界上下文诊断，不泄露原始异常', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const d = (window as any).__data;
    const source = new d.WsTwinSource('ws://fixture');
    d.store.bindSource(source);
    const diagnostics: string[] = [];
    d.store.onLog((text: string) => diagnostics.push(text));
    source.start(); d.sockets[0].open();
    d.sockets[0].close = () => { throw new Error('secret-address-and-payload'.repeat(1000)); };
    source.stop();
    return { health: d.store.sourceHealth, diagnostics };
  });
  expect(result.health.status).toBe('stopped');
  expect(result.diagnostics).toHaveLength(1);
  expect(result.diagnostics[0]).toContain('关闭');
  expect(result.diagnostics[0].length).toBeLessThanOrEqual(240);
  expect(result.diagnostics[0]).not.toContain('secret');
});

test('store资产退订幂等，旧退订不能删除重新建立的订阅', async ({ page }) => {
  await fixture(page);
  const calls = await page.evaluate(() => {
    const d = (window as any).__data;
    d.register('light');
    const calls: string[] = [];
    const oldOff = d.store.on('light', () => calls.push('old'));
    oldOff();
    const off = d.store.on('light', () => calls.push('current'));
    oldOff(); oldOff();
    d.store.setState('light', { status: 'online' });
    off(); off();
    d.store.setState('light', { on: false });
    return calls;
  });
  expect(calls).toEqual(['current']);
});

test('真正换源清理来源告警并停止mock直写，同源重绑保留演练和截止时间', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const d = (window as any).__data;
    d.register('exitSign'); d.register('desk');
    const source = new d.MockTwinSource();
    d.store.bindSource(source); source.start(); d.store.injectAlarm(true);
    d.store.applyEvent({ kind: 'alarm', on: true });
    d.store.bindSource(source);
    d.sameSource = { drill: d.store.drillActive, sourceAlarm: d.store.sourceAlarmActive, alarm: d.store.alarmActive, health: d.store.sourceHealth.status };
    const alarms: boolean[] = [];
    d.store.onAlarm((on: boolean) => alarms.push(on));
    d.store.bindSource(new d.UnavailableTwinSource('rest', '缺少地址'));
    let writes = 0;
    d.store.onAny(() => writes++);
    d.readReplacement = () => ({ sameSource: d.sameSource, drill: d.store.drillActive, sourceAlarm: d.store.sourceAlarmActive, alarm: d.store.alarmActive, alarms, writes });
  });
  await page.clock.runFor(20000);
  const result = await page.evaluate(() => (window as any).__data.readReplacement());
  expect(result.sameSource).toEqual({ drill: true, sourceAlarm: true, alarm: true, health: 'connected' });
  expect(result.drill).toBe(false);
  expect(result.sourceAlarm).toBe(false);
  expect(result.alarm).toBe(false);
  expect(result.alarms).toEqual([false]);
  expect(result.writes).toBe(0);
});

test('收尾1 REST connecting订阅停止后不发GET', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const d = (window as any).__data;
    let requests = 0;
    window.fetch = (async () => { requests++; return new Response('{}'); }) as any;
    const source = new d.RestTwinSource('/fixture');
    d.store.bindSource(source);
    source.onHealth((health: any) => { if (health.status === 'connecting') source.stop(); });
    source.start();
    return { requests, health: d.store.sourceHealth };
  });
  expect(result.requests).toBe(0);
  expect(result.health.status).toBe('stopped');
});

test('收尾1 WS connecting订阅stop再start不漏未跟踪连接', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const d = (window as any).__data;
    const source = new d.WsTwinSource('ws://fixture');
    let restarted = false;
    source.onHealth((health: any) => {
      if (health.status === 'connecting' && !restarted) { restarted = true; source.stop(); source.start(); }
    });
    source.start();
    const count = d.sockets.length;
    source.stop();
    return { count, closes: d.sockets.map((socket: any) => socket.closes) };
  });
  expect(result).toEqual({ count: 1, closes: [1] });
});

test('收尾1 mock tick中停止后不推进尚未投递的电梯内部位置', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const d = (window as any).__data;
    d.register('desk'); d.register('elevator');
    Math.random = () => 0.5;
    const source = new d.MockTwinSource();
    d.store.bindSource(source); source.start();
    d.store.command({ type: 'elevator.call', id: 'elevator', floor: 3 });
    const off = d.store.onAny((id: string) => { if (id === 'desk') source.stop(); });
    Object.assign(d, { source, off });
  });
  await page.clock.runFor(1000);
  expect(await page.evaluate(() => (window as any).__data.store.sourceHealth.status)).toBe('stopped');
  await page.evaluate(() => { const d = (window as any).__data; d.off(); d.source.start(); });
  await page.clock.runFor(1000);
  const y = await page.evaluate(() => { const d = (window as any).__data; d.source.stop(); return d.store.elevatorTel.get('elevator').y; });
  expect(y).toBeCloseTo(2.9, 5);
});

test('收尾2 freshness调度前已到deadline时立即通知过期，与getter一致', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const d = (window as any).__data;
    d.register('light'); d.store.setStaleAfter('light', 1000);
    const events: any[] = [];
    d.store.onFreshness((_id: string, meta: any) => events.push(meta));
    let reads = 0;
    Date.now = () => 1700000000000 + (++reads === 1 ? 0 : 1001);
    d.store.setState('light', { status: 'online' });
    return { last: events.at(-1), current: d.store.getFreshness('light') };
  });
  expect(result.last.stale).toBe(true);
  expect(result.last).toEqual(result.current);
});

test('收尾2 freshness计时器遇时钟回拨重新排期，不提前通知stale', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const d = (window as any).__data;
    d.register('light');
    let now = 1700000000000;
    Date.now = () => now;
    d.store.setState('light', { status: 'online', ts: 10 });
    d.store.setStaleAfter('light', 1000);
    const events: any[] = [];
    d.store.onFreshness((_id: string, meta: any) => events.push(meta));
    d.setNow = (next: number) => { now = next; };
    d.freshnessEvents = events;
    d.setNow(1699999999500);
  });
  await page.clock.runFor(1000);
  const early = await page.evaluate(() => { const d = (window as any).__data; return { events: [...d.freshnessEvents], meta: d.store.getFreshness('light') }; });
  expect(early.events).toEqual([]);
  expect(early.meta.stale).toBe(false);
  await page.evaluate(() => (window as any).__data.setNow(1700000001000));
  await page.clock.runFor(1500);
  const result = await page.evaluate(() => { const d = (window as any).__data; return { events: d.freshnessEvents, meta: d.store.getFreshness('light'), state: d.store.getState('light') }; });
  expect(result.events).toEqual([result.meta]);
  expect(result.meta.stale).toBe(true);
  expect(result.state).toEqual({ status: 'online', ts: 10 });
});

test('收尾3 真换源清空设备与电梯同步归属但保留TTL，同源恢复保留状态', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const d = (window as any).__data;
    d.register('light'); d.register('elevator');
    const mock = new d.MockTwinSource();
    d.store.bindSource(mock); mock.start(); d.store.setStaleAfter('light', 1000);
    d.store.command({ type: 'light.toggle', id: 'light' });
    mock.stop(); d.store.bindSource(mock); mock.start();
    d.sameOwnership = { state: d.store.getState('light'), freshness: d.store.getFreshness('light') };
    window.fetch = (async () => new Response(JSON.stringify({ states: {} }), { status: 200 })) as any;
    const rest = new d.RestTwinSource('/fixture', 10000);
    d.store.bindSource(rest); rest.start(); d.source = rest;
  });
  await expect.poll(() => page.evaluate(() => (window as any).__data.store.sourceHealth.status)).toBe('connected');
  const result = await page.evaluate(() => {
    const d = (window as any).__data;
    const result = { same: d.sameOwnership, state: d.store.getState('light') ?? null, elevators: d.store.elevatorTel.size, freshness: d.store.getFreshness('light') };
    d.source.stop(); return result;
  });
  expect(result.same.state).toMatchObject({ status: 'online', on: false });
  expect(result.same.freshness.synced).toBe(true);
  expect(result.state).toBeNull();
  expect(result.elevators).toBe(0);
  expect(result.freshness).toEqual({ synced: false, stale: false, staleAfterMs: 1000 });
});

test('收尾3 无health能力旧源仅在有效已注册状态后fallback为connected', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const d = (window as any).__data;
    d.register('light');
    let emit: any;
    const legacy = { label: 'legacy', start() {}, stop() {}, command() {}, injectAlarm() {}, onEvent(cb: any) { emit = cb; } };
    d.store.bindSource(legacy);
    emit({ kind: 'state', id: 'missing', state: { status: 'online' } });
    const rejected = d.store.sourceHealth;
    emit({ kind: 'state', id: 'light', state: { status: 'online', on: true } });
    return { rejected, accepted: d.store.sourceHealth, state: d.store.getState('light') };
  });
  expect(result.rejected).toEqual({ kind: 'unknown', status: 'idle' });
  expect(result.accepted).toEqual({ kind: 'unknown', status: 'connected', lastReceivedAtMs: 1700000000000 });
  expect(result.state).toEqual({ status: 'online', on: true });
});

test('REST取消未使用的命令与HTTP错误响应体，不留下下载', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const d = (window as any).__data;
    d.register('light'); d.canceled = 0; d.httpError = false;
    window.fetch = (async (url: string) => {
      if (url.endsWith('/snapshot') && !d.httpError) return new Response('{"states":{}}');
      return new Response(new ReadableStream({ cancel() { d.canceled++; } }), { status: d.httpError ? 503 : 200 });
    }) as any;
    d.source = new d.RestTwinSource('/fixture', 1000);
    d.store.bindSource(d.source); d.source.start();
  });
  await expect.poll(() => page.evaluate(() => (window as any).__data.store.sourceHealth.status)).toBe('connected');
  const command = await page.evaluate(async () => {
    const d = (window as any).__data;
    const receipt = await d.source.command({ type: 'light.toggle', id: 'light' });
    const canceled = d.canceled;
    d.source.stop(); d.httpError = true; d.source.start();
    return { receipt, canceled };
  });
  expect(command).toEqual({ receipt: { status: 'http-ok' }, canceled: 1 });
  await expect.poll(() => page.evaluate(() => (window as any).__data.canceled)).toBe(2);
  await page.evaluate(() => (window as any).__data.source.stop());
});

test('REST订阅异常产生有界诊断但不终止轮询或留下拒绝', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await fixture(page);
  await page.evaluate(() => {
    const d = (window as any).__data;
    d.register('light'); d.requests = 0; d.logs = [];
    window.fetch = (async () => { d.requests++; return new Response('{"states":{"light":{"status":"online"}}}'); }) as any;
    d.source = new d.RestTwinSource('/fixture', 100);
    d.store.bindSource(d.source);
    d.store.onLog((text: string) => d.logs.push(text));
    d.offFault = d.source.onEvent((event: any) => { if (event.kind === 'state') throw new Error('private-payload'); });
    d.source.start();
  });
  await expect.poll(() => page.evaluate(() => (window as any).__data.logs.length)).toBeGreaterThan(0);
  await page.evaluate(() => (window as any).__data.offFault());
  await page.clock.runFor(101);
  await expect.poll(() => page.evaluate(() => (window as any).__data.requests)).toBeGreaterThanOrEqual(2);
  const logs = await page.evaluate(() => { const d = (window as any).__data; d.source.stop(); return d.logs as string[]; });
  expect(logs.every(text => text.length <= 240 && !text.includes('private-payload'))).toBe(true);
  expect(errors).toEqual([]);
});

test('Promise命令按资产single-flight，拒绝消费并隔离换源迟到结算', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(async () => {
    const d = (window as any).__data;
    d.register('light'); d.register('door');
    let sends = 0; let resolve!: (value: any) => void; let reject!: (error: Error) => void;
    const source = { label: 'fake', start() {}, stop() {}, onEvent() {}, injectAlarm() {}, command() { sends++; return new Promise((yes, no) => { resolve = yes; reject = no; }); } };
    d.store.bindSource(source);
    const notifications: string[] = [];
    const off = d.store.onCommand?.((id: string) => notifications.push(id));
    const first = d.store.command({ type: 'light.toggle', id: 'light' });
    const resolveFirst = resolve;
    const pending = d.store.isCommandPending?.('light') ?? false;
    if (!pending) { resolveFirst({ status: 'http-ok' }); await first; return { pending }; }
    const duplicate = d.store.command({ type: 'light.toggle', id: 'light' });
    resolveFirst({ status: 'http-ok' });
    const receipt = await first;
    const settled = d.store.isCommandPending?.('light') ?? false;
    const failing = d.store.command({ type: 'door.toggle', id: 'door' });
    reject(new Error('rejected'));
    let failure: any;
    try { failure = await failing; } catch { failure = 'unhandled'; }
    const old = d.store.command({ type: 'light.toggle', id: 'light' });
    d.store.bindSource({ ...source, label: 'replacement', command() { return { status: 'sent' }; } });
    resolve({ status: 'http-ok' });
    const late = await old;
    off?.();
    return { pending, duplicate, receipt, settled, failure, late, sends, notifications };
  });
  expect(result.pending).toBe(true);
  expect(result.duplicate.status).toBe('failed');
  expect(result.receipt).toEqual({ status: 'http-ok' });
  expect(result.settled).toBe(false);
  expect(result.failure.status).toBe('failed');
  expect(result.late.status).toBe('failed');
  expect(result.sends).toBe(3);
  expect(result.notifications).toEqual(['light', 'light', 'door', 'door', 'light', 'light']);
});

test('缺地址源明确degraded，不静默退mock且命令返回配置失败', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const d = (window as any).__data;
    if (!d.UnavailableTwinSource) return null;
    const source = new d.UnavailableTwinSource('ws', '缺少 WebSocket 地址');
    d.register('light'); d.store.bindSource(source); source.start(); source.start();
    const result = { health: d.store.sourceHealth, command: d.store.command({ type: 'light.toggle', id: 'light' }), drill: d.store.injectAlarm(true), state: d.store.getState('light') ?? null };
    source.stop(); return result;
  });
  expect(result).not.toBeNull();
  expect(result!.health).toEqual({ kind: 'ws', status: 'degraded', error: '缺少 WebSocket 地址' });
  expect(result!.command).toMatchObject({ status: 'failed', reason: '缺少 WebSocket 地址' });
  expect(result!.drill.status).toBe('failed');
  expect(result!.state).toBeNull();
});

test('WS指数退避重连与可选心跳/重同步正常生效且可完全停止', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const d = (window as any).__data;
    d.register('light');
    Math.random = () => 0.5; // jitter = 1.0，使退避时间确定
    d.source = new d.WsTwinSource('ws://fixture', {
      reconnectBaseMs: 1000,
      reconnectMaxMs: 4000,
      heartbeatMs: 2000,
      heartbeatTimeoutMs: 1000,
      resyncOnReconnect: true
    });
    d.store.bindSource(d.source);
    d.source.start();
    d.sockets[0].open();
  });
  // 首次建连不发送 resync；2s 后发送 ping，超时 1s 无 pong 后断开并触发首次 1s 退避重连
  expect(await page.evaluate(() => (window as any).__data.sockets[0].sent)).toEqual([]);
  await page.clock.runFor(2000);
  expect(await page.evaluate(() => (window as any).__data.sockets[0].sent)).toEqual([JSON.stringify({ kind: 'ping' })]);
  await page.clock.runFor(1000);
  expect(await page.evaluate(() => (window as any).__data.store.sourceHealth.status)).toBe('degraded');
  await page.clock.runFor(999);
  expect(await page.evaluate(() => (window as any).__data.sockets.length)).toBe(1);
  await page.clock.runFor(1);
  expect(await page.evaluate(() => (window as any).__data.sockets.length)).toBe(2);

  // 第 2 次连接未建立即关闭，退避翻倍至 2000ms
  await page.evaluate(() => (window as any).__data.sockets[1].close());
  await page.clock.runFor(1999);
  expect(await page.evaluate(() => (window as any).__data.sockets.length)).toBe(2);
  await page.clock.runFor(1);
  expect(await page.evaluate(() => (window as any).__data.sockets.length)).toBe(3);

  // 第 3 次重连成功后发送 resync，收到 pong 取消心跳超时，stop 后无后续定时器
  await page.evaluate(() => {
    const d = (window as any).__data;
    d.sockets[2].open();
  });
  expect(await page.evaluate(() => (window as any).__data.sockets[2].sent)).toEqual([JSON.stringify({ kind: 'resync' })]);
  await page.clock.runFor(2000);
  await page.evaluate(() => (window as any).__data.sockets[2].message({ kind: 'pong' }));
  await page.clock.runFor(1500);
  expect(await page.evaluate(() => (window as any).__data.store.sourceHealth.status)).toBe('connected');
  await page.evaluate(() => (window as any).__data.source.stop());
  await page.clock.runFor(10000);
  expect(await page.evaluate(() => (window as any).__data.sockets.length)).toBe(3);
});

test('REST支持自定义headers、单项容错隔离以及未变更资产diff去重', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const d = (window as any).__data;
    d.register('light'); d.register('door');
    d.seenHeaders = [];
    d.stateEvents = 0;
    d.payload = {
      states: {
        light: { status: 'online', on: true, ts: 10 },
        bad: { status: 'invalid-status' }
      }
    };
    window.fetch = (async (_url: string, init?: RequestInit) => {
      d.seenHeaders.push(init?.headers ?? null);
      return new Response(JSON.stringify(d.payload), { status: 200 });
    }) as any;
    d.source = new d.RestTwinSource('/fixture', 1000, 10000, {
      headers: () => ({ Authorization: 'Bearer test-token' })
    });
    d.store.bindSource(d.source);
    d.source.onEvent((event: any) => { if (event.kind === 'state') d.stateEvents++; });
    d.source.start();
  });
  // 第 1 轮：bad 项隔离并标记 degraded，但同批有效 light 仍被交付，且携带 Authorization 头
  await expect.poll(() => page.evaluate(() => (window as any).__data.store.getState('light')?.on)).toBe(true);
  const first = await page.evaluate(() => ({
    health: (window as any).__data.store.sourceHealth.status,
    headers: (window as any).__data.seenHeaders[0],
    events: (window as any).__data.stateEvents
  }));
  expect(first.health).toBe('degraded');
  expect(first.headers).toEqual({ Authorization: 'Bearer test-token' });
  expect(first.events).toBe(1);

  // 第 2 轮：移除坏项但 light 补丁未变 -> 跳过重复 state 扇出，健康恢复 connected
  await page.evaluate(() => {
    const d = (window as any).__data;
    d.payload = { states: { light: { status: 'online', on: true, ts: 10 } } };
  });
  await page.clock.runFor(1000);
  await expect.poll(() => page.evaluate(() => (window as any).__data.store.sourceHealth.status)).toBe('connected');
  expect(await page.evaluate(() => (window as any).__data.stateEvents)).toBe(1);

  // 命令请求同时保留 Content-Type 与自定义 Authorization 头
  await page.evaluate(async () => {
    const d = (window as any).__data;
    d.cmdReceipt = await d.source.command({ type: 'light.toggle', id: 'light' });
    d.source.stop();
  });
  const cmd = await page.evaluate(() => ({
    receipt: (window as any).__data.cmdReceipt,
    headers: (window as any).__data.seenHeaders.at(-1)
  }));
  expect(cmd.receipt).toEqual({ status: 'http-ok' });
  expect(cmd.headers).toEqual({ Authorization: 'Bearer test-token', 'Content-Type': 'application/json' });
});

test('Mock电梯支持运行中排队呼叫与同层开门', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const d = (window as any).__data;
    d.register('elevator');
    d.source = new d.MockTwinSource();
    d.store.bindSource(d.source);
    d.tels = [];
    d.store.onElevator((tel: any) => d.tels.push({ floor: tel.floor, status: tel.status, targetFloor: tel.targetFloor, door: tel.door }));
    d.source.start();
    // 1F 空闲时同层呼叫 -> 直接开门
    d.sameFloor = d.source.command({ type: 'elevator.call', id: 'elevator', floor: 1 });
    // 开门中依次排队召唤 2F 和 3F（重复 2F 应去重）
    d.source.command({ type: 'elevator.call', id: 'elevator', floor: 2 });
    d.source.command({ type: 'elevator.call', id: 'elevator', floor: 2 });
    d.source.command({ type: 'elevator.call', id: 'elevator', floor: 3 });
  });
  expect(await page.evaluate(() => (window as any).__data.sameFloor)).toEqual({ status: 'simulated' });
  // 推进模拟周期直到走完 1F 开门 -> 2F 停靠 -> 3F 到达
  await page.clock.runFor(22000);
  const summary = await page.evaluate(() => {
    const d = (window as any).__data;
    d.source.stop();
    const targets = d.tels.map((t: any) => `${t.status}:${t.targetFloor}:${t.floor}`);
    return {
      openedAt1: d.tels.some((t: any) => t.floor === 1 && t.status === 'doors' && t.door > 0),
      arrived2: d.tels.some((t: any) => t.floor === 2 && t.status === 'doors'),
      arrived3: d.tels.some((t: any) => t.floor === 3 && (t.status === 'doors' || t.status === 'idle')),
      targets
    };
  });
  expect(summary.openedAt1).toBe(true);
  expect(summary.arrived2).toBe(true);
  expect(summary.arrived3).toBe(true);
});
