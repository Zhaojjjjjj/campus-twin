import { test, expect, type Page } from '@playwright/test';
import { createServer, type ViteDevServer } from 'vite';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openAccounts, manageAccount } from '../server/accounts.mjs';
import { runScheduledBackup, backupPolicy } from '../server/scheduled-backup.mjs';
import { recordBackupStatus } from '../server/backup-status.mjs';
import { runBackup } from '../server/backup.mjs';
import { readFile, writeFile, stat } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';

const passwords: Record<string, string> = {};
async function loginPage(page: Page, name: string) {
  await page.getByLabel('工单账号').fill(name);
  await page.getByLabel('密码', { exact: true }).fill(passwords[name]);
  await page.getByRole('button', { name: '登录', exact: true }).click();
}

let server: ViteDevServer, url: string, dir: string;
test.beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'campus-orders-test-'));
  process.env.TWIN_WORK_ORDERS_FILE = join(dir, 'orders.sqlite');
  const accounts = await openAccounts(process.env.TWIN_WORK_ORDERS_FILE + '.accounts.sqlite');
  try {
    for (const role of ['operator', 'admin', 'viewer']) passwords[role] = await manageAccount(accounts, 'create', role, role);
  } finally { accounts.close(); }
  server = await createServer({ server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
  await server.listen();
  url = server.resolvedUrls!.local[0];
});
test.afterAll(async () => {
  await server?.close();
  if (dir) await rm(dir, { recursive: true, force: true });
});
async function openWorkspace(page: Page) {
  await page.goto(url);
  await page.waitForFunction(() => Boolean(window.__twin?.engine));
  // The existing keyboard shortcut opens the workspace even with the mobile sidebar collapsed.
  await page.keyboard.press('/');
  await expect(page.locator('#workspace-dialog')).toBeVisible();
}
test('派单、跨浏览器交班、复核结案与位置分享', async ({ page, browser }) => {
  test.setTimeout(90000);
  await openWorkspace(page);
  await page.getByRole('button', { name: '会话事件', exact: true }).click();
  await page.getByRole('button', { name: '模拟传感器离线 / 恢复' }).click();
  const row = page.locator('[data-event-id]').filter({ hasText: 'A-F3-SE-1' });
  await row.getByRole('button', { name: '派单' }).click();
  await loginPage(page, 'operator');
  await page.getByLabel('负责人或班组').fill('白班');
  await page.getByLabel('处理说明与下一步').fill('核对三层传感器接线');
  await page.getByRole('button', { name: '确认派单' }).click();
  await expect(page.getByText('工单已登记')).toBeVisible();
  await page.getByRole('button', { name: '会话事件', exact: true }).click();
  await page.getByRole('button', { name: '模拟传感器离线 / 恢复' }).click();
  const ordersUrl = new URL('api/work-orders', url).href;
  await expect.poll(async () => (await (await page.request.get(ordersUrl)).json())[0].recoveredAtMs).toBeGreaterThan(0);
  await page.close();

  const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, reducedMotion: 'reduce' });
  try {
    const receiver = await mobile.newPage();
    await openWorkspace(receiver);
    const tab = receiver.getByRole('button', { name: '交接台账', exact: true });
    await tab.click();
    await loginPage(receiver, 'admin');
    const ticket = receiver.locator('button[data-order]').first();
    await ticket.click();
    await expect(receiver.locator('.order-history')).toContainText('核对三层传感器接线');
    await receiver.getByLabel('负责人或班组').fill('夜班');
    await receiver.getByLabel('处理状态').selectOption('review');
    await receiver.getByLabel('处理说明与下一步').fill('网关恢复，待复核');
    await receiver.getByRole('button', { name: '保存交接记录' }).click();
    await ticket.click();
    await expect(receiver.locator('.order-history')).toContainText('夜班');
    await receiver.getByRole('button', { name: '定位设备', exact: true }).click();
    await expect(receiver.locator('#detail')).toBeVisible();
    await receiver.getByRole('button', { name: '返回当前工单' }).click();
    await expect(receiver.locator('.order-history')).toContainText('网关恢复');
    await receiver.getByRole('button', { name: '定位设备', exact: true }).click();
    await receiver.getByRole('button', { name: '分享位置' }).click();
    await expect(receiver.getByLabel('当前视图链接')).toHaveValue(/A-F3-SE-1/);
    await tab.click(); await ticket.click();
    await receiver.getByLabel('处理状态').selectOption('closed');
    await receiver.getByLabel('处理说明与下一步').fill('现场复核完成');
    await receiver.getByRole('button', { name: '保存交接记录' }).click();
    await expect(receiver.getByText('已保存交接记录')).toBeVisible();
    await expect(ticket).toHaveCount(0);
    await receiver.getByLabel('工单状态', { exact: true }).selectOption('closed');
    await ticket.click();
    await expect(receiver.locator('.order-history')).toContainText('现场复核完成');
    await expect(receiver.locator('.order-history')).toContainText('操作人 operator');
    await expect(receiver.locator('.order-history')).toContainText('操作人 admin');
    const download = receiver.waitForEvent('download');
    await receiver.getByRole('link', { name: '下载工单备份' }).click();
    expect((await download).suggestedFilename()).toMatch(/^work-orders-.*\.json$/);
    await receiver.getByRole('button', { name: '退出登录' }).click();
    await expect(receiver.getByLabel('工单账号')).toBeVisible();
    await expect(receiver.getByRole('button', { name: '保存交接记录' })).toHaveCount(0);
    await receiver.getByRole('button', { name: '接入核对' }).click();
    await receiver.getByLabel('设备对照表').fill('sensor-1\tA-F3-SE-1\n\nsensor-2\tunknown');
    await receiver.getByRole('button', { name: '核对设备清单' }).click();
    await expect(receiver.getByText('共 2 行，编号匹配 1 行，待核对 1 行')).toBeVisible();
    await receiver.getByLabel('只看待核对行').check();
    const checklist = receiver.locator('[data-workspace-pane=mapping] li');
    await expect(checklist).toHaveCount(1);
    await expect(checklist.first()).toContainText('第 3 行 · sensor-2');

  } finally { await mobile.close(); }
});

