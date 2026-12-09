import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createServer, type ViteDevServer } from 'vite';
import { createServer as createGateway } from 'node:http';
import { openAccounts, manageAccount } from '../server/accounts.mjs';
import { orderSchema } from '../server/database.mjs';
import { createAssetRegistry } from '../server/assets.mjs';
import { createTelemetryStore } from '../server/telemetry.mjs';
import { runBackup } from '../server/backup.mjs';
import { handleInspections, initInspections } from '../server/inspections.mjs';
import { shiftSummary } from '../server/shift.mjs';

test('值班员从超时提醒定位、查看断采趋势、按计划点检并交班', async ({ page }) => {
  test.setTimeout(90000);
  const dir = await mkdtemp(join(tmpdir(), 'twin-duty-'));
  const file = join(dir, 'duty.sqlite');
  const gateway = createGateway((_req, res) => {
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify({ states: { S: { seq: 3, status: 'alarm', metrics: { 温度: 21.5 } } } }));
  });
  await new Promise<void>((resolve) => gateway.listen(0, '127.0.0.1', resolve));
  const settings = {
    TWIN_WORK_ORDERS_FILE: file,
    TWIN_BACKUP_ENABLED: 'false',
    TWIN_TELEMETRY_SOURCE: 'site',
    TWIN_TELEMETRY_URL: 'http://127.0.0.1:' + (gateway.address() as { port: number }).port,
    TWIN_TELEMETRY_POLL_MS: '100',
    TWIN_INCIDENT_ACK_MINUTES: '15'
  };
  const old = new Map(Object.keys(settings).map((k) => [k, process.env[k]]));
  Object.assign(process.env, settings);
  let server: ViteDevServer | undefined;
  try {
    const accounts = await openAccounts(file + '.accounts.sqlite');
    const password = await manageAccount(accounts, 'create', 'duty', 'operator');
    const readPassword = await manageAccount(accounts, 'create', 'reader', 'viewer');
    accounts.close();
    const db = new DatabaseSync(file);
    db.exec(orderSchema);
    const registry = createAssetRegistry(db);
    const asset = registry.create(
      {
        id: 'field-01',
        name: '环境试点',
        buildingId: 'A',
        floorIdx: 2,
        modelId: 'A-F3-SE-1',
        source: 'site',
        externalId: 'S'
      },
      'admin'
    );
    for (let i = 0; i < 25; i++)
      registry.create({ id: 'sample-' + i, name: '未绑定示例', buildingId: 'A', floorIdx: 2 }, 'admin');
    let clock = Date.now() - 3600000;
    const telemetry = createTelemetryStore(db, { registry, now: () => clock });
    telemetry.ingest(
      { id: 'S', state: { seq: 1, status: 'alarm', metrics: { 温度: 21, 湿度: 44, CO2: 500 } } },
      'site'
    );
    clock += 300000;
    telemetry.ingest({ id: 'S', state: { seq: 2, metrics: { 温度: 22 } } }, 'site');
    telemetry.ingest({ id: 'S', state: { seq: 1, metrics: { 温度: 99 } } }, 'site');
    registry.update(asset.id, { floorIdx: 3, modelId: 'A-F4-SE-1' }, 'admin');
    db.close();
    server = await createServer({ server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
    await server.listen();
    const addr = server.resolvedUrls!.local[0];
    const login = (name: string, password: string) =>
      page.request.post(addr + 'api/work-orders/session', { data: { name, password } });
    await login('duty', password);
    await page.route('**/twin-config.json', (route) => route.fulfill({ json: { mode: 'collector' } }));
    await page.goto(addr);
    await expect
      .poll(() => page.evaluate(() => window.__twin?.store.getState('A-F4-SE-1')?.metrics?.温度))
      .toBe(21.5);
    await page.locator('.incident-reminder').click();
    const incidents = page.locator('#workspace-pane-incidents');
    await expect(incidents.locator('[data-filter]')).toHaveValue('overdue');
    await expect(incidents).toContainText('已等待');
    await expect(incidents.locator('[data-detail]')).toContainText('A-F3-SE-1');
    await expect(incidents.locator('[data-detail]')).toContainText('A-F4-SE-1');
    await incidents.getByRole('button', { name: '定位设备' }).click();
    await expect(page.locator('#detail')).toContainText('A-F4-SE-1');
    await page.getByRole('button', { name: '返回共享事件' }).click();
    await expect(incidents.locator('[data-filter]')).toHaveValue('overdue');
    await incidents.getByRole('button', { name: '签收', exact: true }).click();
    await expect(incidents).toContainText('没有超时未签收事件');
    await page.locator('#workspace-tab-assets').click();
    const ledger = page.locator('#workspace-pane-assets');
    await ledger.getByLabel('楼栋', { exact: true }).fill('A');
    await ledger.getByLabel('楼层', { exact: true }).fill('3');
    await ledger.getByLabel('模型绑定').selectOption('unbound');
    await expect(ledger).toContainText('共 25 项');
    await ledger.getByRole('button', { name: '下一页' }).click();
    await expect(ledger.locator('li')).toHaveCount(5);
    await page.locator('#workspace-tab-acceptance').click();
    const acceptance = page.locator('#workspace-pane-acceptance');
    const manifest = 'field-01\tsite\tS\tA-F4-SE-1';
    const samples = (text: string) => page.request.post(addr + 'api/acceptance/preview',{data:{text}});
    const conflict = await (await samples('new-device\tsite\tS\tA-F4-SE-1')).json();
    expect(conflict.rows[0].issue).toContain('其他实物');
    const missing = await (await samples('new-device\tsite\tunused\tA-F3-SE-1')).json();
    expect(missing.rows[0].issue).toContain('登记');
    await acceptance.getByLabel('现场设备清单').fill(manifest + '\n' + manifest);
    await acceptance.getByRole('button',{name:'预览并核对清单'}).click();
    await expect(acceptance.locator('[data-preview] li').first()).toContainText('重复');
    await acceptance.getByLabel('现场设备清单').fill(manifest);
    await acceptance.getByRole('button',{name:'预览并核对清单'}).click();
    const confirm = acceptance.getByRole('button',{name:'位置已核对，确认验收'});
    await expect(confirm).toBeDisabled();
    await acceptance.getByRole('button',{name:'定位核对'}).click();
    await page.getByRole('button',{name:'返回现场验收'}).click();
    await confirm.click();
    await expect(acceptance.locator('[data-recent]')).toContainText('当前版本已验收');
    const evidence = {id:'field-01',source:'site',externalId:'S',modelId:'A-F4-SE-1',revision:2,locationConfirmed:true};
    const confirmRequest = (revision: number) => page.request.post(addr + 'api/acceptance/confirm',{data:{...evidence,revision}});
    expect((await confirmRequest(2)).ok()).toBe(true);
    expect((await confirmRequest(1)).status()).toBe(409);
    await page.locator('#workspace-tab-trends').click();
    const trends = page.locator('#workspace-pane-trends');
    await trends.getByLabel('环境传感器').selectOption('A-F4-SE-1');
    await expect(trends).toContainText('最低 21 / 最高 22');
    const line = await trends.locator('figure').first().locator('path[fill=none]').getAttribute('d');
    expect(line?.match(/M/g)).toHaveLength(3);
    expect(line).not.toContain('L');
    await expect(trends).toContainText('告警');
    await page.locator('#workspace-tab-inspections').click();
    const checks = page.locator('#workspace-pane-inspections');
    await checks.getByText('新建巡检计划', { exact: true }).click();
    await checks.getByLabel('计划名称').fill('一层消防日检');
    await checks.getByLabel('执行人或班组').fill('设施组');
    await checks.getByLabel('巡检楼层').selectOption('0');
    await checks.getByLabel('消防设备类型').selectOption('hydrant');
    await checks.getByRole('button', { name: '创建点检清单' }).click();
    await checks.getByRole('button', { name: '定位计划点位' }).click();
    await page.getByRole('button', { name: '返回巡检项' }).click();
    await checks.getByLabel('检查结果').selectOption('issue');
    await checks.getByLabel('检查说明、异常下一步或未检原因').fill('现场复核柜门');
    await checks.getByRole('button', { name: '提交点检结果' }).click();
    await checks.getByRole('button', { name: '查看异常工单' }).click();
    await expect(page.locator('#workspace-pane-orders')).toContainText('现场复核柜门');
    await page.getByRole('button', { name: '查看原巡检项' }).click();
    await expect(checks.getByRole('button', { name: '查看异常工单' })).toBeVisible();
    const get = async (path: string) => await (await page.request.get(addr + 'api/' + path)).json();
    const { plans } = await get('inspections'),
      plan = await get('inspections/' + plans[0].id);
    const item = plan.items.find((i) => i.orderId);
    const patch = (result: string, modelId = item.modelId) =>
      page.request.patch(addr + 'api/inspections/' + plan.id, {
        data: { modelId, result, note: '现场复核柜门', owner: '设施组' }
      });
    expect((await patch('issue')).ok()).toBe(true);
    expect((await patch('normal')).status()).toBe(409);
    expect(await get('work-orders')).toHaveLength(1);
    for (const [i, entry] of plan.items.filter((i) => !i.result).entries())
      expect((await patch(i === 0 ? 'skipped' : 'normal', entry.modelId)).ok()).toBe(true);
    const pending = await get('inspections/' + plan.id);
    expect(pending.skipped).toBe(1);
    expect(pending.done).toBe(pending.total - 1);
    expect(pending.finishedAt).toBeUndefined();
    const skipped = pending.items.find((i) => i.result === 'skipped');
    await page.locator('#workspace-tab-inspections').click();
    await checks.locator('[data-plan]').first().click();
    await checks.locator('[data-item]').selectOption(skipped.modelId);
    await expect(checks).toContainText('待补检 1');
    await checks.getByRole('button', {name:'提交补检结果'}).click();
    await expect(checks).toContainText('原未检记录');
    const finished = await get('inspections/' + plan.id);
    expect(finished.items.find((i) => i.modelId === skipped.modelId).skippedRecord.note).toBe('现场复核柜门');
    expect(finished.done).toBe(finished.total);
    expect(finished.finishedAt).toBeGreaterThan(0);
    await page.locator('#workspace-tab-shift').click();
    const summary = page.locator('#workspace-pane-shift');
    await expect(summary).toContainText('本班新增');
    await summary.locator('[data-order]').click();
    await expect(page.locator('#workspace-pane-orders')).toContainText(item.orderId);
    await login('reader', readPassword);
    expect((await confirmRequest(2)).status()).toBe(403);
    expect((await patch('issue')).status()).toBe(403);
    await page.locator('#workspace-tab-inspections').click();
    await expect(checks).toContainText('已完成');
    await expect(checks.getByText('新建巡检计划', { exact: true })).toHaveCount(0);
    await runBackup('create', join(dir, 'save.json'), undefined, file);
    await runBackup('restore', join(dir, 'save.json'), join(dir, 'restored.sqlite'));
    const restored = new DatabaseSync(join(dir, 'restored.sqlite'));
    expect(restored.prepare('SELECT count(*) AS n FROM sensor_minutes').get().n).toBe(3);
    expect(JSON.parse(restored.prepare('SELECT data FROM inspections').get().data).finishedAt).toBe(
      finished.finishedAt
    );
    expect(restored.prepare('SELECT actor,revision FROM device_acceptance').all()).toEqual([{actor:'duty',revision:2}]);
    restored.close();
  } finally {
    await server?.close();
    await new Promise<void>((resolve) => gateway.close(() => resolve()));
    for (const [k, v] of old) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test('历史班次按交班时刻还原结案前状态，保留前班未处理异常', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(orderSchema);
    createTelemetryStore(db, { now: () => 1000 }).ingest({ id: 'device', state: { status: 'alarm' } });
    const history = [
      { atMs: 900, status: 'open', owner: '一班', note: '核对' },
      { atMs: 1500, status: 'review', owner: '二班', note: '请复核' },
      { atMs: 3000, status: 'closed', owner: '二班', note: '已结案' }
    ];
    db.prepare('INSERT INTO orders VALUES(?,?,?)').run(
      'o',
      'e',
      JSON.stringify({ id: 'o', title: '巡检异常', history, status: 'closed', updatedAtMs: 3000 })
    );
    const q = (start: number, end: number) =>
      shiftSummary(db, new URLSearchParams({ start: String(start), end: String(end) }));
    expect(q(1100, 2000).orders[0]).toMatchObject({ at: 900, status: 'review', note: '请复核' });
    const event = q(1100, 2000).incidents[0];
    db.prepare('INSERT INTO incident_claims VALUES(?,?,?,?)').run(event.id, 'duty', 2000, '');
    expect(q(1100, 2000).incidents).toHaveLength(1);
    expect(q(2000, 4000)).toMatchObject({ orders: [], incidents: [], claimed: [{id:event.id,owner:'duty'}] });
    db.prepare('UPDATE orders SET eventKey=? WHERE id=?').run('incident:' + event.id, 'o');
    expect(q(2000, 2500)).toMatchObject({claimed:[],incidents:[],orders:[{id:'o'}]});
    db.prepare("UPDATE telemetry_events SET data=json_set(data,'$.resolvedAtMs',3200)").run();
    expect(q(2000, 4000)).toMatchObject({claimed:[],incidents:[],orders:[]});
  } finally {
    db.close();
  }
});

test('旧计划未检点位重新进入补检，异常补检重试仅派一单', () => {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(orderSchema);
    initInspections(db);
    const original = { modelId:'A-F1-H1', name:'消防栓', location:'一层', result:'skipped',
      actor:'first', note:'房间上锁', owner:'', at:100 };
    db.prepare('INSERT INTO inspections VALUES (?,?)').run('old', JSON.stringify({
      id:'old', total:1, done:1, finishedAt:100, items:[original]
    }));
    initInspections(db);
    const read = () => JSON.parse(db.prepare("SELECT data FROM inspections WHERE id='old'").get().data);
    expect(read()).toMatchObject({done:0,skipped:1,issues:0});
    expect(read().finishedAt).toBeUndefined();
    const record = (note: string) => handleInspections({db, user:{name:'next',role:'operator'},
      req:{method:'PATCH'},res:{end(){}},path:'/api/inspections/old',
      body:{modelId:original.modelId,recheck:true,result:'issue',owner:'维修组',note}});
    record('测试发现漏水');
    record('测试发现漏水');
    expect(() => record('不同结论')).toThrow('已记录');
    expect(read()).toMatchObject({done:1,skipped:0,issues:1,
      items:[{result:'issue',actor:'next',skippedRecord:{actor:'first',at:100,note:'房间上锁'}}]});
    expect(db.prepare('SELECT count(*) AS n FROM orders').get().n).toBe(1);
  } finally { db.close(); }
});
