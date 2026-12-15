import { randomUUID } from 'node:crypto';

export function notificationPolicy(env = process.env) {
  const enabled = env.TWIN_NOTIFICATION_ENABLED ?? 'false';
  if (!['true', 'false'].includes(enabled)) throw new Error('TWIN_NOTIFICATION_ENABLED 必须为 true 或 false');
  const positive = (key, fallback) => {
    if (env[key] === undefined) return fallback;
    const value = Number(env[key]);
    if (!Number.isFinite(value) || value <= 0 || value > 525600) throw new Error(key + ' 必须为正数');
    return value;
  };
  const url = env.TWIN_NOTIFICATION_WEBHOOK_URL;
  if (enabled === 'true') {
    if (!url) throw new Error('启用通知须配置 TWIN_NOTIFICATION_WEBHOOK_URL');
    const target = new URL(url);
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password || target.hash) throw new Error('Webhook 地址无效');
  }
  const authorization = env.TWIN_NOTIFICATION_AUTHORIZATION;
  if (authorization && /[\r\n]/.test(authorization)) throw new Error('通知认证格式无效');
  return { enabled: enabled === 'true', url, authorization, resolveMinutes: positive('TWIN_INCIDENT_RESOLVE_MINUTES'), ackMinutes: Number.isFinite(Number(env.TWIN_INCIDENT_ACK_MINUTES)) && Number(env.TWIN_INCIDENT_ACK_MINUTES) >= 0 ? Number(env.TWIN_INCIDENT_ACK_MINUTES) : 15, timeoutMs: 5000, leaseMs: 30000, maxAttempts: 5, batchWindowMs: 2000 };
}
export function initNotifications(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS notification_outbox(id TEXT PRIMARY KEY,eventId TEXT NOT NULL,phase TEXT NOT NULL,data TEXT NOT NULL,status TEXT NOT NULL,attempts INTEGER NOT NULL DEFAULT 0,nextMs INTEGER NOT NULL,lease TEXT,leaseUntil INTEGER,lastError TEXT,UNIQUE(eventId,phase));
    CREATE INDEX IF NOT EXISTS notification_due ON notification_outbox(status,nextMs);
    CREATE TABLE IF NOT EXISTS notification_batches(id TEXT PRIMARY KEY,data TEXT NOT NULL,status TEXT NOT NULL,atMs INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS notification_maintenance(id TEXT PRIMARY KEY,data TEXT NOT NULL);`);
}
export function enqueueNotification(db, event, phase, now = Date.now()) {
  if (!event?.active || !event.assetId) return;
  db.prepare("INSERT INTO notification_outbox(id,eventId,phase,data,status,nextMs) VALUES(?,?,?,?,'pending',?) ON CONFLICT(eventId,phase) DO NOTHING")
    .run(randomUUID(), event.id, phase, JSON.stringify({ eventId: event.id, phase, title: event.title ?? '设备异常', assetId: event.assetId, source: event.source, location: event.location, status: event.status, occurredAtMs: event.createdAtMs }), now + 2000);
}
function tableExists(db, name) { return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name)); }
function currentEvent(db, row) {
  if (!tableExists(db, 'telemetry_events')) return null;
  const found = db.prepare('SELECT data FROM telemetry_events WHERE id=?').get(row.eventId);
  return found ? JSON.parse(found.data) : null;
}
function stillNeeded(db, row, event) {
  if (!event?.active) return false;
  const claim = tableExists(db, 'incident_claims') && db.prepare('SELECT * FROM incident_claims WHERE eventId=?').get(event.id);
  if (row.phase === 'unacknowledged' && claim) return false;
  if (row.phase === 'unresolved') {
    if (!claim) return false;
    const order = tableExists(db, 'orders') && db.prepare('SELECT data FROM orders WHERE eventKey=?').get('incident:' + event.id);
    if (order && JSON.parse(order.data).status === 'closed') return false;
  }
  return true;
}
export function scheduleIncidentNotifications(db, policy, now = Date.now()) {
  if (!policy.enabled || !tableExists(db, 'telemetry_events')) return;
  const rows = db.prepare("SELECT data FROM telemetry_events WHERE json_extract(data,'$.active')=1").all();
  for (const row of rows) {
    const event = JSON.parse(row.data);
    const claim = tableExists(db, 'incident_claims') && db.prepare('SELECT * FROM incident_claims WHERE eventId=?').get(event.id);
    if (!claim && now >= event.createdAtMs + policy.ackMinutes * 60000) enqueueNotification(db, event, 'unacknowledged', now);
    if (claim && policy.resolveMinutes && now >= claim.claimedAtMs + policy.resolveMinutes * 60000) enqueueNotification(db, event, 'unresolved', now);
  }
}
export async function dispatchNotifications(db, policy, { now = Date.now(), send } = {}) {
  if (!policy.enabled) return { sent: 0 };
  const lease = randomUUID(), selected = [];
  db.exec('BEGIN IMMEDIATE');
  try {
    scheduleIncidentNotifications(db, policy, now);
    const rows = db.prepare("SELECT * FROM notification_outbox WHERE (status='pending' AND nextMs<=?) OR (status='sending' AND leaseUntil<=?) ORDER BY nextMs,id LIMIT 20").all(now, now);
    const windows = db.prepare('SELECT data FROM notification_maintenance').all().map(r => JSON.parse(r.data));
    for (const row of rows) {
      const event = currentEvent(db, row);
      if (!stillNeeded(db, row, event)) { db.prepare("UPDATE notification_outbox SET status='suppressed',lease=NULL,leaseUntil=NULL WHERE id=?").run(row.id); continue; }
      const until = windows.filter(w => w.startMs <= now && now < w.endMs && (!w.source || w.source === event.source) && (!w.buildingId || w.buildingId === event.location?.buildingId)).reduce((n, w) => Math.max(n, w.endMs), 0);
      if (until) { db.prepare("UPDATE notification_outbox SET status='pending',nextMs=?,lease=NULL,leaseUntil=NULL WHERE id=?").run(until, row.id); continue; }
      db.prepare("UPDATE notification_outbox SET status='sending',lease=?,leaseUntil=?,attempts=attempts+1 WHERE id=?").run(lease, now + policy.leaseMs, row.id);
      selected.push(row);
    }
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  if (!selected.length) return { sent: 0 };
  // Stable per-message IDs are the receiver's deduplication key, including after a lease expires.
  const payload = { version: 1, messages: selected.map(row => ({ id: row.id, ...JSON.parse(row.data) })) };
  let problem = null, permanent = false;
  try {
    if (send) await send(payload);
    else {
      const response = await fetch(policy.url, { method: 'POST', redirect: 'error', signal: AbortSignal.timeout(policy.timeoutMs), headers: { 'Content-Type': 'application/json', ...(policy.authorization ? { Authorization: policy.authorization } : {}) }, body: JSON.stringify(payload) });
      await response.body?.cancel();
      if (!response.ok) { permanent = response.status >= 400 && response.status < 500 && response.status !== 429; throw new Error('HTTP ' + response.status); }
    }
  } catch (error) { problem = /^HTTP \d{3}$/.test(error.message) ? error.message : '投递失败或超时'; }
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const row of selected) {
      const failed = permanent || row.attempts + 1 >= policy.maxAttempts;
      db.prepare('UPDATE notification_outbox SET status=?,nextMs=?,lease=NULL,leaseUntil=NULL,lastError=? WHERE id=? AND lease=?')
        .run(problem ? failed ? 'failed' : 'pending' : 'sent', now + Math.min(3600000, 5000 * 2 ** row.attempts), problem, row.id, lease);
    }
    db.prepare('INSERT INTO notification_batches VALUES(?,?,?,?)').run(lease, JSON.stringify({ messageIds: selected.map(row => row.id), count: selected.length }), problem ? 'failed' : 'sent', now);
    db.exec('COMMIT');
  } catch (error) { db.exec('ROLLBACK'); throw error; }
  return { sent: problem ? 0 : selected.length };
}
export function startNotificationWorker(
  db,
  policy,
  {
    dispatch = dispatchNotifications,
    onError = (error) =>
      console.error(
        JSON.stringify({
          type: 'notification-worker-error',
          message: error instanceof Error ? error.message : String(error),
        }),
      ),
  } = {},
) {
  let stopped = false, pending;
  const tick = () => {
    if (stopped || pending || !policy.enabled) return;
    pending = dispatch(db, policy).catch(onError).finally(() => { pending = undefined; });
  };
  const timer = policy.enabled ? setInterval(tick, 1000) : null;
  timer?.unref();
  tick();
  return async () => { stopped = true; clearInterval(timer); await pending; };
}
export function notificationAdministration(db, user, method, body = {}) {
  if (user.role !== 'admin') throw Object.assign(new Error('仅管理员可管理通知'), { status: 403 });
  const fail = message => { throw Object.assign(new Error(message), { status: 400 }); };
  if (method === 'POST') {
    if (body.action === 'maintenance') {
      const { startMs, endMs, buildingId = '', source = '', reason = '' } = body;
      if (![startMs, endMs].every(Number.isSafeInteger) || startMs <= 0 || endMs <= startMs || endMs - startMs > 31 * 86400000 || [buildingId, source, reason].some(v => typeof v !== 'string' || v.length > 200)) fail('维护窗口无效，最长 31 天');
      const data = { id: randomUUID(), startMs, endMs, buildingId, source, reason, actor: user.name, atMs: Date.now() };
      db.prepare('INSERT INTO notification_maintenance VALUES(?,?)').run(data.id, JSON.stringify(data));
    } else if (body.action === 'remove-maintenance') {
      if (typeof body.id !== 'string') fail('窗口编号无效');
      db.prepare('DELETE FROM notification_maintenance WHERE id=?').run(body.id);
    } else if (body.action === 'retry') {
      const row = db.prepare("SELECT * FROM notification_outbox WHERE id=? AND status IN ('failed','review')").get(body.id);
      if (!row || !stillNeeded(db, row, currentEvent(db, row))) fail('消息已失效或不可重试');
      db.prepare("UPDATE notification_outbox SET status='pending',attempts=0,nextMs=?,lastError=NULL WHERE id=?").run(Date.now(), row.id);
    } else fail('通知操作无效');
  } else if (method !== 'GET') throw Object.assign(new Error('仅支持读取或提交'), { status: 405 });
  return { deliveries: db.prepare('SELECT id,eventId,phase,status,attempts,nextMs,lastError FROM notification_outbox ORDER BY rowid DESC LIMIT 100').all(), maintenance: db.prepare('SELECT data FROM notification_maintenance ORDER BY rowid DESC LIMIT 100').all().map(r => JSON.parse(r.data)) };
}