test('重复派单和并发更新保持台账一致', async ({ request }) => {
  const endpoint = new URL('api/work-orders', url).href;
  expect((await request.post(endpoint + '/session', { data: { name: 'operator', password: passwords.operator } })).status()).toBe(200);
  const data = { assetId: 'A-F3-L1', owner: '值班室', title: '灯具异常', note: '现场核查',
    startedAtMs: Date.now(), eventKey: 'lamp-test', source: 'mock' };
  const created = await Promise.all([request.post(endpoint, { data }), request.post(endpoint, { data })]);
  expect(created.map(r => r.status()).sort()).toEqual([200, 201]);
  const order = await created[0].json();
  const edit = { owner: '维修组', note: '已到场', revision: 1, status: 'review' };
  const responses = await Promise.all([request.patch(endpoint + '/' + order.id, { data: edit }), request.patch(endpoint + '/' + order.id, { data: edit })]);
  expect(responses.map(r => r.status()).sort()).toEqual([200, 409]);
  const records = await (await request.get(endpoint)).json();
  expect(records.find((record: {id: string}) => record.id === order.id).history).toHaveLength(2);
});

test('账号权限、会话撤销和旧记录备份恢复', async ({ request }) => {
  const api = new URL('api/work-orders', url).href;
  const login = (name: string) => request.post(api + '/session', { data: { name, password: passwords[name] } });
  expect((await request.get(api)).status()).toBe(401);
  expect((await request.get(api + '/backup')).status()).toBe(401);
  expect((await request.get(api + '/backup-status')).status()).toBe(401);
  expect((await request.post(api + '/backup-retry', { data: { failureKey: 'test' } })).status()).toBe(401);
  expect((await login('viewer')).status()).toBe(200);
  expect((await request.get(api)).status()).toBe(200);
  expect((await request.post(api, { data: {} })).status()).toBe(403);
  expect((await request.patch(api + '/any-id', { data: { recoveredAtMs: 1 } })).status()).toBe(403);
  expect((await request.get(api + '/backup')).status()).toBe(403);
  expect((await request.get(api + '/backup-status')).status()).toBe(403);
  expect((await request.post(api + '/backup-retry', { data: { failureKey: 'test' } })).status()).toBe(403);
  expect((await login('operator')).status()).toBe(200);
  expect((await request.patch(api + '/any-id', { data: { status: 'closed' } })).status()).toBe(403);
  expect((await request.get(api + '/backup')).status()).toBe(403);
  expect((await request.get(api + '/backup-status')).status()).toBe(403);
  expect((await request.post(api + '/backup-retry', { data: { failureKey: 'test' } })).status()).toBe(403);

  for (const role of ['operator', 'viewer', null]) {
    if (role) await login(role); else await request.delete(api + '/session');
    for (const suffix of ['', '?format=csv']) {
      expect((await request.get(api + '/backup-history' + suffix)).status()).toBe(role ? 403 : 401);
    }
  }
  await login('operator');
  const file = process.env.TWIN_WORK_ORDERS_FILE!;
  const accounts = await openAccounts(file + '.accounts.sqlite');
  try { passwords.operator = await manageAccount(accounts, 'reset', 'operator', 'viewer'); }
  finally { accounts.close(); }
  expect((await request.get(api)).status()).toBe(401);
  await login('admin');
  const legacy = { id: 'legacy', assetId: 'old-asset', title: '历史工单', eventKey: 'old-event', owner: '白班', source: 'mock',
    status: 'open', startedAtMs: 1, updatedAtMs: 2, recoveredAtMs: null, revision: 1, history: [{ atMs: 2, owner: '白班', status: 'open', note: '待交接' }] };
  const db = new DatabaseSync(file);
  try { db.prepare('INSERT INTO orders VALUES (?,?,?)').run(legacy.id, legacy.eventKey, JSON.stringify(legacy)); }
  finally { db.close(); }
  const saved = join(dir, 'orders.json'), restored = join(dir, 'restored.sqlite');
  const exported = await (await request.get(api + '/backup')).json();
  expect(Object.keys(exported).sort()).toEqual(['createdAt','format','orders','sha256','version']);
  await writeFile(saved, JSON.stringify(exported));
  await runBackup('restore', saved, restored);
  const copy = new DatabaseSync(restored, { readOnly: true });
  try {
    expect(copy.prepare("SELECT name FROM sqlite_master WHERE type='table'").all()).toEqual([{name:'orders'}]);
    expect(copy.prepare('SELECT data FROM orders ORDER BY rowid').all().map(row => JSON.parse(String(row.data)))).toEqual(exported.orders);
    expect(exported.orders).toContainEqual(legacy);
  } finally { copy.close(); }
  await expect(runBackup('restore', saved, restored)).rejects.toThrow();
  await runBackup('create', join(dir,'second.json'), undefined, restored);
  expect(JSON.parse(await readFile(join(dir,'second.json'),'utf8')).sha256).toBe(exported.sha256);
  exported.orders[0].owner = '损坏内容';
  await writeFile(saved, JSON.stringify(exported));
  const brokenTarget = join(dir,'broken.sqlite');
  await expect(runBackup('restore', saved, brokenTarget)).rejects.toThrow('校验和');
  await expect(stat(brokenTarget)).rejects.toMatchObject({code:'ENOENT'});
  await request.delete(api + '/session');
  expect((await request.get(api)).status()).toBe(401);
});

