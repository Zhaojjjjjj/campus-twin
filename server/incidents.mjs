import { getEvent, listEvents } from './telemetry.mjs';
const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
export function initClaims(db) {
  db.exec(
    'CREATE TABLE IF NOT EXISTS incident_claims(eventId TEXT PRIMARY KEY, claimedBy TEXT NOT NULL,claimedAtMs INTEGER NOT NULL,team TEXT NOT NULL)'
  );
}
export function handleIncidents({ db, registry, user, req, res, path, body, params, health }) {
  const [, id, operation] = path.split('/').slice(2);
  initClaims(db);
  const canClaim = ['admin', 'operator'].includes(user.role);
  const claim = db.prepare('SELECT claimedBy,claimedAtMs,team FROM incident_claims WHERE eventId=?');
  const mins = Number(process.env.TWIN_INCIDENT_ACK_MINUTES ?? 15);
  function describe(event) {
    const receipt = claim.get(event.id) ?? null;
    const dueAtMs = event.createdAtMs + 60000 * (Number.isFinite(mins) && mins >= 0 ? mins : 15);
    return { event, claim: receipt, dueAtMs, overdue: !receipt && event.active && Date.now() >= dueAtMs };
  }
  const overdueWhere =
    " FROM telemetry_events e WHERE created_ms<=? AND json_extract(data,'$.active')=1 AND NOT EXISTS(SELECT 1 FROM incident_claims c WHERE c.eventId=e.id)";
  const cutoff = Date.now() - 60000 * (Number.isFinite(mins) && mins >= 0 ? mins : 15);
  if (!id && req.method === 'GET' && params.get('view') === 'overdue') {
    const result = db.prepare('SELECT count(*) AS count' + overdueWhere).get(cutoff);
    return res.end(JSON.stringify(result));
  }
  if (!id && req.method === 'GET') {
    const offset = Number(params.get('offset') || 0),
      limit = Number(params.get('limit') || 30);
    if (
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      !Number.isSafeInteger(limit) ||
      limit < 1 ||
      limit > 100
    )
      fail(400, '分页参数无效');
    const rows =
      params.get('filter') === 'overdue'
        ? db
            .prepare('SELECT data' + overdueWhere + ' ORDER BY created_ms,e.id LIMIT ? OFFSET ?')
            .all(cutoff, limit + 1, offset)
            .map((row) => JSON.parse(row.data))
        : listEvents(db, { limit: limit + 1, offset });
    return res.end(
      JSON.stringify({
        canClaim,
        health,
        incidents: rows.slice(0, limit).map(describe),
        hasMore: rows.length > limit
      })
    );
  }
  const event = id && getEvent(db, id);
  if (!event) fail(404, '事件不存在');
  if (operation === 'claim' && req.method === 'POST') {
    if (!canClaim) fail(403, '当前账号仅可读取');
    const team = body.team ?? '';
    if (typeof team !== 'string' || team.trim().length > 80) fail(400, '班组名称无效');
    db.prepare('INSERT INTO incident_claims VALUES(?,?,?,?) ON CONFLICT(eventId) DO NOTHING').run(
      id,
      user.name,
      Date.now(),
      team.trim()
    );
    const receipt = claim.get(id);
    if (receipt.claimedBy !== user.name || receipt.team !== team.trim())
      fail(409, '事件已由 ' + receipt.claimedBy + ' 签收');
    return res.end(JSON.stringify(describe(event)));
  }
  if (operation || req.method !== 'GET') fail(405, '请求方法无效');
  const detail = describe(event);
  const orders = db
    .prepare('SELECT data FROM orders WHERE eventKey=?')
    .all('incident:' + id)
    .map((row) => JSON.parse(row.data));
  const timeline = db
    .prepare('SELECT atMs,status,deviceMs FROM incident_moments WHERE eventId=? ORDER BY seq')
    .all(id)
    .map((row) => ({
      ...row,
      title: row.status.startsWith('late-')
        ? '已忽略迟到上报（' + row.status.slice(5) + '）'
        : { online: '设备恢复', alarm: '设备告警', warning: '设备预警', offline: '设备离线' }[row.status]
    }));
  if (detail.claim)
    timeline.push({
      atMs: detail.claim.claimedAtMs,
      title: '事件签收',
      detail: [detail.claim.team, detail.claim.claimedBy].filter(Boolean).join(' · ')
    });
  for (const order of orders)
    for (const [i, h] of order.history.entries())
      timeline.push({
        atMs: h.atMs,
        title: i ? '工单交接' : '创建工单',
        detail: [h.actor, h.owner, h.note].filter(Boolean).join(' · ')
      });
  timeline.sort((a, b) => a.atMs - b.atMs);
  res.end(
    JSON.stringify({
      ...detail,
      canClaim,
      currentLocation: event.assetId ? registry.get(event.assetId) : null,
      orders: orders.map(({ id, title }) => ({ id, title })),
      timeline
    })
  );
}
