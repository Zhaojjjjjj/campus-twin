import { statSync, realpathSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';

function statusFile(source) {
  let canonical;
  try { canonical = realpathSync(source); }
  catch (error) { if (error.code !== 'ENOENT') throw error; canonical = resolve(source); }
  return canonical + '.backup-status.sqlite';
}

async function readSavedReport(source, limit) {
  const path = statusFile(source);
  if (!statSync(path, { throwIfNoEntry: false })) return { last: null, history: [] };
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    db.exec('PRAGMA busy_timeout=3000; BEGIN');
    const last = db.prepare('SELECT result, checkedAt, snapshotAt, problem FROM latest WHERE id=1').get() ?? null;
    const hasHistory = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='attempts'").get();
    const history = hasHistory
      ? db.prepare('SELECT id, result, checkedAt, snapshotAt, problem, actor, origin FROM attempts ORDER BY id DESC LIMIT ?').all(limit)
      : last ? [{ ...last, actor: null, origin: 'legacy' }] : [];
    if (last?.result === 'failed') last.failureKey = `${history[0]?.id ?? 'legacy'}:${last.checkedAt}`;
    return { last, history };
  } finally { db.close(); }
}

// If the status volume itself is unwritable, keep the scheduler's warning visible in this service.
const pendingWarnings = new Map();
export async function readBackupReport(source, limit = 50) {
  const warning = pendingWarnings.get(resolve(source));
  let report = { last: null, history: [] };
  try { report = await readSavedReport(source, limit); }
  catch (error) { if (!warning) throw error; }
  if (warning && (!report.last || warning.checkedAt > report.last.checkedAt)) {
    const last = { ...warning, snapshotAt: report.last?.snapshotAt ?? null };
    return { last, history: [{ ...last, origin: 'temporary' }, ...report.history].slice(0, limit) };
  }
  return report;
}
export async function readBackupStatus(source) {
  return (await readBackupReport(source, 1)).last;
}

const fields = 'id, result, checkedAt, snapshotAt, problem, actor, origin';
const conflict = () => Object.assign(new Error('历史记录已变化，请刷新台账后重试'), { status: 409 });

// Fix the largest persisted ID for a browsing/export session. A later insert cannot shift its pages.
export async function queryBackupHistory(source, filters, { page = 1, size = 20, snapshot, before } = {}) {
  const { DatabaseSync } = await import('node:sqlite');
  const warning = pendingWarnings.get(resolve(source));
  let db, latest, hasAttempts;
  try {
    try {
      const path = statusFile(source);
      if (statSync(path, { throwIfNoEntry: false })) {
        db = new DatabaseSync(path, { readOnly: true });
        db.exec('PRAGMA busy_timeout=3000; BEGIN');
        latest = db.prepare('SELECT result, checkedAt, snapshotAt, problem FROM latest WHERE id=1').get();
        hasAttempts = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='attempts'").get();
      }
    } catch (error) {
      if (!warning) throw error;
      db?.close(); db = undefined;
    }
    const head = hasAttempts ? db.prepare('SELECT max(id) AS id FROM attempts').get().id ?? 0 : latest ? 1 : 0;
    const pending = warning && (!latest || warning.checkedAt > latest.checkedAt) ? warning : null;
    const [bound, warningKey] = (snapshot ?? [head, pending?.failureKey].filter(v => v != null).join(':')).split(':');
    const maxId = Number(bound);
    if (maxId > head || (warningKey && warningKey !== pending?.failureKey)) throw conflict();
    snapshot = warningKey ? bound + ':' + warningKey : bound;

    const parts = [], params = [];
    if (hasAttempts) {
      parts.push('SELECT ' + fields + ' FROM attempts WHERE id <= ?');
      params.push(maxId);
    } else if (latest && maxId >= 1) {
      parts.push("SELECT 1 AS id, ? AS result, ? AS checkedAt, ? AS snapshotAt, ? AS problem, NULL AS actor, 'legacy' AS origin");
      params.push(latest.result, latest.checkedAt, latest.snapshotAt, latest.problem);
    }
    if (warningKey) {
      parts.push("SELECT ? AS id, 'failed' AS result, ? AS checkedAt, ? AS snapshotAt, ? AS problem, ? AS actor, 'temporary' AS origin");
      params.push(maxId + 1, pending.checkedAt, latest?.snapshotAt ?? null, pending.problem, pending.actor);
    }
    if (!parts.length) return { history: [], total: 0, matched: 0, page: 1, pageSize: size, snapshot };
    db ??= new DatabaseSync(':memory:');
    const table = ' WITH records AS (' + parts.join(' UNION ALL ') + ') ';
    const clauses = [], values = [...params];
    for (const [condition, value] of [['checkedAt >= ?', filters.from], ['checkedAt < ?', filters.until], ['result = ?', filters.result]]) {
      if (value != null) { clauses.push(condition); values.push(value); }
    }
    const where = () => clauses.length ? ' WHERE ' + clauses.join(' AND ') : '';
    let total, matched, offset = 0;
    if (before === undefined) {
      total = db.prepare(table + 'SELECT count(*) AS n FROM records').get(...params).n;
      matched = clauses.length ? db.prepare(table + 'SELECT count(*) AS n FROM records' + where()).get(...values).n : total;
      page = Math.min(page, Math.max(1, Math.ceil(matched / size)));
      offset = (page - 1) * size;
    } else if (before !== null) {
      clauses.push('id < ?');
      values.push(before);
    }
    const history = db.prepare(table + 'SELECT * FROM records' + where() + ' ORDER BY id DESC LIMIT ? OFFSET ?').all(...values, size, offset);
    return { history, total, matched, page, pageSize: size, snapshot };
  } finally { db?.close(); }
}