test('管理员台账显示实际快照时间，提醒备份失败并在恢复后清除提醒', async ({ page }) => {
  await openWorkspace(page);
  await page.clock.install();
  await page.getByRole('button', { name: '交接台账', exact: true }).click();
  await loginPage(page, 'admin');
  const panel = page.getByRole('region', { name: '自动备份状态' });
  await expect(panel).toBeVisible();

  const source = process.env.TWIN_WORK_ORDERS_FILE!;
  const config = backupPolicy({ TWIN_BACKUP_DIR: join(dir, 'status-test') });
  const backup = await runScheduledBackup(source, config);
  const timestamp = Date.parse(JSON.parse(await readFile(backup.path, 'utf8')).createdAt);
  const endpoint = new URL('api/work-orders/backup-status', url).href;
  const summary = async () => (await (await page.request.get(endpoint)).json()).last;
  expect(await summary()).toMatchObject({ result: 'created', snapshotAt: timestamp });

  const blockedDirectory = join(dir, 'file-instead-of-backup-directory');
  await writeFile(blockedDirectory, 'test');
  await expect(runScheduledBackup(source, { ...config, directory: blockedDirectory })).rejects.toThrow();
  expect(await summary()).toMatchObject({ result: 'failed', snapshotAt: timestamp });
  const ledgerUrl = (target: URL) => target.pathname === '/api/work-orders' && target.searchParams.get('view') === 'summary';
  await page.route(ledgerUrl, route => route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"台账暂不可用"}' }));
  await page.getByRole('button', { name: '刷新台账' }).click();
  await expect(page.getByText('台账暂不可用')).toBeVisible();
  await page.unroute(ledgerUrl);
  await expect(panel.getByRole('alert')).toContainText('最近一次自动备份失败');
  await expect(panel.locator('[data-outcome]')).toHaveText('备份失败');
  await expect(panel.locator('[data-snapshot]')).toHaveText(await page.evaluate(ms => new Date(ms).toLocaleString('zh-CN', { hour12: false }), timestamp));

  await runScheduledBackup(source, config);
  expect(await summary()).toMatchObject({ result: 'existing', snapshotAt: timestamp, problem: null });
  await page.clock.fastForward(60_001);
  await expect(panel.locator('[data-outcome]')).toHaveText('已有快照校验通过');
  await expect(panel.getByRole('alert')).toHaveCount(0);
  await page.getByRole('button', { name: '退出登录' }).click();
  await loginPage(page, 'viewer');
  await expect(page.getByText('viewer · 只读')).toBeVisible();
  await expect(panel).toHaveCount(0);
});

