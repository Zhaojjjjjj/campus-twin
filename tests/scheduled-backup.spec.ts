import { test, expect } from '@playwright/test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { createServer, preview } from 'vite';
import { orderSchema } from '../server/database.mjs';
import { runBackup } from '../server/backup.mjs';
import { readBackupStatus, readBackupReport, queryBackupHistory, recordBackupStatus, reportSchedulerFailure } from '../server/backup-status.mjs';
import { backupDay, backupPolicy, runScheduledBackup } from '../server/scheduled-backup.mjs';

const cli = promisify(execFile);
let dir: string, source: string;
const at = (day: number, hour = 3) => new Date(2026, 11, day, hour);
const policy = backupPolicy({ TWIN_BACKUP_KEEP: '2' });
const record = { id: 'first', eventKey: 'first', assetId: 'A-F3-L1', title: '照明', owner: '白班', source: 'mock', status: 'open',
  startedAtMs: 1, updatedAtMs: 2, recoveredAtMs: null, revision: 1, history: [{ atMs: 2, owner: '白班', note: '检查', status: 'open' }] };
function initialize(file: string) {
  const db = new DatabaseSync(file);
  try {
    db.exec(orderSchema);
    db.prepare('INSERT INTO orders VALUES (?,?,?)').run(record.id, record.eventKey, JSON.stringify(record));
  } finally { db.close(); }
}
test.beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'campus-daily-'));
  source = join(dir, 'orders.sqlite');
  initialize(source);
});
test.afterEach(async () => { await rm(dir, { recursive: true, force: true }); });

test('按当地日界补备，验证成功后保留最近有效份数', async () => {
  expect(backupDay(at(4, 1), 2)).toBe('2026-12-03');
  expect(backupDay(at(4, 2), 2)).toBe('2026-12-04');
  expect(() => backupPolicy({ TWIN_BACKUP_KEEP: '0' })).toThrow();
  expect(() => backupPolicy({ TWIN_BACKUP_HOUR: '24' })).toThrow();
  const first = await runScheduledBackup(source, policy, at(1));
  const second = await runScheduledBackup(source, policy, at(3));
  expect((await runScheduledBackup(source, policy, at(4, 1))).status).toBe('existing');
  const folder = dirname(first.path);
  const manual = join(folder, 'daily-2026-11-20.json');
  await runBackup('create', manual, undefined, source);
  const manualData = await readFile(manual);
  await writeFile(join(folder, 'daily-2026-12-02.json'), 'damaged');
  await symlink(manual, join(folder, 'daily-2026-11-21.json'));

  const last = await runScheduledBackup(source, policy, at(4, 2));
  expect(last.removed).toBe(1);
  expect(await readdir(folder)).not.toContain(basename(first.path));
  expect(await readFile(manual)).toEqual(manualData);
  expect(await readFile(join(folder, 'daily-2026-11-21.json'))).toEqual(manualData);
  expect(await readFile(join(folder, 'daily-2026-12-02.json'), 'utf8')).toBe('damaged');
  const restored = join(dir, 'restore.sqlite');
  await runBackup('restore', second.path, restored);
  const db = new DatabaseSync(restored, { readOnly: true });
  try { expect(JSON.parse(String(db.prepare('SELECT data FROM orders').get()!.data))).toEqual(record); }
  finally { db.close(); }
});

test('备份失败保留旧副本，独立数据库各自轮换', async () => {
  const shared = { ...policy, directory: join(dir, 'shared'), keep: 1 };
  const other = join(dir, 'second.sqlite');
  initialize(other);
  const old = await runScheduledBackup(source, shared, at(1));
  const separate = await runScheduledBackup(other, shared, at(1));
  expect(dirname(old.path)).not.toBe(dirname(separate.path));
  const db = new DatabaseSync(source);
  try { db.prepare("UPDATE orders SET data='{}'").run(); } finally { db.close(); }
  await expect(runScheduledBackup(source, shared, at(3))).rejects.toThrow('结构无效');
  expect(await readdir(dirname(old.path))).toEqual([basename(old.path)]);
  await runScheduledBackup(other, shared, at(3));
  expect(await readdir(dirname(old.path))).toEqual([basename(old.path)]);
  expect((await runScheduledBackup(source, { ...shared, enabled: false }, at(4))).status).toBe('disabled');
  expect((await runScheduledBackup(join(dir,'missing'), shared)).status).toBe('missing');
});

test('多进程并发执行同一备份周期只发布一份', async () => {
  const env = { ...process.env, TWIN_WORK_ORDERS_FILE: source, TWIN_BACKUP_ENABLED: 'true', TWIN_BACKUP_DIR: join(dir,'copies') };
  const results = await Promise.all([1,2,3].map(() => cli(process.execPath, ['server/scheduled-backup.mjs'], { env })));
  expect(results.filter(result => result.stdout.includes('created'))).toHaveLength(1);
  expect(results.filter(result => result.stdout.includes('existing'))).toHaveLength(2);
  expect((await readBackupStatus(source)).snapshotAt).toBeGreaterThan(0);
});

