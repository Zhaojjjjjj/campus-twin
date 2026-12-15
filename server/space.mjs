import { modelError, buildingComponents, signModelCalibration } from '../shared/space-model.mjs';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';

const json = (path) => JSON.parse(readFileSync(new URL(path, import.meta.url), 'utf8'));
const base = json('../shared/campus.json');
const programs = json('../shared/floor-programs.json');
const catalog = json('../src/data/model-catalog.json');
const kinds = new Set(
  Object.values(programs)
    .flat()
    .flatMap((p) => [...p.north, ...p.south, p.anchor].filter(Boolean).map((r) => r.kind)),
);
const types = new Set(catalog.catalog.flatMap((b) => b.floors.flatMap((f) => f.rows.map((r) => r[1])))).add(
  'elevator',
);
const fail = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
const between = (n, min, max) => Number.isFinite(n) && n >= min && n <= max;
const text = (s, max) => typeof s === 'string' && s.trim() && s.length <= max && !/[<>\x00-\x1f]/.test(s);
const cache = new WeakMap();

export function initSpace(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS space_versions(id INTEGER PRIMARY KEY,building TEXT NOT NULL,data TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS space_latest ON space_versions(building,id);
    CREATE TABLE IF NOT EXISTS space_drafts(building TEXT PRIMARY KEY,data TEXT NOT NULL)`);
}
export function publishedSpace(db) {
  // Read-only callers can also open legacy databases before their first space edit.
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='space_versions'").get()) return [];
  const version = db.prepare('SELECT max(id) AS n FROM space_versions').get().n;
  if (cache.get(db)?.version === version) return cache.get(db).entries;
  const entries = db
    .prepare(
      'SELECT data FROM space_versions WHERE id IN (SELECT max(id) FROM space_versions GROUP BY building) ORDER BY id',
    )
    .all()
    .map((r) => JSON.parse(r.data));
  cache.set(db, { version, entries });
  return entries;
}
function original(id) {
  const b = base.buildings.find((b) => b.id === id);
  if (!b) return;
  const assets = catalog.catalog
    .find((c) => c.id === id)
    .floors.flatMap((f, floorIdx) =>
      f.rows.map(([id, type, name, roomId, roomName, meta]) => ({
        id,
        type,
        name,
        buildingId: b.id,
        buildingName: b.name,
        floorIdx,
        roomId,
        roomName,
        meta: catalog.meta[meta],
      })),
    );
  return {
    revision: 0,
    building: { ...b, programs: programs[id] },
    assets: [...assets, ...catalog.elevators.filter((a) => a.buildingId === id)],
  };
}
function validate(b, buildings) {
  if (
    !b ||
    !/^[A-Z][A-Z0-9]{0,7}$/.test(b.id) ||
    typeof b.id !== 'string' ||
    !text(b.name, 64) ||
    !text(b.desc, 128) ||
    !base.buildings.some((c) => c.kind === b.kind) ||
    !between(b.w, 30, 80) ||
    !between(b.d, 18, 56) ||
    !between(b.floorH, 3, 7) ||
    !Number.isInteger(b.floors) ||
    !between(b.floors, 1, 24) ||
    !Array.isArray(b.programs) ||
    b.programs.length !== b.floors
  )
    fail(400, '请检查楼栋编号、尺寸、层数和名称');
  if (
    !between(b.x, -base.width / 2 + b.w / 2, base.width / 2 - b.w / 2) ||
    !between(b.z, -base.depth / 2 + b.d / 2, base.depth / 2 - b.d / 2)
  )
    fail(400, '楼栋超出园区边界');
  const importError = modelError(b.imports, b);
  if (importError) fail(400, importError);
  for (const other of buildings)
    if (
      other.id !== b.id &&
      Math.abs(b.x - other.x) < (b.w + other.w) / 2 &&
      Math.abs(b.z - other.z) < (b.d + other.d) / 2
    )
      fail(409, '楼栋与 ' + other.name + ' 重叠');
  for (const p of b.programs) {
    if (
      !p ||
      !text(p.title, 80) ||
      !text(p.brief, 200) ||
      !between(p.spine, -2, 2) ||
      !['north', 'south'].every((side) => Array.isArray(p[side]) && between(p[side].length, 1, 8)) ||
      !['accent', 'fabric', 'timber', 'floor', 'wall'].every(
        (k) => Number.isInteger(p.palette?.[k]) && between(p.palette[k], 0, 0xffffff),
      ) ||
      (p.anchor && !between(p.anchor.width, 4, b.w - 18))
    )
      fail(400, '楼层方案与尺寸不匹配');
    const rooms = [p.anchor, ...p.north, ...p.south].filter(Boolean);
    const ids = new Set();
    for (const [i, r] of rooms.entries()) {
      const key = r.key ?? i + 1;
      if (
        !text(r.title, 80) ||
        !kinds.has(r.kind) ||
        !between(r.weight, 0.1, 30) ||
        !Number.isSafeInteger(key) ||
        key < 1 ||
        ids.has(key)
      )
        fail(400, '房间名称、类型或标识无效');
      ids.add(key);
    }
  }
}
function compile(b, assets, previous, revision) {
  if (!Array.isArray(assets) || assets.length > 30000 || assets.length < b.floors) fail(400, '模型目录无效');
  const ids = new Set(),
    floors = new Set();
  for (const a of assets) {
    if (
      !a ||
      a.buildingId !== b.id ||
      a.buildingName !== b.name ||
      !Number.isInteger(a.floorIdx) ||
      !between(a.floorIdx, 0, b.floors - 1) ||
      !a.meta ||
      typeof a.meta !== 'object' ||
      Array.isArray(a.meta) ||
      Object.entries(a.meta).some(
        ([k, v]) => !text(k, 80) || !(typeof v === 'number' ? Number.isFinite(v) : text(v, 240)),
      ) ||
      (a.roomName && !text(a.roomName, 80)) ||
      !types.has(a.type) ||
      !text(a.name, 200) ||
      !text(a.id, 120) ||
      !(a.type === 'elevator'
        ? [b.id + '-EL1', b.id + '-EL2'].includes(a.id)
        : a.id.startsWith(b.id + '-F' + (a.floorIdx + 1) + '-')) ||
      (a.roomId && !a.roomId.startsWith(b.id + '-F' + (a.floorIdx + 1) + '-R')) ||
      ids.has(a.id)
    )
      fail(400, '设备清单含重复或无效点位');
    ids.add(a.id);
    if (a.type === 'sensor') floors.add(a.floorIdx);
  }
  if (floors.size !== b.floors || !ids.has(b.id + '-EL1') || !ids.has(b.id + '-EL2'))
    fail(400, '模型目录缺少楼层或电梯');
  // Keep point identity with its room, even when an earlier room changes the generator's sequence.
  const groups = new Map();
  const key = (a) => JSON.stringify([a.floorIdx, a.roomId || '', a.type]);
  for (const a of previous?.assets ?? []) {
    const k = key(a);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(a.id);
  }
  const reserved = new Set(previous?.reserved ?? []);
  for (const a of previous?.assets ?? []) reserved.add(a.id);
  const aliases = {};
  for (const a of assets) {
    const raw = a.id;
    const prior = groups.get(key(a))?.shift();
    a.id = prior ?? (reserved.has(raw) ? raw + '-V' + revision : raw);
    a.rawId = raw;
    if (a.id !== raw) aliases[raw] = a.id;
    if (a.type === 'desk') a.meta.工位号 = a.id;
  }
  b.aliases = aliases;
  return [...new Set([...reserved, ...assets.map((a) => a.id)])];
}
function impacts(db, previous, draft) {
  if (!previous) return [];
  const old = previous.building,
    b = draft.building;
  const geometry = ['x', 'z', 'w', 'd', 'floorH', 'kind'].some((k) => old[k] !== b[k]);
  const oldAssets = new Map(previous.assets.map((a) => [a.id, a]));
  const next = new Map(draft.assets.map((a) => [a.id, a]));
  return db
    .prepare('SELECT data FROM physical_assets')
    .all()
    .map((r) => JSON.parse(r.data))
    .filter((asset) => {
      const point = oldAssets.get(asset.modelId);
      if (!point) return false;
      return (
        geometry ||
        !next.has(point.id) ||
        (point.type === 'elevator'
          ? old.floors !== b.floors
          : JSON.stringify(old.programs[point.floorIdx]) !== JSON.stringify(b.programs[point.floorIdx]))
      );
    })
    .map((asset) => ({
      id: asset.id,
      name: asset.name,
      modelId: asset.modelId,
      revision: asset.revision,
      type: oldAssets.get(asset.modelId).type,
    }));
}
function importSummary(model) {
  return {
    floor: model.floor,
    fileName: model.fileName,
    format: model.format,
    sha256: model.provenance?.sha256 ?? null,
    geometrySha256: model.provenance?.geometrySha256 ?? null,
    unitScale: model.provenance?.unitScale ?? null,
    placement: model.placement
      ? {
          x: model.placement.x,
          z: model.placement.z,
          angle: model.placement.angle,
          elevation: model.placement.elevation ?? 0,
        }
      : null,
    calibration: model.calibration
      ? {
          placement: model.calibration.placement,
          rms: model.calibration.rms,
          maxResidual: model.calibration.maxResidual,
          withinTolerance: model.calibration.withinTolerance,
        }
      : null,
  };
}
function importsReview(db, previous, draft) {
  const key = (floor) => (floor === null ? 'appearance' : 'floor:' + floor);
  const label = (floor) => (floor === null ? '整栋外观' : floor + 1 + 'F');
  const oldMap = new Map((previous?.building.imports ?? []).map((m) => [key(m.floor), m]));
  const newMap = new Map((draft.building.imports ?? []).map((m) => [key(m.floor), m]));
  const added = [],
    removed = [],
    changed = [];
  for (const [slot, model] of newMap)
    if (!oldMap.has(slot))
      added.push({ floor: model.floor, fileName: model.fileName, label: label(model.floor) });
  for (const [slot, model] of oldMap)
    if (!newMap.has(slot))
      removed.push({ floor: model.floor, fileName: model.fileName, label: label(model.floor) });
  for (const [slot, model] of newMap) {
    const old = oldMap.get(slot);
    if (old && JSON.stringify(importSummary(old)) !== JSON.stringify(importSummary(model)))
      changed.push({ floor: model.floor, fileName: model.fileName, label: label(model.floor) });
  }
  const touched = new Set(
    [...added, ...removed, ...changed].map((entry) =>
      entry.floor === null ? 'appearance' : 'floor:' + entry.floor,
    ),
  );
  const guids = new Set();
  for (const [slot, model] of [...oldMap, ...newMap])
    if (touched.has(slot))
      for (const component of model.components ?? [])
        if (component?.globalId) guids.add(component.globalId);
  let affectedIfcAssets = [];
  if (guids.size && db.prepare("SELECT 1 FROM sqlite_master WHERE name='physical_assets'").get()) {
    affectedIfcAssets = db
      .prepare(
        "SELECT data FROM physical_assets WHERE json_extract(data,'$.buildingId')=? AND json_extract(data,'$.ifcGlobalId')<>''",
      )
      .all(draft.building.id)
      .map((row) => JSON.parse(row.data))
      .filter((asset) => guids.has(asset.ifcGlobalId))
      .map((asset) => ({
        id: asset.id,
        name: asset.name,
        ifcGlobalId: asset.ifcGlobalId,
        modelId: asset.modelId,
        revision: asset.revision,
      }));
  }
  return { added, removed, changed, affectedIfcAssets };
}
function review(db, previous, draft) {
  const before = new Map(previous?.assets.map((a) => [a.id, a]));
  const after = new Map(draft.assets.map((a) => [a.id, a]));
  const devices = { added: [], removed: [], changed: [] };
  for (const a of after.values()) {
    const old = before.get(a.id);
    if (!old) devices.added.push(a.id);
    else if (old.name !== a.name || old.roomName !== a.roomName || old.roomId !== a.roomId)
      devices.changed.push(a.id);
  }
  for (const id of before.keys()) if (!after.has(id)) devices.removed.push(id);
  const rooms = (building) => {
    const map = new Map();
    building?.programs.forEach((p, i) => {
      [p.anchor, ...p.north, ...p.south].filter(Boolean).forEach((r, j) => {
        map.set(i + 1 + 'F · R' + (r.key ?? j + 1), r.title + ' / ' + r.kind);
      });
    });
    return map;
  };
  const from = rooms(previous?.building),
    to = rooms(draft.building);
  const roomChanges = [...new Set([...from.keys(), ...to.keys()])]
    .filter((id) => from.get(id) !== to.get(id))
    .map((id) => ({ id, from: from.get(id), to: to.get(id) }));
  return {
    ...draft,
    impacts: impacts(db, previous, draft),
    imports: importsReview(db, previous, draft),
    devices,
    roomChanges,
  };
}
export function manageSpace(db, user, method, action, body) {
  if (user.role !== 'admin') fail(403, '仅管理员可管理园区空间');
  const latest = publishedSpace(db);
  const drafts = () =>
    db
      .prepare('SELECT data FROM space_drafts ORDER BY building')
      .all()
      .map((r) => JSON.parse(r.data));
  if (method === 'GET' && !action)
    return {
      drafts: drafts().map((d) =>
        review(db, latest.find((v) => v.building.id === d.building.id) ?? original(d.building.id), d),
      ),
      history: db
        .prepare(
          "SELECT id,building,json_extract(data,'$.revision') revision,json_extract(data,'$.actor') actor,json_extract(data,'$.at') at FROM space_versions ORDER BY id DESC LIMIT 50",
        )
        .all(),
    };
  if (method !== 'POST' || !['draft', 'publish'].includes(action)) fail(405, '空间管理操作无效');
  db.exec('BEGIN IMMEDIATE');
  try {
    const id = body.id;
    if (typeof id !== 'string' || !/^[A-Z][A-Z0-9]{0,7}$/.test(id)) fail(400, '楼栋编号需使用大写字母和数字');
    const current = publishedSpace(db);
    const previous = current.find((v) => v.building.id === id) ?? original(id);
    const existing = db.prepare('SELECT data FROM space_drafts WHERE building=?').get(id);
    let draft = existing && JSON.parse(existing.data);
    if ((draft?.token ?? null) !== body.token || (previous?.revision ?? 0) !== body.base)
      fail(409, '草稿或发布版本已更新，请重新载入');
    const buildings = [
      ...base.buildings.filter((b) => !current.some((c) => c.building.id === b.id)),
      ...current.map((c) => c.building),
    ];
    let result;
    if (action === 'draft') {
      const b = body.building;
      if (b?.id !== id) fail(400, '楼栋编号不一致');
      const published = new Map((previous?.building.imports ?? []).map((m) => [m.floor, m]));
      try {
        for (const model of b.imports ?? [])
          signModelCalibration(model, user.name, Date.now(), published.get(model.floor)?.calibration);
      } catch (error) {
        fail(400, error.message);
      }
      validate(b, buildings);
      const revision = (previous?.revision ?? 0) + 1;
      const reserved = compile(b, body.assets, previous, revision);
      draft = {
        building: b,
        assets: body.assets,
        reserved,
        revision,
        token: randomUUID(),
        base: revision - 1,
      };
      db.prepare('INSERT OR REPLACE INTO space_drafts VALUES(?,?)').run(id, JSON.stringify(draft));
      result = review(db, previous, draft);
    } else {
      if (!draft) fail(404, '请先保存草稿');
      validate(draft.building, buildings);
      const components = buildingComponents(draft.building);
      for (const row of db.prepare(`SELECT id, json_extract(data,'$.ifcGlobalId') guid FROM physical_assets
        WHERE json_extract(data,'$.buildingId')=? AND json_extract(data,'$.ifcGlobalId')<>''`).all(id)) {
        if (!components.has(row.guid)) fail(409, '构件仍绑定资产 ' + row.id + '，请先在实物台账解除绑定');
      }
      const affected = impacts(db, previous, draft),
        moves = body.moves;
      if (!Array.isArray(moves) || moves.length !== affected.length) fail(409, '请逐项确认当前受影响的绑定');
      const points = new Map(draft.assets.map((a) => [a.id, a]));
      const updates = affected.map((asset) => {
        const move = moves.find((m) => m.id === asset.id && m.revision === asset.revision);
        const point = points.get(move?.target);
        if (!move || (move.target !== '__unbind' && (!point || point.type !== asset.type)))
          fail(409, '请为 ' + asset.id + ' 选择有效的同类型点位');
        return { asset, point };
      });
      // Release old keys inside the same transaction so swapping two bindings is possible.
      for (const { asset } of updates)
        db.prepare("UPDATE physical_assets SET data=json_set(data,'$.modelId','') WHERE id=?").run(asset.id);
      for (const { asset, point } of updates) {
        const a = JSON.parse(db.prepare('SELECT data FROM physical_assets WHERE id=?').get(asset.id).data);
        if (point) Object.assign(a, { buildingId: id, floorIdx: point.floorIdx, roomId: point.roomId ?? '' });
        Object.assign(a, {
          modelId: point?.id ?? '',
          revision: a.revision + 1,
          updatedAt: new Date().toISOString(),
        });
        db.prepare('UPDATE physical_assets SET data=? WHERE id=?').run(JSON.stringify(a), a.id);
        db.prepare(
          'INSERT INTO asset_changes(assetId,changedAt,changedBy,reason,snapshot) VALUES(?,?,?,?,?)',
        ).run(a.id, a.updatedAt, user.name, '空间发布 v' + draft.revision, JSON.stringify(a));
      }
      const freeze = db.prepare("UPDATE orders SET data=json_set(data,'$.locationText',?) WHERE id=?");
      const priorPoints = new Map(previous?.assets.map((a) => [a.id, a]));
      for (const r of db
        .prepare(
          `SELECT id,json_extract(data,'$.assetId') assetId FROM orders
        WHERE coalesce(json_extract(data,'$.locationText'),'')='' AND substr(json_extract(data,'$.assetId'),1,?)=?`,
        )
        .all(id.length + 1, id + '-')) {
        const a = priorPoints.get(r.assetId);
        if (a)
          freeze.run(
            [a.buildingName, a.floorIdx + 1 + 'F', a.roomName, a.id].filter(Boolean).join(' · '),
            r.id,
          );
      }
      const { token, base: baseRevision, ...published } = draft;
      Object.assign(published, { actor: user.name, at: Date.now() });
      db.prepare('INSERT INTO space_versions(building,data) VALUES(?,?)').run(id, JSON.stringify(published));
      db.prepare('DELETE FROM space_drafts WHERE building=?').run(id);
      result = { revision: published.revision };
    }
    db.exec('COMMIT');
    return result;
  } catch (e) {
    db.exec('ROLLBACK');
    if (e.errcode === 2067) fail(409, '目标点位已绑定其他实物');
    throw e;
  }
}
