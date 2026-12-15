import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, unlinkSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { orderFile } from './database.mjs';
import { recordBackupStatus, reportSchedulerFailure, backupProblem, readBackupStatus, withBackupRetryLock } from './backup-status.mjs';
import { runBackup, validatedOrders } from './backup.mjs';

function integer(env, key, fallback, min, max) {
  if (env[key] === undefined) return fallback;
  const value = Number(env[key]);
  if (!/^\d+$/.test(env[key]) || !Number.isSafeInteger(value) || value < min || value > max) {
    throw new Error(`${key} 必须为 ${min}–${max} 之间的整数`);
  }
  return value;
}

export function backupPolicy(env = process.env) {
  const enabled = env.TWIN_BACKUP_ENABLED ?? 'true';
  if (!['true', 'false'].includes(enabled)) throw new Error('TWIN_BACKUP_ENABLED 必须为 true 或 false');
  return {
    enabled: enabled === 'true',
    hour: integer(env, 'TWIN_BACKUP_HOUR', 2, 0, 23),
    keep: integer(env, 'TWIN_BACKUP_KEEP', 14, 1, 3650),
    directory: env.TWIN_BACKUP_DIR ? resolve(env.TWIN_BACKUP_DIR) : undefined
  };
}

// Use the last scheduled local date, including across DST and process restarts.
export function backupDay(now, hour) {
  const boundary = new Date(now);
  boundary.setHours(hour, 0, 0, 0);
  if (now < boundary) boundary.setDate(boundary.getDate() - 1);
  const digits = value => String(value).padStart(2, '0');
  return [boundary.getFullYear(), digits(boundary.getMonth() + 1), digits(boundary.getDate())].join('-');
}

function checkArchive(path, databaseId, day) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return false;
  if (!stat.isFile()) throw new Error(`自动备份路径不是普通文件：${path}`);
  const data = JSON.parse(readFileSync(path, 'utf8'));
  if (data?.automatic?.database !== databaseId || data.automatic.day !== day) {
    throw new Error(`文件缺少对应自动备份标识：${path}`);
  }
  validatedOrders(data);
  const createdAt = Date.parse(data.createdAt);
  if (!Number.isFinite(createdAt) || createdAt <= 0) throw new Error('自动备份创建时间无效');
  return createdAt;
}

export async function runScheduledBackup(source, policy, now = new Date(), actor = null) {
  if (!policy.enabled) return { status: 'disabled' };
  const observed = { snapshotAt: null };
  let result;
  try { result = await performBackup(source, policy, now, observed); }
  catch (error) {
    await recordBackupStatus(source, 'failed', observed.snapshotAt, backupProblem(error), actor);
    throw Object.assign(error, { backupFailureRecorded: true });
  }
  if (result.path) await recordBackupStatus(source, result.status, observed.snapshotAt, null, actor);
  return result;
}