test('管理员重试真实备份，并从历史追踪连续失败、恢复与重复请求', async ({ page }) => {
  const previous = { ...process.env };
  const source = process.env.TWIN_WORK_ORDERS_FILE!;
  const folder = join(dir, 'retry-target');
  const api = new URL('api/work-orders', url).href;
  try {
    Object.assign(process.env, { TWIN_BACKUP_ENABLED: 'true', TWIN_BACKUP_DIR: folder });
    await openWorkspace(page);
    await page.getByRole('button', { name: '交接台账', exact: true }).click();
    await loginPage(page, 'admin');
    const panel = page.getByRole('region', { name: '自动备份状态' });
    await expect(panel).toBeVisible();
    await writeFile(folder, 'blocked');
    await expect(runScheduledBackup(source, backupPolicy())).rejects.toThrow();
    await page.getByRole('button', { name: '刷新台账' }).click();
    await panel.getByText('备份历史', { exact: true }).click();
    const rows = panel.getByRole('list', { name: '备份执行记录' }).getByRole('listitem');
    await expect(rows.first()).toContainText('备份失败');
    const retry = panel.getByRole('button', { name: '重试备份' });
    await retry.click();
    await expect(rows.first()).toContainText('手动重试 · admin');
    await expect(rows.first()).toContainText('备份失败');
    await expect(panel.getByRole('alert')).toBeVisible();
    const status = async () => (await (await page.request.get(api + '/backup-status')).json());
    const last = (await status()).last;

    process.env.TWIN_BACKUP_ENABLED = 'false';
    const submit = () => page.request.post(api + '/backup-retry', { data: { failureKey: last.failureKey } });
    expect((await submit()).status()).toBe(409);
    process.env.TWIN_BACKUP_ENABLED = 'true';
    await rm(folder);
    const [a,b] = await Promise.all([submit(), submit()]);
    expect([a.status(),b.status()].sort()).toEqual([200,409]);
    expect((await submit()).status()).toBe(409);
    await page.getByRole('button', { name: '刷新台账' }).click();
    await expect(panel.locator('[data-outcome]')).toHaveText('备份成功');
    await expect(retry).toHaveCount(0);
    await panel.getByText('备份历史', { exact: true }).click();
    await expect(rows.first()).toContainText('备份成功');
    await expect(rows.first()).toContainText('手动重试 · admin');
    await expect(rows.nth(1)).toContainText('备份失败');
  } finally {
    for (const key of ['TWIN_BACKUP_ENABLED','TWIN_BACKUP_DIR']) {
      if (previous[key] === undefined) delete process.env[key]; else process.env[key] = previous[key];
    }
  }
});

