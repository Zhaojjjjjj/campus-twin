import { initNotifications } from './notifications.mjs';
import { initSpace } from './space.mjs';
import { initRoster } from './roster.mjs';
import { initAcceptance } from './acceptance.mjs';
import { createHash } from 'node:crypto';
import { linkSync, mkdtempSync, readFileSync, rmSync, writeFileSync, chmodSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { orderFile, orderSchema } from './database.mjs';

import { createTelemetryStore } from './telemetry.mjs';
import { initClaims } from './incidents.mjs';
import { initInspections } from './inspections.mjs';

// Export business tables only. Rebuild derived indexes during restore.
const operationalTables = {
  notification_outbox: ['id','eventId','phase','data','status','attempts','nextMs','lease','leaseUntil','lastError'],
  notification_batches: ['id','data','status','atMs'],
  notification_maintenance: ['id','data'],
  space_versions: ['id','building','data'],
  space_drafts: ['building','data'],
  duty_roster: ['start','data'],
  device_acceptance: ['assetId','revision','modelId','source','externalId','seenMs','acceptedMs','actor'],
  inspections: ['id','data'],
  sensor_minutes: ['assetId','atMs','temp','humidity','co2'],
  physical_assets: ['id','source','externalId','data'],
  asset_changes: ['seq','assetId','changedAt','changedBy','reason','snapshot'],
  telemetry_events: ['id','created_ms','data'],
  telemetry_devices: ['source','identity','externalId','state','seq','ts','activeId','seenMs'],
  incident_moments: ['seq','eventId','atMs','status','deviceMs'],
  incident_claims: ['eventId','claimedBy','claimedAtMs','team']
};
const checksum = rows => createHash('sha256').update(JSON.stringify(rows)).digest('hex');
export function snapshot(db) {
  db.exec('BEGIN');
  try {
    const orders=db.prepare('SELECT data FROM orders ORDER BY rowid').all().map(row=>JSON.parse(row.data));
    const operations={};
    for(const [table,fields] of Object.entries(operationalTables)) {
      if(!db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(table)) continue;
      const rows=db.prepare('SELECT '+fields.join(',')+' FROM '+table+' ORDER BY rowid').all();
      if(rows.length) operations[table]=rows;
    }
    const data={format:'campus-work-orders',version:1,createdAt:new Date().toISOString(),orders,sha256:checksum(orders)};
    if(Object.keys(operations).length) Object.assign(data,{version:2,operations,sha256:checksum([orders,operations])});
    if (Object.keys(operations).some(key=>key.startsWith('notification_'))) data.version=3;
    db.exec('COMMIT');
    return data;
  } catch(error) { db.exec('ROLLBACK'); throw error; }
}
export function validatedOrders(data) {
  const rows = data?.orders;
  if (data?.format !== 'campus-work-orders' || ![1,2,3].includes(data.version) || !Array.isArray(rows) || checksum(data.version>=2?[rows,data.operations]:rows) !== data.sha256) throw new Error('备份格式或校验和无效');
  if(data.version>=2) {
    if(!data.operations || typeof data.operations!=='object'||Array.isArray(data.operations)) throw new Error('运维记录格式无效');
    for(const [table,records] of Object.entries(data.operations)) {
      if(!Object.hasOwn(operationalTables,table)||!Array.isArray(records)) throw new Error('运维记录类型无效');
      const fields=operationalTables[table];
      for(const record of records) {
        if(!record || Object.keys(record).length!==fields.length || !fields.every(key=>Object.hasOwn(record,key))) throw new Error('运维记录字段无效');
        for(const key of fields) {
          if(record[key]!==null&&!['string','number'].includes(typeof record[key])) throw new Error('运维记录值无效');
          if(['data','state','snapshot'].includes(key)) JSON.parse(record[key]);
        }
      }
    }
  }
  const statuses = new Set(['open', 'review', 'closed']);
  const text = v => typeof v === 'string' && v.trim().length > 0;
  const time = v => Number.isSafeInteger(v) && v > 0;
  const ids = new Set(), events = new Set();
  for (const r of rows) {
    if (!r || ![r.id,r.assetId,r.eventKey,r.title,r.owner,r.source].every(text) || !statuses.has(r.status) ||
      !time(r.startedAtMs) || !time(r.updatedAtMs) || !(r.recoveredAtMs === null || time(r.recoveredAtMs)) ||
      !Array.isArray(r.history) || !r.history.length || r.revision !== r.history.length ||
      !r.history.every(e => e && time(e.atMs) && text(e.owner) && text(e.note) && statuses.has(e.status)) ||
      r.history.at(-1).status !== r.status || r.history.at(-1).owner !== r.owner) throw new Error('工单记录结构无效');
    if (ids.has(r.id) || events.has(r.eventKey)) throw new Error('备份中存在重复工单或事件编号');
    ids.add(r.id);
    events.add(r.eventKey);
  }
  return rows;
}
// Publish a complete file without replacing an existing backup or a running database.
export async function runBackup(action, filename, target, source = orderFile(), automatic) {
  if (!filename || (action === 'restore' ? !target : action !== 'create')) throw new Error('用法：create 备份.json 或 restore 备份.json 新数据库.sqlite');
  const { DatabaseSync } = await import('node:sqlite');
  const destination = resolve(action === 'create' ? filename : target);
  const temp = mkdtempSync(join(dirname(destination), '.campus-backup-'));
  const staged = join(temp, 'staged');
  let snapshotAt;
  try {
    if (action === 'create') {
      const db = new DatabaseSync(source, { readOnly: true });
      try {
        const data = snapshot(db);
        snapshotAt = Date.parse(data.createdAt);
        if (automatic) data.automatic = automatic;
        writeFileSync(staged, JSON.stringify(data), { mode: 0o600, flush: true });
        if (automatic) validatedOrders(JSON.parse(readFileSync(staged, 'utf8')));
      } finally { db.close(); }
    } else {
      const data=JSON.parse(readFileSync(filename,'utf8'));
      const rows=validatedOrders(data);
      const db = new DatabaseSync(staged);
      try {
        db.exec(orderSchema); db.exec('BEGIN');
        if(data.version>=2) {
          createTelemetryStore(db);
          initNotifications(db);
          initClaims(db);
          initAcceptance(db);
          initInspections(db);
          initRoster(db);
          initSpace(db);
          for(const [table,fields] of Object.entries(operationalTables)) {
            const add=db.prepare('INSERT INTO '+table+'('+fields.join(',')+') VALUES ('+fields.map(()=>'?').join(',')+')');
            for(const record of data.operations[table]??[]) add.run(...fields.map(key=>record[key]));
          }
        }
        if(data.version===3) db.exec("UPDATE notification_outbox SET status='review',lease=NULL,leaseUntil=NULL WHERE status IN ('pending','sending')");
        const insert = db.prepare('INSERT INTO orders VALUES (?,?,?)');
        for (const row of rows) insert.run(row.id, row.eventKey, JSON.stringify(row));
        db.exec('COMMIT');
      } finally { db.close(); }
      chmodSync(staged, 0o600);
    }
    linkSync(staged, destination);
    return snapshotAt;
  } finally { rmSync(temp, { recursive: true, force: true }); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try { await runBackup(process.argv[2], process.argv[3], process.argv[4]); console.log('已写入', basename(process.argv.at(-1))); }
  catch (error) { console.error(error.code === 'EEXIST' ? '目标文件已存在，请选择新路径' : error.message); process.exitCode = 1; }
}
