import { test, expect, type APIRequestContext, type Page } from '@playwright/test';
import { createServer as createHttp } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { DatabaseSync } from 'node:sqlite';
import { createServer, type ViteDevServer } from 'vite';
import { manageAccount, openAccounts } from '../server/accounts.mjs';
import { runBackup } from '../server/backup.mjs';
import { orderSchema } from '../server/database.mjs';
import { createTelemetryStore } from '../server/telemetry.mjs';
import { startTelemetryCollector } from '../server/telemetry-collector.mjs';

test('无人打开页面时采集；跨班组签收、实物迁移和重启后恢复同一张工单', async ({ playwright }) => {
  test.setTimeout(90000);
  const dir = await mkdtemp(join(tmpdir(), 'twin-operations-'));
  const file = join(dir, 'work.sqlite');
  let states: Record<string, unknown> = {};
  const gateway = createHttp((_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ states }));
  });
  await new Promise<void>(resolve => gateway.listen(0, '127.0.0.1', resolve));
  const port = (gateway.address() as { port: number }).port;
  const settings = {
    TWIN_WORK_ORDERS_FILE: file,
    TWIN_BACKUP_ENABLED: 'false',
    TWIN_TELEMETRY_URL: 'http://127.0.0.1:' + port,
    TWIN_TELEMETRY_SOURCE: 'north-gateway',
    TWIN_TELEMETRY_POLL_MS: '50',
    TWIN_INCIDENT_ACK_MINUTES: '0'
  };
  const old = new Map(Object.keys(settings).map(k => [k, process.env[k]]));
  Object.assign(process.env, settings);
  let server: ViteDevServer | undefined;
  const browser = await playwright.chromium.launch({ channel: 'chrome', args: ['--disable-webgl'] });
  const clients: APIRequestContext[] = [];
  let ui: Page | undefined;
  let url = '';
  try {
    const db = await openAccounts(file + '.accounts.sqlite');
    const users: Record<string, string> = {};
    try {
      for (const role of ['admin', 'operator', 'viewer'])
        users[role] = await manageAccount(db, 'create', role, role);
    } finally {
      db.close();
    }
    async function serve() {
      server = await createServer({ server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
      await server.listen();
      url = server.resolvedUrls!.local[0];
    }
    async function login(name: string) {
      const client = await playwright.request.newContext({ baseURL: url });
      clients.push(client);
      expect(
        (await client.post('api/work-orders/session', { data: { name, password: users[name] } })).status()
      ).toBe(200);
      return client;
    }
    await serve();
    let admin = await login('admin');
    const operator = await login('operator'),
      viewer = await login('viewer');
    const initial = {
      id: 'FIELD-SENSOR-01',
      name: '温度传感器',
      source: 'north-gateway',
      externalId: 'sensor/17',
      buildingId: 'A',
      floorIdx: 2,
      roomId: 'A-F3-R1',
      modelId: 'A-F3-SE-1'
    };
    expect((await viewer.post('api/assets', { data: initial })).status()).toBe(403);
    expect((await admin.post('api/assets', { data: initial })).status()).toBe(201);
    const stamp = Math.floor(Date.now() / 1000);
    states = { 'sensor/17': { status: 'alarm', ts: stamp } };
    const ledger = async () => await (await admin.get('api/incidents')).json();
    await expect.poll(async () => (await ledger()).incidents.length).toBe(1);
    const entry = (await ledger()).incidents[0],
      id = entry.event.id;
    expect(entry).toMatchObject({
      overdue: true,
      event: { assetId: initial.id, active: true, location: { modelId: initial.modelId } }
    });
    states = { 'sensor/17': { status: 'online', ts: stamp - 60 } };
    await expect.poll(async () => (await ledger()).health.stale).toBeGreaterThan(0);
    expect((await ledger()).incidents[0].event.active).toBe(true);
    expect(await (await admin.get('api/incidents?view=overdue')).json()).toEqual({ count: 1 });
    const latest = await (await admin.get('api/telemetry/snapshot')).json();
    expect(latest.states[initial.modelId].status).toBe('alarm');
    const endpoint = 'api/incidents/' + id + '/claim';
    expect((await viewer.post(endpoint, { data: {} })).status()).toBe(403);
    const claims = await Promise.all([
      admin.post(endpoint, { data: { team: '白班' } }),
      operator.post(endpoint, { data: { team: '夜班' } })
    ]);
    expect(claims.map(r => r.status()).sort()).toEqual([200, 409]);
    expect(await (await admin.get('api/incidents?view=overdue')).json()).toEqual({ count: 0 });
    const claim = (await ledger()).incidents[0].claim;
    expect(['admin', 'operator']).toContain(claim.claimedBy);
    expect((await ledger()).incidents[0].overdue).toBe(false);

    // The workbench must complete the same dispatch on a machine without a WebGL context.
    ui = await browser.newPage({ viewport: { width: 390, height: 844 } });
    await ui.goto(url + '#v1/floor/A/3?asset=A-F3-SE-1&time=600');
    await expect(ui.locator('.no-webgl-home [data-position]')).toContainText('A-F3-SE-1');
    expect(await ui.evaluate(() => document.createElement('canvas').getContext('webgl2') === null)).toBe(
      true
    );
    await ui.screenshot({ path: test.info().outputPath('no-webgl-mobile.png') });
    await ui.getByRole('button', { name: '搜索设备', exact: true }).click();
    await ui.locator('#asset-search').fill('A-F3-SE-1');
    await expect(ui.locator('#workspace-search-list')).toContainText('A-F3-SE-1');
    await ui.locator('#workspace-tab-orders').click();
    await ui.getByLabel('工单账号').fill('operator');
    await ui.getByLabel('密码', { exact: true }).fill(users.operator);
    await ui.getByRole('button', { name: '登录', exact: true }).click();
    await expect(ui.getByText('operator · 值班员')).toBeVisible();
    await ui.locator('#workspace-tab-incidents').click();
    await expect(ui.getByRole('button', { name: '从事件派单' })).toBeVisible();
    await expect(ui.locator('#workspace-pane-incidents')).toContainText(claim.claimedBy);
    expect(
      await ui.locator('#workspace-pane-incidents').evaluate(el => el.scrollWidth <= el.clientWidth)
    ).toBe(true);
    await ui.screenshot({ path: test.info().outputPath('shared-incident-mobile.png') });
    await ui.getByRole('button', { name: '从事件派单' }).click();
    await ui.getByLabel('负责人或班组').fill('夜班');
    await ui.getByLabel('处理说明与下一步').fill('到机房核实温度');
    await ui.getByRole('button', { name: '确认派单' }).click();
    await expect(ui.getByText('工单已登记')).toBeVisible();
    const summary = await (await admin.get('api/work-orders?view=summary&q=FIELD-SENSOR-01')).json();
    expect(summary.matched).toBe(1);
    expect(summary.rows[0].history).toBeUndefined();
    const orderId = summary.rows[0].id;
    const moved = { modelId: 'A-F4-SE-1', floorIdx: 3, roomId: 'A-F4-R1', revision: 1, reason: '迁移到四层' };
    await ui.request.post(url + 'api/work-orders/session', {
      data: { name: 'admin', password: users.admin }
    });
    await ui.locator('#workspace-tab-assets').click();
    await ui.getByLabel('搜索实物资产').fill(initial.id);
    await ui.getByRole('button', { name: initial.name, exact: true }).click();
    await ui.getByRole('button', { name: '调整资产或位置' }).click();
    await ui.getByLabel('模型对象编号').fill(moved.modelId);
    await ui.getByLabel('变更说明').fill(moved.reason);
    await expect(ui.getByLabel('楼层（1 起）')).toHaveValue('4');
    await ui.getByRole('button', { name: '保存资产' }).click();
    await expect(ui.locator('#workspace-pane-assets ol')).toContainText(moved.reason);
    await ui.close();
    ui = undefined;
    expect(
      (await admin.patch('api/assets/' + initial.id, { data: { ...moved, name: '旧版本改名' } })).status()
    ).toBe(409);
    expect((await admin.post('api/assets', { data: { ...initial, id: 'OTHER' } })).status()).toBe(409);
    const history = await (await admin.get('api/assets/' + initial.id + '/history')).json();
    expect(history.history.map((r: any) => r.snapshot.modelId)).toEqual([moved.modelId, initial.modelId]);
    await server!.close();
    server = undefined;
    states = { 'sensor/17': { status: 'online', ts: stamp - 1 } };
    await serve();
    admin = await login('admin');
    await expect.poll(async () => (await ledger()).health.stale).toBeGreaterThan(0);
    expect((await ledger()).incidents[0].event.id).toBe(id);
    states = { 'sensor/17': { status: 'online', ts: stamp + 1 } };
    const order = async () => await (await admin.get('api/work-orders/' + orderId)).json();
    await expect.poll(async () => (await order()).recoveredAtMs).toBeGreaterThan(0);
    expect(await order()).toMatchObject({
      assetId: initial.id,
      eventId: id,
      currentModelId: moved.modelId,
      location: { modelId: initial.modelId }
    });
    const detail = await (await admin.get('api/incidents/' + id)).json();
    expect(detail.claim).toEqual(claim);
    expect(detail.timeline.map((r: any) => r.title)).toEqual(
      expect.arrayContaining(['设备告警', '事件签收', '创建工单', '设备恢复'])
    );
    states = { 'sensor/17': { status: 'warning', ts: stamp + 2 } };
    await expect.poll(async () => (await ledger()).incidents.length).toBe(2);
    expect((await ledger()).incidents[0].event).toMatchObject({
      assetId: initial.id,
      location: { modelId: moved.modelId }
    });
    states = { 'sensor/17': { status: 'online', ts: stamp + 3 } };
    await expect.poll(async () => (await ledger()).incidents[0].event.active).toBe(false);
    const backup = join(dir, 'ops.json'),
      restored = join(dir, 'restored.db');
    await runBackup('create', backup, undefined, file);
    await runBackup('restore', backup, restored);
    const copy = new DatabaseSync(restored);
    try {
      expect(copy.prepare('SELECT claimedBy FROM incident_claims WHERE eventId=?').get(id)?.claimedBy).toBe(
        claim.claimedBy
      );
      expect(createTelemetryStore(copy).getEvent(id).active).toBe(false);
      expect(copy.prepare('SELECT COUNT(*) AS n FROM asset_changes').get()?.n).toBe(2);
    } finally {
      copy.close();
    }
  } finally {
    await browser.close();
    for (const client of clients) await client.dispose();
    await server?.close();
    gateway.closeAllConnections();
    await new Promise<void>(r => gateway.close(() => r()));
    for (const [k, v] of old) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test('实际 WebSocket 连接按序采集，迟到消息和重复包不能解除告警', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec(orderSchema);
  const service = createTelemetryStore(db);
  const sample = (state: Record<string, unknown>) => service.ingest({ id: 'unbound', state });
  expect(sample({ status: 'alarm', ts: Date.now() / 1000 + 3600 })).toMatchObject({ reason: 'stale' });
  expect(sample({ status: 'online', metrics: [] })).toMatchObject({ reason: 'invalid' });
  const gateway = createHttp();
  let clientSocket: import('node:stream').Duplex | undefined;
  gateway.on('upgrade', (req, socket) => {
    clientSocket = socket;
    const accept = createHash('sha1')
      .update(req.headers['sec-websocket-key'] + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ' +
        accept +
        '\r\n\r\n'
    );
    for (const [status, seq] of [
      ['alarm', 2],
      ['online', 1],
      ['online', 2],
      ['warning', 3]
    ]) {
      const body = Buffer.from(JSON.stringify({ kind: 'state', id: 'probe', state: { status, seq } }));
      socket.write(Buffer.concat([Buffer.from([0x81, body.length]), body]));
    }
  });
  await new Promise<void>(r => gateway.listen(0, '127.0.0.1', r));
  const collector = startTelemetryCollector(service, {
    TWIN_TELEMETRY_URL: 'ws://127.0.0.1:' + (gateway.address() as { port: number }).port
  });
  try {
    await expect.poll(() => collector.status().accepted).toBe(2);
    expect(collector.status().stale).toBe(2);
    expect(service.listEvents()).toHaveLength(1);
    expect(service.listEvents()[0]).toMatchObject({
      active: true,
      status: 'warning',
      highestSeverity: 'alarm'
    });
  } finally {
    collector.stop();
    clientSocket?.destroy();
    await new Promise<void>(r => gateway.close(() => r()));
    db.close();
  }
});

test('浏览器快照的时间和序号分别阻止设备状态和恢复证据倒退', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__twin?.engine));
  const result = await page.evaluate(() => {
    const s = window.__twin.store;
    s.bindSource({ kind: 'rest', start() {}, stop() {}, onEvent() {} });
    const id = 'A-F3-SE-1';
    const stamp = Math.floor(Date.now() / 1000);
    const a = s.setState(id, { status: 'alarm', ts: stamp });
    const b = s.setState(id, { status: 'online', ts: stamp - 60 });
    const future = s.setState(id, { status: 'online', ts: stamp + 86400 });
    const c = s.setState(id, { status: 'warning', seq: 10 });
    const d = s.setState(id, { status: 'online', seq: 9 });
    const e = s.setState(id, { status: 'online', seq: 11 });
    return [a, b, future, c, d, e, s.getState(id)?.status];
  });
  expect(result).toEqual([true, false, false, true, false, true, 'online']);
});

test('总览可搜索全部设备；导航只装配所选楼层并在返回时复用', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__twin?.engine));
  const loaded = () => page.evaluate(() => window.__twin.buildings.map(b => b.floors.filter(Boolean).length));
  expect(await loaded()).toEqual([0, 0, 0, 0]);
  expect(await page.evaluate(() => window.__twin.store.assets.size)).toBe(2117);
  await page.evaluate(() => window.__twin.showAssetDetail('C-F4-SE-1'));
  await expect(page.locator('#detail')).toBeVisible();
  expect(await loaded()).toEqual([0, 0, 1, 0]);
  await page.evaluate(() => window.__twin.showAssetDetail('A-F3-SE-1'));
  const uuid = await page.evaluate(() => window.__twin.buildings[0].floors[2].group.uuid);
  expect(await loaded()).toEqual([1, 0, 1, 0]);
  await page.evaluate(() => {
    window.__twin.goCampus();
    window.__twin.showAssetDetail('A-F3-SE-1');
  });
  expect(await page.evaluate(() => window.__twin.buildings[0].floors[2].group.uuid)).toBe(uuid);
});