async function seedHistory(entries: { checkedAt: number; result: string; problem: string | null; actor: string | null }[]) {
  const file = process.env.TWIN_WORK_ORDERS_FILE!;
  await recordBackupStatus(file, 'created');
  const db = new DatabaseSync(file + '.backup-status.sqlite');
  try {
    db.exec('BEGIN; DELETE FROM attempts; DELETE FROM latest;');
    const add = db.prepare('INSERT INTO attempts(result,checkedAt,snapshotAt,problem,origin,actor) VALUES(?,?,NULL,?,?,?)');
    for (const row of [...entries].reverse()) add.run(row.result, row.checkedAt, row.problem, row.actor ? 'retry' : 'task', row.actor);
    const head = entries[0];
    db.prepare('INSERT INTO latest VALUES(1,?,?,NULL,?)').run(head.result, head.checkedAt, head.problem);
    db.exec('COMMIT');
  } finally { db.close(); }
}

test.describe('备份历史筛选与导出', () => {
  test.use({ timezoneId: 'America/New_York', viewport: { width: 390, height: 844 } });
  test('按本地日期和执行结果组合筛选，下载与列表一致的 CSV', async ({ page }) => {
    const note = '检查目录，包含 "引号",\n第二行';
    const entries = [
      ['2026-11-02T05:00:00Z', 'failed', '次日'],
      ['2026-11-02T04:59:59.999Z', 'failed', note],
      ['2026-11-01T12:00:00Z', 'existing', null],
      ['2026-11-01T04:00:00Z', 'created', null],
      ['2026-11-01T03:59:59.999Z', 'failed', '前日']
    ].map(([time, result, problem]) => ({ checkedAt: Date.parse(time!), result, problem, snapshotAt: null, origin: 'retry', actor: '=operator' }));
    await seedHistory(entries);
    await openWorkspace(page);
    await page.clock.install();
    await page.getByRole('button', { name: '交接台账', exact: true }).click();
    await loginPage(page, 'admin');
    const panel = page.getByRole('region', { name: '自动备份状态' });
    const expand = panel.getByText('备份历史', { exact: true });
    await expand.click();
    const rows = panel.getByRole('listitem');
    const from = panel.getByLabel('检查开始日期'), end = panel.getByLabel('检查结束日期');
    const result = panel.getByLabel('执行结果', {exact:true});
    const button = panel.getByRole('button', { name: '导出筛选结果（CSV）' });
    await expect(rows).toHaveCount(5);
    await from.fill('2026-11-01');
    await expect(rows).toHaveCount(4);
    await end.fill('2026-11-01');
    await expect(rows).toHaveCount(3);
    await result.selectOption('failed');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('第二行');
    await page.clock.fastForward(60_001);
    await expect(panel.getByText('匹配 1 条，共 5 条')).toBeVisible();
    await page.getByRole('button', { name: '刷新台账' }).click();
    await expand.click();
    await expect(from).toHaveValue('2026-11-01');
    await expect(rows).toHaveCount(1);
    const download = page.waitForEvent('download');
    await button.click();
    const file = await download;
    const csv = await readFile((await file.path())!, 'utf8');
    expect(file.suggestedFilename()).toMatch(/\.csv$/);
    expect(csv.charCodeAt(0)).toBe(0xfeff);
    const displayTime = await rows.first().locator('time').innerText();
    expect(csv.slice(1)).toBe([
      '"检查时间（本地）","执行结果","快照时间（本地）","执行来源","操作人","失败原因"',
      `"${displayTime}","备份失败","","手动重试","'=operator","检查目录，包含 ""引号"",\n第二行"`,
      ''
    ].join('\r\n'));
    await end.fill('2026-10-31');
    await expect(panel.getByText(/请填写有效的日期范围/)).toBeVisible();
    await expect(button).toBeDisabled();
    await from.fill('');
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('前日');
    await end.fill('2026-10-30');
    await expect(rows).toHaveCount(0);
    await expect(button).toBeDisabled();
    await panel.getByRole('button', { name: '清除筛选' }).click();
    await expect(rows).toHaveCount(5);
    await expect(button).toBeEnabled();
    expect(await panel.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath('backup-history-filter-mobile.png') });
    await page.request.delete(new URL('api/work-orders/session', url).href);
    await button.click();
    await expect(page.getByLabel('工单账号')).toBeVisible();
    await expect(button).toHaveCount(0);
  });
});

