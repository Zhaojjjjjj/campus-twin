import { expect, test, type Page } from '@playwright/test';
import { createServer as createGateway } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createServer, type ViteDevServer } from 'vite';
import { manageAccount, openAccounts } from '../server/accounts.mjs';
import { createAssetRegistry } from '../server/assets.mjs';
import { orderSchema } from '../server/database.mjs';
import { createTelemetryStore } from '../server/telemetry.mjs';
import { startTelemetryCollector } from '../server/telemetry-collector.mjs';

async function disableWebGL(page: Page) {
  // Keep transport timing independent of software-rendered Three.js frames.
  await page.addInitScript(() => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function (type: string, ...args: unknown[]) {
      if (type === 'webgl' || type === 'webgl2') return null;
      return original.call(this, type as '2d', ...args);
    } as typeof original;
  });
}

async function openWorkbenchStore(page: Page, url = '/') {
  await page.goto(url);
  await page.waitForSelector('.no-webgl-home');
  // Expose the application's real singleton, not a substitute store or source.
  await page.evaluate(async () => {
    const { store } = await import('/src/data/store.ts');
    (window as unknown as { __twin: { store: typeof store } }).__twin = { store };
  });
}

test('常驻采集快照保留最后一次有效接收时间和显式过期策略', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(orderSchema);
    const registry = createAssetRegistry(db);
    registry.create({
      id: 'pilot-01', name: '试点温度传感器', source: 'pilot-gateway', externalId: 'sensor/01',
      buildingId: 'A', floorIdx: 2, modelId: 'A-F3-SE-1'
    }, 'admin');
    let now = 1_700_000_000_000;
    const telemetry = createTelemetryStore(db, { registry, source: 'pilot-gateway', now: () => now });

    expect(telemetry.ingest({ id: 'sensor/01', state: { status: 'online', seq: 1, ts: 1_700_000_000 } }, 'pilot-gateway')).toMatchObject({ accepted: true });
    expect(telemetry.modelSnapshot('pilot-gateway', 30_000)).toMatchObject({
      states: { 'A-F3-SE-1': { status: 'online', seq: 1 } },
      freshness: { 'A-F3-SE-1': { receivedAtMs: now, staleAfterMs: 30_000 } }
    });

    now += 10_000;
    for (const seq of [1, 0]) {
      expect(telemetry.ingest({ id: 'sensor/01', state: { status: 'alarm', seq, ts: 1_700_000_000 } }, 'pilot-gateway'))
        .toMatchObject({ accepted: false, reason: 'stale' });
      expect(telemetry.modelSnapshot('pilot-gateway', 30_000)).toMatchObject({
        states: { 'A-F3-SE-1': { status: 'online', seq: 1 } },
        freshness: { 'A-F3-SE-1': { receivedAtMs: 1_700_000_000_000, staleAfterMs: 30_000 } }
      });
    }
    expect(telemetry.modelSnapshot('pilot-gateway').freshness['A-F3-SE-1']).toEqual({ receivedAtMs: 1_700_000_000_000 });
  } finally {
    db.close();
  }
});

test('常驻采集在启动前拒绝无效的过期策略，合法策略按显式配置暴露', () => {
  const store = { ingest() { return { accepted: true }; } };
  for (const value of ['', 'not-a-duration', '0', '-1', '1.5', '2147483648']) {
    expect(() => startTelemetryCollector(store, {
      TWIN_TELEMETRY_URL: '', TWIN_TELEMETRY_STALE_MS: value
    })).toThrow('TWIN_TELEMETRY_STALE_MS 无效');
  }
  const configured = startTelemetryCollector(store, { TWIN_TELEMETRY_STALE_MS: '30000' });
  const unconfigured = startTelemetryCollector(store, {});
  try {
    expect(configured.status()).toMatchObject({ configured: false, staleAfterMs: 30_000 });
    expect(unconfigured.status().staleAfterMs).toBeUndefined();
  } finally {
    configured.stop();
    unconfigured.stop();
  }
});