test('开发和预览服务启动时自动执行并兼容恢复命令', async () => {
  const oldEnv = { ...process.env };
  const outDir = join(dir, 'dist');
  await mkdir(outDir);
  await writeFile(join(outDir, 'index.html'), '<title>test</title>');
  try {
    for (const mode of ['dev', 'preview']) {
      const target = join(dir, mode);
      Object.assign(process.env, { TWIN_WORK_ORDERS_FILE: source, TWIN_BACKUP_ENABLED: 'true', TWIN_BACKUP_DIR: target,
        TWIN_BACKUP_HOUR: '2', TWIN_BACKUP_KEEP: '14' });
      const options = { port: 0, host: '127.0.0.1' };
      const server = mode === 'dev' ? await createServer({ server: options, logLevel: 'error' }) :
        await preview({ preview: options, build: { outDir }, logLevel: 'error' });
      try {
        if ('listen' in server) await server.listen();
        await expect.poll(async () => {
          const [folder] = await readdir(target).catch(() => []);
          return folder ? (await readdir(join(target,folder))).filter(name => /^daily-.*\.json$/.test(name)).length : 0;
        }, { timeout: 10000 }).toBe(1);
        const [folder] = await readdir(target);
        const [file] = (await readdir(join(target,folder))).filter(name => name.endsWith('.json'));
        await runBackup('restore', join(target,folder,file), join(dir,mode+'.sqlite'));
      } finally {
        if ('close' in server) await server.close();
        else await new Promise<void>((resolve,reject) => server.httpServer.close(error => error ? reject(error) : resolve()));
      }
    }
  } finally {
    for (const key of ['TWIN_WORK_ORDERS_FILE','TWIN_BACKUP_ENABLED','TWIN_BACKUP_DIR','TWIN_BACKUP_HOUR','TWIN_BACKUP_KEEP']) {
      if (oldEnv[key] === undefined) delete process.env[key]; else process.env[key] = oldEnv[key];
    }
  }
});

test('状态库不可写时服务仍能报告故障，下次成功后恢复', async () => {
  expect(await readBackupStatus(source)).toBeNull();
  const state = source + '.backup-status.sqlite';
  await mkdir(state);
  await reportSchedulerFailure(source, '无法记录备份结果');
  expect(await readBackupStatus(source)).toMatchObject({ result: 'failed', problem: '无法记录备份结果' });
  const pending = await queryBackupHistory(source, { result: 'failed' });
  expect(pending).toMatchObject({ matched: 1, history: [{ origin: 'temporary', problem: '无法记录备份结果' }] });
  await rm(state, { recursive: true });
  await runScheduledBackup(source, policy);
  expect(await readBackupStatus(source)).toMatchObject({ result: 'created', problem: null });
});

test('旧版摘要只迁移一次，状态预览有界，历史可查到首条', async () => {
  const db = new DatabaseSync(source + '.backup-status.sqlite');
  try {
    db.exec("CREATE TABLE latest (id INTEGER PRIMARY KEY, result TEXT, checkedAt INTEGER, snapshotAt INTEGER, problem TEXT); INSERT INTO latest VALUES (1,'failed',100,90,'历史失败')");
  } finally { db.close(); }
  expect((await readBackupReport(source)).history).toHaveLength(1);
  const legacy = await queryBackupHistory(source, {});
  expect(legacy).toMatchObject({ total: 1, history: [{ origin: 'legacy' }] });
  await recordBackupStatus(source, 'created', 200);
  await recordBackupStatus(source, 'existing', 200);
  const upgraded = await readBackupReport(source);
  expect(upgraded.history.map(item => item.origin)).toEqual(['task','task','legacy']);
  for (let i=0; i<52; i++) await recordBackupStatus(source, 'failed', null, '失败 ' + i, 'admin');
  const {history,last} = await readBackupReport(source);
  expect(history).toHaveLength(50);
  expect(history[0]).toMatchObject({origin:'retry',actor:'admin',problem:'失败 51'});
  expect(history.at(-1).problem).toBe('失败 2');
  expect(last.snapshotAt).toBe(200);
  const lastPage = await queryBackupHistory(source, {}, { page: 3 });
  expect(lastPage).toMatchObject({ total: 55, page: 3 });
  expect(lastPage.history.at(-1)).toMatchObject({origin:'legacy', problem:'历史失败'});
  expect((await queryBackupHistory(source, {}, { snapshot: legacy.snapshot })).history).toEqual(legacy.history);
});

test('备份恢复继续读取 v1 与 v2 格式', async () => {
  const digest = (rows: unknown) => createHash('sha256').update(JSON.stringify(rows)).digest('hex');
  const orders = [record];
  const v1 = join(dir, 'v1.json'), v1db = join(dir, 'v1.sqlite');
  await writeFile(v1, JSON.stringify({
    format: 'campus-work-orders', version: 1, createdAt: new Date().toISOString(), orders, sha256: digest(orders)
  }));
  await runBackup('restore', v1, v1db);
  const first = new DatabaseSync(v1db);
  try { expect(first.prepare('SELECT count(*) AS n FROM orders').get()!.n).toBe(1); }
  finally { first.close(); }

  const operations = {
    device_acceptance: [{ assetId: 'a', revision: 2, modelId: 'A-F3-SE-1', source: 'test', externalId: 's', seenMs: 1, acceptedMs: 2, actor: 'admin' }]
  };
  const v2 = join(dir, 'v2.json'), v2db = join(dir, 'v2.sqlite');
  await writeFile(v2, JSON.stringify({
    format: 'campus-work-orders', version: 2, createdAt: new Date().toISOString(), orders, operations,
    sha256: digest([orders, operations])
  }));
  await runBackup('restore', v2, v2db);
  const second = new DatabaseSync(v2db);
  try {
    expect(second.prepare('SELECT count(*) AS n FROM orders').get()!.n).toBe(1);
    expect(second.prepare('SELECT assetId,revision,actor FROM device_acceptance').all()).toEqual([
      { assetId: 'a', revision: 2, actor: 'admin' }
    ]);
  } finally { second.close(); }
});