test('翻页和跨批次导出完整匹配记录，新备份不移动已打开的历史页', async ({ page }) => {
  const count = 613;
  const entries = Array.from({length: count}, (_, n) => ({ checkedAt: Date.UTC(2026, 11, 1),
    result: n % 2 ? 'created' : 'failed', problem: n % 2 ? null : '失败编号-' + n, actor: null }));
  await seedHistory(entries);
  await openWorkspace(page);
  await page.getByRole('button', { name: '交接台账', exact: true }).click();
  await loginPage(page, 'admin');
  const panel = page.getByRole('region', { name: '自动备份状态' });
  await panel.getByText('备份历史', {exact: true}).click();
  await panel.getByLabel('执行结果', {exact: true}).selectOption('failed');
  await expect(panel.getByText('匹配 307 条，共 613 条')).toBeVisible();
  const rows = panel.getByRole('listitem');
  await expect(rows).toHaveCount(20);
  await expect(rows.first()).toContainText('失败编号-0');
  const next = panel.getByRole('button', {name:'下一页'});
  for (const n of [40, 80]) {
    await next.click();
    await expect(rows.first()).toContainText('失败编号-' + n);
  }
  await recordBackupStatus(process.env.TWIN_WORK_ORDERS_FILE!, 'failed', null, '稍后写入');
  await panel.getByRole('button', {name:'上一页'}).click();
  await expect(rows.first()).toContainText('失败编号-40');
  const file = page.waitForEvent('download');
  await panel.getByRole('button', {name:'导出筛选结果（CSV）'}).click();
  const csv = await readFile((await (await file).path())!, 'utf8');
  const reasons = Array.from(csv.matchAll(/失败编号-(\d+)/g), match => Number(match[1]));
  expect(reasons).toEqual(entries.flatMap((row, i) => row.result === 'failed' ? [i] : []));
  expect(csv).not.toContain('稍后写入');
  const api = new URL('api/work-orders/backup-history', url).href;
  const latest = await (await page.request.get(api + '?result=failed&page=9999')).json();
  expect(latest).toMatchObject({page:16, total:614, matched:308});
  expect(latest.history.at(-1).problem).toBe('失败编号-612');
  for (const invalid of ['result=bad','from=5&until=4','pageSize=0','page=-1','snapshot=x','format=csv&tz=invalid']) {
    expect((await page.request.get(api + '?' + invalid)).status()).toBe(400);
  }
});

test('工单查询覆盖全部页并可按编号、负责人和设备定位记录', async ({ page }) => {
  const api = new URL('api/work-orders', url).href;
  expect((await page.request.post(api + '/session', { data: { name:'admin', password:passwords.admin } })).status()).toBe(200);
  const tickets = [];
  for (let i = 0; i < 23; i++) {
    const response = await page.request.post(api, { data: { title:'专线巡检', eventKey:'lookup-' + i,
      startedAtMs:Date.now(), source:'mock', owner:'检修班', assetId:'LOOKUP-' + i, note:'待处理' } });
    expect(response.status()).toBe(201);
    tickets.push(await response.json());
  }
  await page.request.delete(api + '/session');
  await openWorkspace(page);
  await page.getByRole('button', { name:'交接台账', exact:true }).click();
  await loginPage(page, 'viewer');
  const search = page.getByLabel('搜索工单');
  await search.fill('检修班 专线巡检');
  const pane = page.locator('[data-workspace-pane=orders]');
  const nav = pane.getByRole('navigation', {name:'工单分页'});
  await expect(pane.getByText('共 23 张工单')).toBeVisible();
  await expect(pane.locator('.order-row')).toHaveCount(20);
  await nav.getByRole('button', {name:'下一页'}).click();
  await expect(pane.locator('.order-row')).toHaveCount(3);
  await expect(nav.getByRole('button', {name:'下一页'})).toBeDisabled();
  await search.fill(tickets[22].id);
  await expect(pane.locator('.order-row')).toHaveCount(1);
  await expect(pane.locator('.order-row')).toContainText('LOOKUP-22');
  await search.fill('检修班 lookup-21');
  await pane.getByRole('button', {name:'专线巡检'}).click();
  await expect(pane.getByText('工单编号 ' + tickets[21].id)).toBeVisible();
});