export async function reportSchedulerFailure(source, problem, actor = null) {
  const key = resolve(source);
  const warning = { result: 'failed', failureKey: randomUUID(), checkedAt: Date.now(), problem, actor };
  pendingWarnings.set(key, warning);
  try {
    await recordBackupStatus(source, 'failed', null, problem, actor);
    if (pendingWarnings.get(key) === warning) pendingWarnings.delete(key);
  } catch (error) { console.error('备份状态写入失败：', error.message); }
}

// Commit the summary and the append-only execution history together.
export async function recordBackupStatus(source, result, snapshotAt = null, problem = null, actor = null) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(statusFile(source));
  try {
    db.exec('PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS latest (id INTEGER PRIMARY KEY, result TEXT, checkedAt INTEGER, snapshotAt INTEGER, problem TEXT)');
    db.exec(`BEGIN IMMEDIATE;
      CREATE TABLE IF NOT EXISTS attempts (id INTEGER PRIMARY KEY, result TEXT, checkedAt INTEGER, snapshotAt INTEGER, problem TEXT, actor TEXT, origin TEXT);
      CREATE INDEX IF NOT EXISTS attempts_result_id ON attempts(result, id);
      CREATE INDEX IF NOT EXISTS attempts_checked_at ON attempts(checkedAt);
      INSERT INTO attempts(result, checkedAt, snapshotAt, problem, origin)
      SELECT result, checkedAt, snapshotAt, problem, 'legacy' FROM latest WHERE NOT EXISTS (SELECT 1 FROM attempts);`);
    const checkedAt = Date.now();
    db.prepare('INSERT INTO attempts(result, checkedAt, snapshotAt, problem, actor, origin) VALUES (?,?,?,?,?,?)')
      .run(result, checkedAt, snapshotAt, problem, actor, actor ? 'retry' : 'task');
    db.prepare(`INSERT INTO latest VALUES (1,?,?,?,?) ON CONFLICT(id) DO UPDATE SET
      result=excluded.result, problem=excluded.problem, checkedAt=excluded.checkedAt,
      snapshotAt=nullif(max(coalesce(latest.snapshotAt,0),coalesce(excluded.snapshotAt,0)),0)`)
      .run(result, checkedAt, snapshotAt, problem);
    db.exec('COMMIT');
  } finally { db.close(); }
}

// A separate SQLite reservation serializes admin requests across services without locking history writes.
export async function withBackupRetryLock(source, run) {
  const { DatabaseSync } = await import('node:sqlite');
  const lock = new DatabaseSync(statusFile(source) + '.retry-lock');
  try {
    try { lock.exec('BEGIN IMMEDIATE'); }
    catch (error) {
      if (error.errcode === 5) throw Object.assign(new Error('已有管理员正在重试，请稍后刷新'), { status: 409 });
      throw error;
    }
    return await run();
  } finally { lock.close(); }
}

export function backupProblem(error) {
  if (['ENOENT','ENOTDIR','EISDIR'].includes(error.code)) return '请检查工单库和备份目录的位置。';
  if (['EACCES','EPERM','EROFS'].includes(error.code)) return '请检查备份目录的读写权限。';
  if (['ENOSPC','EDQUOT'].includes(error.code)) return '请检查备份卷的可用空间。';
  return '请查看服务日志，核对工单库及当前周期的快照。';
}
