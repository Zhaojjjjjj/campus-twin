import { initNotifications, enqueueNotification } from './notifications.mjs';
import { randomUUID } from 'node:crypto';
import { createTrendWriter } from './trends.mjs';
import { createAssetRegistry } from './assets.mjs';
import { isLate } from '../shared/telemetry-order.mjs';

import { validText, validateStatePatch } from '../shared/telemetry-validation.mjs';
export function createTelemetryStore(
  db,
  { source = 'external', registry = createAssetRegistry(db), now = Date.now } = {}
) {
  db.exec(`CREATE TABLE IF NOT EXISTS telemetry_events(id TEXT PRIMARY KEY, created_ms INTEGER NOT NULL, data TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS telemetry_event_order ON telemetry_events(created_ms DESC,id DESC);
    CREATE TABLE IF NOT EXISTS telemetry_devices(source TEXT NOT NULL, identity TEXT NOT NULL, externalId TEXT NOT NULL,
    state TEXT NOT NULL, seq INTEGER, ts REAL, activeId TEXT, seenMs INTEGER NOT NULL, PRIMARY KEY(source,identity));
    CREATE TABLE IF NOT EXISTS incident_moments(seq INTEGER PRIMARY KEY,eventId TEXT NOT NULL,atMs INTEGER NOT NULL,status TEXT NOT NULL,deviceMs INTEGER);
    CREATE INDEX IF NOT EXISTS event_moments ON incident_moments(eventId,seq)`);
  initNotifications(db);
  const recordTrend = createTrendWriter(db);
  const read = db.prepare('SELECT * FROM telemetry_devices WHERE source=? AND identity=?');
  const put =
    db.prepare(`INSERT INTO telemetry_devices VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(source,identity) DO UPDATE SET
    externalId=excluded.externalId,state=excluded.state,seq=excluded.seq,ts=excluded.ts,activeId=excluded.activeId,seenMs=excluded.seenMs`);
  function ingest(sample, sourceName = source) {
    const externalId = sample?.id;
    if (
      !validText(externalId, 160) ||
      !externalId.trim() ||
      (sample.kind !== undefined && sample.kind !== 'state')
    )
      return { accepted: false, reason: 'invalid' };
    const parsed = validateStatePatch(sample.state);
    if (!parsed.ok) return { accepted: false, reason: 'invalid' };
    const state = parsed.value;
    db.exec('BEGIN IMMEDIATE');
    try {
      const asset = registry.findByExternalId(externalId, sourceName);
      const identity = asset ? 'asset:' + asset.id : 'external:' + externalId;
      let previous = read.get(sourceName, identity);
      // A source can start reporting before the administrator registers the device.
      // Preserve its open incident and evidence of the original (unknown) location.
      if (!previous && asset) {
        const unmapped = read.get(sourceName, 'external:' + externalId);
        if (unmapped) {
          db.prepare('UPDATE telemetry_devices SET identity=? WHERE source=? AND identity=?').run(
            identity,
            sourceName,
            unmapped.identity
          );
          if (unmapped.activeId) {
            db.prepare(
              "UPDATE telemetry_events SET data=json_set(data,'$.assetId',?,'$.linkedAtMs',?) WHERE id=?"
            ).run(asset.id, now(), unmapped.activeId);
          }
          previous = unmapped;
        }
      }
      // Sequence numbers are scoped to the upstream device ID.
      const watermark = previous?.externalId === externalId ? previous : previous && { ts: previous.ts };
      if (isLate(watermark, state, now())) {
        const strictlyOlder =
          watermark &&
          (watermark.seq != null
            ? state.seq != null && state.seq < watermark.seq
            : state.ts != null && state.ts < watermark.ts);
        if (strictlyOlder && previous.activeId && state.status) {
          const label = 'late-' + state.status,
            deviceMs = state.ts == null ? null : state.ts * 1000;
          db.prepare(
            'INSERT INTO incident_moments(eventId,atMs,status,deviceMs) SELECT ?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM incident_moments WHERE eventId=? AND status=? AND deviceMs IS ?)'
          ).run(previous.activeId, now(), label, deviceMs, previous.activeId, label, deviceMs);
        }
        db.exec('COMMIT');
        return { accepted: false, reason: 'stale' };
      }
      const time = Math.max(now(), previous?.seenMs ?? 0);
      const merged = { ...(previous ? JSON.parse(previous.state) : {}), ...state };
      let event = previous?.activeId ? getEvent(db, previous.activeId) : null;
      const priorSeverity = event?.highestSeverity;
      const priorEventId = event?.id;
      if (state.status && event?.status !== state.status && (state.status !== 'online' || event)) {
        const severity = state.status === 'alarm' ? 'alarm' : state.status === 'online' ? 'info' : 'warning';
        if (!event) {
          const location = asset
            ? {
                buildingId: asset.buildingId,
                floorIdx: asset.floorIdx,
                roomId: asset.roomId,
                modelId: asset.modelId
              }
            : null;
          event = {
            id: randomUUID(),
            kind: 'incident',
            sourceKey: sourceName,
            source: sourceName,
            externalId,
            assetId: asset?.id ?? null,
            location,
            title: (asset?.name || externalId) + ' · 设备异常',
            active: true,
            read: false,
            createdAtMs: time,
            startedAtMs:
              state.ts > 0 && state.ts * 1000 <= time ? Math.max(1, Math.round(state.ts * 1000)) : time,
            highestSeverity: severity
          };
        }
        event.updatedAtMs = time;
        event.status = state.status;
        event.severity = severity;
        if (severity === 'alarm') event.highestSeverity = 'alarm';
        if (state.status === 'online') {
          event.active = false;
          event.resolvedAtMs = time;
          db.prepare(
            "UPDATE orders SET data=json_set(data,'$.recoveredAtMs',?) WHERE eventKey=? AND json_extract(data,'$.recoveredAtMs') IS NULL"
          ).run(time, 'incident:' + event.id);
        }
        db.prepare('INSERT INTO incident_moments(eventId,atMs,status,deviceMs) VALUES (?,?,?,?)').run(
          event.id,
          time,
          state.status,
          state.ts == null ? null : state.ts * 1000
        );
        db.prepare(
          'INSERT INTO telemetry_events VALUES (?,?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data'
        ).run(event.id, event.createdAtMs, JSON.stringify(event));
      }
      if (event?.active && (!priorEventId || (priorSeverity !== 'alarm' && event.highestSeverity === 'alarm'))) enqueueNotification(db, event, priorEventId ? 'escalated' : 'opened', time);
      recordTrend(asset, state.metrics, time);
      put.run(
        sourceName,
        identity,
        externalId,
        JSON.stringify(merged),
        state.seq ?? watermark?.seq ?? null,
        state.ts ?? previous?.ts ?? null,
        event?.active ? event.id : null,
        time
      );
      db.exec('COMMIT');
      return { accepted: true, event, mapped: Boolean(asset) };
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return {
    ingest,
    getEvent: id => getEvent(db, id),
    listEvents: options => listEvents(db, options),
    modelSnapshot: (sourceName = source, staleAfterMs) => {
      const states = Object.create(null);
      const freshness = Object.create(null);
      const rows = db
        .prepare(
          "SELECT d.state,a.data,d.seenMs FROM telemetry_devices d JOIN physical_assets a ON d.identity='asset:'||a.id AND a.source=d.source AND a.externalId=d.externalId WHERE d.source=?"
        )
        .all(sourceName);
      for (const row of rows) {
        const { modelId } = JSON.parse(row.data);
        if (!modelId) continue;
        states[modelId] = JSON.parse(row.state);
        freshness[modelId] = {
          receivedAtMs: row.seenMs,
          ...(staleAfterMs !== undefined ? { staleAfterMs } : {})
        };
      }
      return { states, freshness };
    },
    snapshot: (sourceName = source) => ({
      states: Object.fromEntries(
        db
          .prepare('SELECT externalId,state FROM telemetry_devices WHERE source=? ORDER BY seenMs')
          .all(sourceName)
          .map(r => [r.externalId, JSON.parse(r.state)])
      )
    })
  };
}
export function getEvent(db, id) {
  const result = db.prepare('SELECT data FROM telemetry_events WHERE id=?').get(id);
  return result ? JSON.parse(result.data) : null;
}
export function listEvents(db, { limit = 50, offset = 0 } = {}) {
  return db
    .prepare('SELECT data FROM telemetry_events ORDER BY created_ms DESC,id DESC LIMIT ? OFFSET ?')
    .all(limit, offset)
    .map(row => JSON.parse(row.data));
}