test('工单状态与搜索组合筛选，从第二页导出全部匹配摘要', async ({ page }) => {
  const api = new URL('api/work-orders', url).href;
  expect((await page.request.post(api + '/session', { data: { name: 'admin', password: passwords.admin } })).ok()).toBe(true);
  const reviewIds: string[] = [];
  const owner = '导出验收班', note = '=巡检,"第一行"\n第二行';
  for (let i = 0; i < 25; i++) {
    const status = i === 0 ? 'open' : i === 1 ? 'closed' : 'review';
    const title = i === 2 ? '巡检' : '维保';
    const response = await page.request.post(api, { data: {
      title, eventKey: 'export-' + i, assetId: 'export-' + i, startedAtMs: Date.now(), source: 'mock', owner, note
    } });
    expect(response.status()).toBe(201);
    const { id, revision } = await response.json();
    if (status !== 'open') {
      const review = await page.request.patch(api + '/' + id, { data: { revision, status: 'review', owner, note } });
      expect(review.ok()).toBe(true);
      if (status === 'closed') {
        expect((await page.request.patch(api + '/' + id, { data: { revision: (await review.json()).revision, status, owner, note } })).ok()).toBe(true);
      } else if (title === '维保') reviewIds.unshift(id);
    }
  }
  await page.request.delete(api + '/session');
  await openWorkspace(page);
  await page.getByRole('button', { name: '交接台账', exact: true }).click();
  await loginPage(page, 'viewer');
  const pane = page.locator('[data-workspace-pane=orders]');
  const search = pane.getByLabel('搜索工单');
  const status = pane.getByLabel('工单状态', { exact: true });
  const download = pane.getByRole('button', { name: '导出工单（CSV）' });
  await search.fill(owner + ' 维保');
  await expect(status).toHaveValue('active');
  for (const [filter, count] of [['active', 23], ['all', 24], ['open', 1], ['closed', 1], ['review', 22]] as const) {
    await status.selectOption(filter);
    await expect(pane.getByText(`共 ${count} 张工单`)).toBeVisible();
  }
  const nav = pane.getByRole('navigation', { name: '工单分页' });
  await nav.getByRole('button', { name: '下一页' }).click();
  await expect(pane.locator('.order-row')).toHaveCount(2);
  const pending = page.waitForEvent('download');
  await download.click();
  const file = await pending;
  expect(file.suggestedFilename()).toMatch(/^工单台账-.*\.csv$/);
  const csv = await readFile((await file.path())!, 'utf8');
  expect(csv.startsWith('\uFEFF"工单编号"')).toBe(true);
  expect([...csv.matchAll(/^"([0-9a-f-]{36})",/gm)].map(match => match[1])).toEqual(reviewIds);
  expect(csv.match(/"待复核"/g)).toHaveLength(22);
  expect(csv).toContain(`"'=巡检,""第一行""\n第二行"`);
  await expect(nav.getByText('第 2 / 2 页')).toBeVisible();
  await status.selectOption('all');
  await expect(nav.getByText('第 1 / 2 页')).toBeVisible();
  await search.fill('没有此工单-does-not-exist');
  await expect(download).toBeDisabled();
  await search.fill(owner);
  await page.request.delete(api + '/session');
  const downloads: string[] = [];
  page.on('download', event => downloads.push(event.suggestedFilename()));
  await download.click();
  await expect(page.getByLabel('工单账号')).toBeVisible();
  expect(downloads).toEqual([]);
});