async function performBackup(source, policy, now, observed) {
  let database;
  try { database = realpathSync(source); }
  catch (error) { if (error.code === 'ENOENT') return { status: 'missing' }; throw error; }
  const databaseId = createHash('sha256').update(database).digest('hex');
  const dir = policy.directory ? join(policy.directory, databaseId) : database + '.backups';
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const day = backupDay(now, policy.hour);
  const path = join(dir, `daily-${day}.json`);
  let status = 'existing';
  observed.snapshotAt = checkArchive(path, databaseId, day) || null;
  if (!observed.snapshotAt) {
    try {
      observed.snapshotAt = await runBackup('create', path, undefined, database, { database: databaseId, day });
      status = 'created';
    } catch (error) {
      // Another service instance may have won the atomic publication for this day.
      if (error.code !== 'EEXIST') throw error;
      observed.snapshotAt = checkArchive(path, databaseId, day);
      if (!observed.snapshotAt) throw error;
    }
  }
  const previous = readdirSync(dir, { withFileTypes: true })
    .filter(entry => entry.isFile() && /^daily-\d{4}-\d{2}-\d{2}\.json$/.test(entry.name))
    .map(entry => entry.name.slice(6, 16)).filter(date => date < day).sort().reverse();
  let retained = 1, removed = 0;
  for (const date of previous) {
    const old = join(dir, `daily-${date}.json`);
    try {
      if (!checkArchive(old, databaseId, date)) continue;
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      // Preserve unrelated or damaged files and do not count them toward the restore points.
      if (error.code) throw error;
      console.warn('保留无法核验的文件', old, error.message);
      continue;
    }
    if (retained < policy.keep) { retained++; continue; }
    try { unlinkSync(old); removed++; } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  return { status, day, path, removed };
}

async function executeBackupProcess(source, actor = null, env = process.env) {
  const args = [fileURLToPath(import.meta.url)];
  if (actor) args.push('--retry-as', actor);
  const code = await new Promise(resolveCode => {
    const child = spawn(process.execPath, args, {
      env: { ...process.env, ...env, TWIN_WORK_ORDERS_FILE: source }, stdio: ['ignore', 'inherit', 'inherit']
    });
    child.on('error', error => console.error('自动备份进程启动失败：', error.message));
    child.once('close', resolveCode);
  });
  if (code !== 0 && code !== 1 && code !== 2) {
    await reportSchedulerFailure(source, code === 3 ? '无法记录备份结果，请检查状态库的空间和写入权限。' : '自动备份进程意外退出，请查看服务日志。', actor);
  }
  return code;
}

export async function retryFailedBackup(source, failureKey, actor) {
  let policy;
  try { policy = backupPolicy(); } catch { throw Object.assign(new Error('请先修正自动备份配置'), { status: 409 }); }
  if (!policy.enabled) throw Object.assign(new Error('自动备份已关闭'), { status: 409 });
  return withBackupRetryLock(source, async () => {
    const last = await readBackupStatus(source);
    if (last?.result !== 'failed' || last.failureKey !== failureKey) {
      throw Object.assign(new Error('备份状态已变化，请查看最新结果'), { status: 409 });
    }
    const code = await executeBackupProcess(source, actor);
    if (code === 2) await reportSchedulerFailure(source, '未找到工单库，请检查工单库位置。', actor);
    if (code !== 0) throw Object.assign(new Error('重试失败，请查看最新备份结果'), { status: 503 });
  });
}

// Snapshotting and verification run outside the HTTP event loop.
export function scheduleBackups(server, {filename, env = process.env} = {}) {
  if (!server) return;
  let policy;
  try { policy = backupPolicy(env); }
  catch (error) { console.error('自动备份配置无效：', error.message); return; }
  if (!policy.enabled) return;
  const source = resolve(filename ?? env.TWIN_WORK_ORDERS_FILE ?? orderFile());
  let running = false, completedDay;
  function tick() {
    const day = backupDay(new Date(), policy.hour);
    if (running || completedDay === day) return;
    try { if (!lstatSync(source, { throwIfNoEntry: false })) return; }
    catch (error) { console.error('检查工单数据库失败：', error.message); void reportSchedulerFailure(source, backupProblem(error)); return; }
    running = true;
    void executeBackupProcess(source, null, env).then(code => {
      if (code === 0) completedDay = day;
    }).catch(error => console.error('自动备份任务异常：', error.message)).finally(() => { running = false; });
  }
  const timer = setInterval(tick, 60_000);
  timer.unref();
  const stop = () => { clearInterval(timer); server.removeListener('listening', tick); };
  server.once('close', stop);
  if (server.listening) tick(); else server.once('listening', tick);
  return stop;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const actor = process.argv[2] === '--retry-as' ? process.argv[3] : null;
  try {
    let policy;
    try { policy = backupPolicy(); }
    catch (error) {
      if (lstatSync(orderFile(), { throwIfNoEntry: false })) {
        await recordBackupStatus(orderFile(), 'failed', null, '请检查自动备份的环境变量配置。', actor);
      }
      throw Object.assign(error, { backupFailureRecorded: true });
    }
    const result = await runScheduledBackup(orderFile(), policy, new Date(), actor);
    if (result.path) console.log('工单自动备份', result.status, result.path, '清理份数', result.removed);
    else if (result.status === 'missing') { console.log('等待工单数据库创建'); process.exitCode = 2; }
    else console.log('自动备份已关闭');
  } catch (error) { console.error('工单自动备份失败：', error.message); process.exitCode = error.backupFailureRecorded ? 1 : 3; }
}
