import { initClaims } from './incidents.mjs';

// Reconstruct the handover at the end of the requested shift, including unfinished work carried in.
export function shiftSummary(db, params) {
  const start = Number(params.get('start')),
    end = Number(params.get('end'));
  if (
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 1 ||
    start > Date.now() ||
    end <= start ||
    end - start > 26 * 3600000
  )
    throw Object.assign(new Error('班次时间范围无效'), { status: 400 });
  initClaims(db);
  const until = Math.min(Date.now() + 1, end);
  const orders = db
    .prepare(
      `SELECT o.id,json_extract(o.data,'$.title') AS title,o.eventKey,
    (SELECT value FROM json_each(o.data,'$.history') WHERE json_extract(value,'$.atMs')<?
     ORDER BY key DESC LIMIT 1) AS last,
    json_extract(o.data,'$.history[0].atMs') AS at FROM orders o
    WHERE json_extract(o.data,'$.history[0].atMs')<? AND
    (json_extract(o.data,'$.status')!='closed' OR json_extract(o.data,'$.updatedAtMs')>=?)
    ORDER BY at,o.id`
    )
    .all(until, until, until)
    .map(({ last, ...row }) => ({ ...row, ...JSON.parse(last) }))
    .filter((r) => r.status === 'open' || r.status === 'review');
  const assigned = new Set(orders.map(row => row.eventKey));
  const active = db.prepare(`
    SELECT e.id,json_extract(e.data,'$.title') AS title,e.created_ms AS at,c.claimedBy AS owner
    FROM telemetry_events e LEFT JOIN incident_claims c ON e.id=c.eventId AND c.claimedAtMs<?
    WHERE e.created_ms<? AND coalesce(json_extract(e.data,'$.resolvedAtMs'),?)>=?
    ORDER BY e.created_ms,e.id`).all(until, until, until, until)
    .filter(row => !assigned.has('incident:' + row.id));
  return { start, until, incidents: active.filter(row => !row.owner), claimed: active.filter(row => row.owner), orders };
}