test.describe('工单日期范围', () => {
  test.use({ timezoneId: 'America/New_York', viewport: { width: 390, height: 844 } });

  test('按异常发生的本地日期组合筛选，并从第二页导出相同工单', async ({ page }) => {
    const api = new URL('api/work-orders', url).href;
    expect((await page.request.post(api + '/session', { data: { name: 'admin', password: passwords.admin } })).ok()).toBe(true);
    // New York's November 1 lasts 25 hours. Include both midnights' adjacent milliseconds.
    const start = Date.parse('2026-11-01T04:00:00Z'), until = Date.parse('2026-11-02T05:00:00Z');
    const owner = '日期验收班';
    const times = [start - 1, ...Array.from({ length: 20 }, (_, i) => start + i * 3600000), until - 1, until];
    const expectedIds: string[] = [];
    for (const [index, time] of [...times, start, start].entries()) {
      const title = index === times.length ? '额外巡检' : '定期巡检';
      const body = { title, owner, source: 'mock', eventKey: 'dates-' + index, assetId: 'dates-' + index,
        startedAtMs: time, note: '核对日期' };
      const response = await page.request.post(api, { data: body });
      expect(response.status()).toBe(201);
      const { id, revision } = await response.json();
      if (index === times.length + 1) {
        expect((await page.request.patch(api + '/' + id, { data: { revision, status: 'review', owner, note: '待复核' } })).ok()).toBe(true);
      } else if (index > 0 && index < times.length - 1) expectedIds.unshift(id);
    }
    await page.request.delete(api + '/session');
    await openWorkspace(page);
    await page.getByRole('button', { name: '交接台账', exact: true }).click();
    await loginPage(page, 'viewer');
    const pane = page.locator('[data-workspace-pane=orders]');
    const from = pane.getByLabel('异常发生开始日期'), through = pane.getByLabel('异常发生结束日期');
    const nav = pane.getByRole('navigation', { name: '工单分页' });
    const download = pane.getByRole('button', { name: '导出工单（CSV）' });
    await pane.getByLabel('搜索工单').fill(owner + ' 定期巡检');
    await pane.getByLabel('工单状态', { exact: true }).selectOption('open');
    await expect(pane.getByRole('status')).toHaveText('共 23 张工单');
    await expect(from).toBeEnabled();
    await from.fill('2026-11-01');
    await expect(pane.getByRole('status')).toHaveText('共 22 张工单');
    await nav.getByRole('button', { name: '下一页' }).click();
    await through.fill('2026-11-01');
    await expect(nav.getByText('第 1 / 2 页')).toBeVisible();
    await expect(pane.getByRole('status')).toHaveText('共 21 张工单');
    const ticketButtons = pane.locator('button[data-order]');
    expect(await ticketButtons.evaluateAll(buttons => buttons.map(button => button.getAttribute('data-order')))).toEqual(expectedIds.slice(0, 20));
    await nav.getByRole('button', { name: '下一页' }).click();
    await expect(ticketButtons).toHaveCount(1);
    await expect(ticketButtons).toHaveAttribute('data-order', expectedIds[20]);
    await pane.getByRole('button', { name: '刷新台账' }).click();
    await expect(nav.getByText('第 2 / 2 页')).toBeVisible();
    await expect(from).toHaveValue('2026-11-01');
    await expect(through).toHaveValue('2026-11-01');
    expect(await pane.evaluate(element => element.scrollWidth <= element.clientWidth)).toBe(true);
    await page.screenshot({ path: test.info().outputPath('order-date-range-mobile.png') });
    const pending = page.waitForEvent('download');
    await download.click();
    const csv = await readFile((await (await pending).path())!, 'utf8');
    expect([...csv.matchAll(/^"([0-9a-f-]{36})",/gm)].map(match => match[1])).toEqual(expectedIds);
    await from.fill('2026-11-02');
    await expect(pane.getByRole('status')).toContainText('开始日期须早于或等于结束日期');
    await expect(pane.locator('.order-row')).toHaveCount(0);
    await expect(nav).toBeHidden();
    await expect(download).toBeDisabled();
    await from.fill('');
    await expect(pane.getByRole('status')).toHaveText('共 22 张工单');
    await through.fill('2026-10-30');
    await expect(pane.getByRole('status')).toContainText('没有匹配的工单');
    await expect(download).toBeDisabled();
    await through.fill('');
    await expect(pane.getByRole('status')).toHaveText('共 23 张工单');
    await expect(download).toBeEnabled();
  });
});