test('采集快照缺失或无效的接收元数据时整包拒绝且不部分应用', async ({ page }) => {
  test.setTimeout(90000);
  const stamp = Math.floor(Date.now() / 1000);
  const states = {
    'A-F3-SE-1': { status: 'alarm', seq: 1, ts: stamp },
    'A-F3-SE-2': { status: 'warning', seq: 1, ts: stamp }
  };
  const firstReception = { receivedAtMs: Date.now(), staleAfterMs: 30_000 };
  let payload: unknown;
  let commands = 0;
  await page.route('**/twin-config.json', route => route.fulfill({ json: { mode: 'collector', restPollMs: 50 } }));
  await page.route('**/api/telemetry/snapshot', route => route.fulfill({ json: payload }));
  await page.route('**/api/telemetry/command', route => { commands++; return route.fulfill({ json: {} }); });
  await disableWebGL(page);
  const invalidEnvelopes = [
    { name: '缺少 freshness', body: { states } },
    { name: '缺少同包第二台设备的元数据', body: { states, freshness: { 'A-F3-SE-1': firstReception } } },
    ...[
      { receivedAtMs: '1700000000000' },
      { receivedAtMs: -1 },
      { receivedAtMs: 1.5 },
      { receivedAtMs: 8_640_000_000_000_001 },
      { receivedAtMs: Date.now(), staleAfterMs: 0 },
      { receivedAtMs: Date.now(), staleAfterMs: 2_147_483_648 }
    ].map((metadata, index) => ({
      name: `非法设备接收元数据 ${index + 1}`,
      body: { states, freshness: { 'A-F3-SE-1': firstReception, 'A-F3-SE-2': metadata } }
    }))
  ];
  for (const invalid of invalidEnvelopes) {
    await test.step(invalid.name, async () => {
      payload = invalid.body;
      await openWorkbenchStore(page);
      await expect.poll(() => page.evaluate(() => window.__twin.store.sourceHealth.status)).toBe('degraded');
      expect(await page.evaluate(() => ({
        first: window.__twin.store.getState('A-F3-SE-1'),
        second: window.__twin.store.getState('A-F3-SE-2'),
        firstSynced: window.__twin.store.getFreshness('A-F3-SE-1').synced,
        secondSynced: window.__twin.store.getFreshness('A-F3-SE-2').synced,
        incidents: window.__twin.store.events.active.length
      }))).toEqual({ first: undefined, second: undefined, firstSynced: false, secondSynced: false, incidents: 0 });
    });
  }

  payload = { states, freshness: { 'A-F3-SE-1': firstReception, 'A-F3-SE-2': firstReception } };
  // Recovery must work on this same source, not only after a page reload.
  await expect.poll(() => page.evaluate(() => window.__twin.store.sourceHealth.status)).toBe('connected');
  await expect.poll(() => page.evaluate(() => window.__twin.store.getState('A-F3-SE-2')?.status)).toBe('warning');
  expect(await page.evaluate(() => window.__twin.store.getFreshness('A-F3-SE-1').receivedAtMs)).toBe(firstReception.receivedAtMs);
  expect(await page.evaluate(() => window.__twin.store.sourceCapabilities.readOnly)).toBe(true);
  expect(await page.evaluate(() => window.__twin.store.command({ type: 'smoke.test', id: 'A-F3-SE-1' })))
    .toMatchObject({ status: 'failed', reason: expect.stringContaining('只读') });
  expect(await page.evaluate(() => window.__twin.store.injectAlarm(true)))
    .toMatchObject({ status: 'failed', reason: expect.stringContaining('只读') });
  expect(commands).toBe(0);
});

test('切换普通 REST 来源清除采集过期策略并保留显式设备覆盖', async ({ page }) => {
  const states = { 'A-F3-SE-1': { status: 'online', seq: 1 }, 'A-F3-SE-2': { status: 'online', seq: 1 } };
  const reception = { receivedAtMs: Date.now(), staleAfterMs: 30_000 };
  await page.route('**/twin-config.json', route => route.fulfill({ json: { mode: 'collector', restPollMs: 50 } }));
  await page.route('**/api/telemetry/snapshot', route => route.fulfill({
    json: { states, freshness: { 'A-F3-SE-1': reception, 'A-F3-SE-2': reception } }
  }));
  await page.route('**/pilot-plain/snapshot', route => route.fulfill({ json: { states } }));
  await disableWebGL(page);
  await openWorkbenchStore(page);
  await expect.poll(() => page.evaluate(() => window.__twin.store.sourceHealth.status)).toBe('connected');
  expect(await page.evaluate(() => window.__twin.store.getFreshness('A-F3-SE-1').staleAfterMs)).toBe(30_000);
  await page.evaluate(async () => {
    const { RestTwinSource } = await import('/src/data/remoteSource.ts');
    const store = window.__twin.store;
    store.setStaleAfter('A-F3-SE-2', 60_000);
    const direct = new RestTwinSource('./pilot-plain', 50);
    store.bindSource(direct);
    direct.start();
    window.addEventListener('pagehide', () => direct.stop());
  });
  await expect.poll(() => page.evaluate(() => window.__twin.store.sourceHealth.status)).toBe('connected');
  expect(await page.evaluate(() => window.__twin.store.getFreshness('A-F3-SE-1').staleAfterMs)).toBeUndefined();
  expect(await page.evaluate(() => window.__twin.store.getFreshness('A-F3-SE-2').staleAfterMs)).toBe(60_000);
  expect(await page.evaluate(() => window.__twin.store.sourceCapabilities.readOnly)).toBe(false);
});

