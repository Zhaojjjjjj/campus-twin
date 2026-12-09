import { publishedSpace } from './space.mjs';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { modelLocation } from './model-location.mjs';

const fireTypes = new Set(['fireExtinguisher', 'smokeDetector', 'hydrant', 'alarmPoint', 'exitSign']);
const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
let catalog;
export function initInspections(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS inspections(id TEXT PRIMARY KEY, data TEXT NOT NULL)`);
  // Older plans counted skipped points as complete. Rebuild their summary from the original items.
  const old = db.prepare("SELECT id,data FROM inspections WHERE json_type(data,'$.skipped') IS NULL");
  const save = db.prepare('UPDATE inspections SET data=? WHERE id=? AND data=?');
  for (const row of old.all()) {
    const plan = JSON.parse(row.data);
    summarize(plan);
    save.run(JSON.stringify(plan), row.id, row.data);
  }
}
function summarize(plan) {
  plan.done = plan.items.filter(i => i.result === 'normal' || i.result === 'issue').length;
  plan.issues = plan.items.filter(i => i.result === 'issue').length;
  plan.skipped = plan.items.filter(i => i.result === 'skipped').length;
  if (plan.done < plan.total) delete plan.finishedAt;
}
function required(value, max) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) fail(400, '请检查巡检必填项');
  return value.trim();
}
function checklist(db, buildingId, floor, type) {
  catalog ??= JSON.parse(
    readFileSync(new URL('../src/data/model-catalog.json', import.meta.url), 'utf8')
  ).catalog;
  const version = publishedSpace(db).find(v=>v.building.id===buildingId);
  const building = version ? {id:buildingId, floors:Array.from({length:version.building.floors},(_,i)=>({
    rows:version.assets.filter(a=>a.floorIdx===i && fireTypes.has(a.type)).map(a=>[a.id,a.type,a.name])
  }))} : catalog.find((b) => b.id === buildingId);
  if (
    !building ||
    (floor !== null && (!Number.isInteger(floor) || !building.floors[floor])) ||
    (type && !fireTypes.has(type))
  )
    fail(400, '巡检范围无效');
  const byModel = db.prepare("SELECT id FROM physical_assets WHERE json_extract(data,'$.modelId')=?");
  return building.floors.flatMap((entry, index) =>
    floor !== null && floor !== index
      ? []
      : entry.rows
          .filter((row) => fireTypes.has(row[1]) && (!type || type === row[1]))
          .map(([modelId, , name]) => ({
            modelId,
            name,
            location: modelLocation(modelId,db),
            physicalId: byModel.get(modelId)?.id ?? null,
            floor: index
          }))
  );
}

export function handleInspections({ db, user, req, res, path, body }) {
  const id = path.split('/')[3];
  const read = (key) => {
    const row = db.prepare('SELECT data FROM inspections WHERE id=?').get(key);
    if (!row) fail(404, '巡检计划不存在');
    return JSON.parse(row.data);
  };
  if (req.method === 'GET') {
    if (id) return res.end(JSON.stringify(read(id)));
    const plans = db
      .prepare(
        `SELECT json_remove(data,'$.items') AS data FROM inspections
      ORDER BY json_extract(data,'$.day') DESC,rowid DESC`
      )
      .all()
      .map((r) => JSON.parse(r.data));
    return res.end(JSON.stringify({ plans, canEdit: user.role !== 'viewer' }));
  }
  if (user.role === 'viewer') fail(403, '当前账号仅可查阅巡检');
  db.exec('BEGIN IMMEDIATE');
  try {
    let plan;
    if (req.method === 'POST' && !id) {
      const { day, buildingId, floor, type } = body;
      if (
        typeof day !== 'string' ||
        !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
        !Number.isFinite(Date.parse(day)) ||
        new Date(day).toISOString().slice(0, 10) !== day
      )
        fail(400, '计划日期无效');
      const owner = required(body.owner, 80),
        name = required(body.name, 120);
      const items = checklist(db, buildingId, floor, type);
      if (!items.length) fail(400, '所选范围没有点检设备');
      const key = required(body.requestId, 80);
      if (!/^[a-zA-Z0-9-]+$/.test(key)) fail(400, '计划请求编号无效');
      const previous = db.prepare('SELECT data FROM inspections WHERE id=?').get(key);
      if (previous) {
        plan = JSON.parse(previous.data);
        if (
          plan.createdBy !== user.name ||
          plan.name !== name ||
          plan.owner !== owner ||
          ['day', 'buildingId', 'floor', 'type'].some((k) => plan[k] !== body[k])
        )
          fail(409, '计划编号已存在');
      } else {
        plan = {
          id: key,
          day,
          buildingId,
          floor,
          type,
          owner,
          name,
          createdBy: user.name,
          createdAt: Date.now(),
          total: items.length,
          done: 0,
          skipped: 0,
          issues: 0,
          items
        };
        db.prepare('INSERT INTO inspections VALUES (?,?)').run(key, JSON.stringify(plan));
      }
    } else if (req.method === 'PATCH' && id) {
      plan = read(id);
      const item = plan.items.find((i) => i.modelId === body.modelId);
      if (!item || !['normal', 'issue', 'skipped'].includes(body.result)) fail(400, '检查项或结果无效');
      const note = body.result === 'normal' && !body.note ? '' : required(body.note, 1000);
      const owner = body.result === 'issue' ? required(body.owner, 80) : '';
      const recheck = body.recheck === true;
      if (recheck && (body.result === 'skipped' || (!item.skippedRecord && item.result !== 'skipped')))
        fail(409, '只有待补检项可提交补检结果');
      if (body.result === 'skipped' && item.skippedRecord) {
        if (note !== item.skippedRecord.note || user.name !== item.skippedRecord.actor)
          fail(409, '未检记录已保存');
      } else if (item.result && !(recheck && item.result === 'skipped')) {
        if (
          item.result !== body.result ||
          item.note !== note ||
          item.actor !== user.name ||
          item.owner !== owner
        )
          fail(409, '该项已记录，请重新打开核对');
      } else {
        const now = Date.now();
        if (recheck) item.skippedRecord = { at: item.at, actor: item.actor, note: item.note };
        Object.assign(item, { result: body.result, note, owner, actor: user.name, at: now });
        if (body.result === 'issue') {
          const order = {
            id: randomUUID(),
            eventKey: 'inspection:' + plan.id + '/' + item.modelId,
            assetId: item.physicalId || item.modelId,
            source: '巡检',
            inspectionId: plan.id,
            physicalId: item.physicalId,
            title: item.name + ' · 巡检异常',
            locationText: item.location,
            owner,
            status: 'open',
            startedAtMs: now,
            updatedAtMs: now,
            recoveredAtMs: null,
            revision: 1,
            history: [{ atMs: now, actor: user.name, note, owner, status: 'open' }]
          };
          db.prepare('INSERT INTO orders VALUES (?,?,?)').run(
            order.id,
            order.eventKey,
            JSON.stringify(order)
          );
          item.orderId = order.id;
        }
        summarize(plan);
        if (plan.done === plan.total) plan.finishedAt = now;
        db.prepare('UPDATE inspections SET data=? WHERE id=?').run(JSON.stringify(plan), id);
      }
    } else fail(405, '请求方法无效');
    db.exec('COMMIT');
    res.end(JSON.stringify(plan));
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