test('只读采集试点区分来源连接与设备过期，断线后新序号才恢复告警', async ({ page }) => {
  test.setTimeout(90000);
  const dir = await mkdtemp(join(process.env.PI_SCRATCH_DIR ?? tmpdir(), 'twin-collector-pilot-'));
  const file = join(dir, 'pilot.sqlite');
  const stamp = Math.floor(Date.now() / 1000);
  let states: Record<string, unknown> = { 'sensor/01': { status: 'alarm', seq: 1, ts: stamp } };
  let upstreamDown = false;
  const gateway = createGateway((_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    if (upstreamDown) { res.statusCode = 503; res.end('{"error":"offline"}'); return; }
    res.end(JSON.stringify({ states }));
  });
  await new Promise<void>(resolve => gateway.listen(0, '127.0.0.1', resolve));
  const settings = {
    TWIN_WORK_ORDERS_FILE: file,
    TWIN_BACKUP_ENABLED: 'false',
    TWIN_TELEMETRY_URL: 'http://127.0.0.1:' + (gateway.address() as { port: number }).port,
    TWIN_TELEMETRY_SOURCE: 'pilot-gateway',
    TWIN_TELEMETRY_POLL_MS: '50',
    TWIN_TELEMETRY_STALE_MS: '800',
    TWIN_INCIDENT_ACK_MINUTES: '0'
  };
  const old = new Map(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  let server: ViteDevServer | undefined;
  try {
    const db = new DatabaseSync(file);
    db.exec(orderSchema);
    createAssetRegistry(db).create({
      id: 'pilot-01', name: '试点温度传感器', source: 'pilot-gateway', externalId: 'sensor/01',
      buildingId: 'A', floorIdx: 2, modelId: 'A-F3-SE-1'
    }, 'admin');
    db.close();
    const accounts = await openAccounts(file + '.accounts.sqlite');
    const password = await manageAccount(accounts, 'create', 'pilot', 'admin');
    accounts.close();

    server = await createServer({ server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
    await server.listen();
    const url = server.resolvedUrls!.local[0];
    expect((await page.request.post(url + 'api/work-orders/session', { data: { name: 'pilot', password } })).status()).toBe(200);
    await page.route('**/twin-config.json', route => route.fulfill({ json: { mode: 'collector', restPollMs: 50 } }));
    await disableWebGL(page);
    await openWorkbenchStore(page, url);
    await expect.poll(() => page.evaluate(() => window.__twin.store.sourceHealth.status)).toBe('connected');

    const snapshotResponse = await page.request.get(url + 'api/telemetry/snapshot');
    expect(snapshotResponse.status()).toBe(200);
    const snapshot = await snapshotResponse.json();
    const firstReceivedAt = snapshot.freshness?.['A-F3-SE-1']?.receivedAtMs;
    expect(firstReceivedAt).toEqual(expect.any(Number));
    expect(snapshot.freshness['A-F3-SE-1'].staleAfterMs).toBe(800);
    await expect.poll(() => page.evaluate(() => window.__twin.store.getFreshness('A-F3-SE-1').receivedAtMs)).toBe(firstReceivedAt);
    await expect.poll(() => page.evaluate(() => window.__twin.store.getFreshness('A-F3-SE-1').stale)).toBe(true);
    expect(await page.evaluate(() => window.__twin.store.sourceHealth.status)).toBe('connected');
    expect(await page.evaluate(() => window.__twin.store.getState('A-F3-SE-1')?.status)).toBe('alarm');
    expect(await page.evaluate(() => window.__twin.store.sourceCapabilities.readOnly)).toBe(true);
    expect((await page.request.post(url + 'api/telemetry/snapshot', { data: {} })).status()).toBe(405);
    const ledger = async () => (await page.request.get(url + 'api/incidents')).json();
    expect((await ledger()).incidents[0].event.active).toBe(true);

    upstreamDown = true;
    await expect.poll(() => page.evaluate(() => window.__twin.store.sourceHealth.status)).toBe('degraded');
    upstreamDown = false;
    const previousStale = (await ledger()).health.stale;
    states = { 'sensor/01': { status: 'online', seq: 1, ts: stamp + 1 } };
    await expect.poll(async () => (await ledger()).health.stale).toBeGreaterThan(previousStale);
    await expect.poll(() => page.evaluate(() => window.__twin.store.sourceHealth.status)).toBe('connected');
    expect(await page.evaluate(() => window.__twin.store.getState('A-F3-SE-1')?.status)).toBe('alarm');
    expect(await page.evaluate(() => window.__twin.store.getFreshness('A-F3-SE-1').receivedAtMs)).toBe(firstReceivedAt);
    expect((await ledger()).incidents[0].event.active).toBe(true);

    states = { 'sensor/01': { status: 'online', seq: 2, ts: stamp + 2 } };
    await expect.poll(() => page.evaluate(() => window.__twin.store.getState('A-F3-SE-1')?.status)).toBe('online');
    const recoveredFreshness = await page.evaluate(() => window.__twin.store.getFreshness('A-F3-SE-1'));
    expect(recoveredFreshness.receivedAtMs).toBeGreaterThan(firstReceivedAt);
    expect(recoveredFreshness.stale).toBe(false);
    expect((await ledger()).incidents[0].event.active).toBe(false);
  } finally {
    if (!page.isClosed()) await page.close();
    await server?.close();
    await new Promise<void>(resolve => gateway.close(() => resolve()));
    for (const [key, value] of old) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir, { recursive: true, force: true });
  }
});
