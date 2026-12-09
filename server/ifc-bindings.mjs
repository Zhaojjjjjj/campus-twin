import { modelPoint } from './model-location.mjs';
import { publishedSpace } from './space.mjs';
import { buildingComponents } from '../shared/space-model.mjs';

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}
function space(db, id) {
  const version = publishedSpace(db).find((v) => v.building.id === id);
  return { revision: version?.revision ?? 0, components: buildingComponents(version?.building ?? {}) };
}
const normalize = (value) => value.trim().toUpperCase();

function belongsTo(db, asset, building) {
  const assigned = asset.buildingId || (asset.modelId && modelPoint(asset.modelId, db)?.buildingId);
  return !assigned || assigned === building;
}
function preview(db, building, field, current = space(db, building)) {
  if (!['id', 'externalId'].includes(field)) fail(400, '请选择编号字段');
  const { revision, components } = current;
  const assets = db
    .prepare(
      `SELECT data FROM physical_assets
    WHERE json_extract(data,'$.buildingId') IN (?, '') ORDER BY id`,
    )
    .all(building)
    .map((r) => JSON.parse(r.data))
    .filter((a) => belongsTo(db, a, building));
  const occupied = new Set(
    assets.filter((a) => a.ifcGlobalId && a.buildingId === building).map((a) => a.ifcGlobalId),
  );
  const numbers = new Map(),
    byTag = new Map();
  for (const a of assets) {
    const key = normalize(a[field] || '');
    numbers.set(key, (numbers.get(key) ?? 0) + 1);
  }
  for (const c of components.values()) {
    const key = normalize(c.tag);
    if (key) {
      if (!byTag.has(key)) byTag.set(key, []);
      byTag.get(key).push(c.globalId);
    }
  }
  const rows = assets
    .filter((a) => !a.ifcGlobalId)
    .map((a) => {
      const key = normalize(a[field] || '');
      const matches = byTag.get(key) ?? [];
      let status = 'unmatched',
        suggestion = '';
      if (matches.length > 1 || (matches.length === 1 && numbers.get(key) > 1)) status = 'ambiguous';
      else if (matches.length === 1) {
        if (occupied.has(matches[0])) status = 'occupied';
        else {
          status = 'unique';
          suggestion = matches[0];
        }
      }
      return {
        id: a.id,
        name: a.name,
        number: a[field],
        buildingId: a.buildingId,
        revision: a.revision,
        status,
        suggestion,
      };
    });
  return {
    spaceRevision: revision,
    rows,
    components: [...components.values()].filter((c) => !occupied.has(c.globalId)),
    totalComponents: components.size,
  };
}

export function ifcBindings(db, registry, user, method, params, body) {
  if (user.role !== 'admin') fail(403, '仅管理员可批量绑定 IFC 构件');
  const building = method === 'GET' ? params.get('building') : body.building;
  if (typeof building !== 'string' || !/^[A-Z][A-Z0-9]{0,7}$/.test(building)) fail(400, '请选择楼栋');
  if (method === 'GET') return preview(db, building, params.get('field') || 'id');
  if (method !== 'POST') fail(405, '请求方法无效');
  if (!Array.isArray(body.bindings) || !body.bindings.length) fail(400, '请选择要保存的绑定');
  db.exec('BEGIN IMMEDIATE');
  try {
    const current = space(db, building);
    const { revision, components } = current;
    if (revision !== body.spaceRevision) fail(409, '楼栋已重新发布，请刷新匹配结果');
    const suggestions = new Map();
    if (body.bindings.some((item) => item?.automatic)) {
      for (const row of preview(db, building, body.field, current).rows)
        if (row.suggestion) suggestions.set(row.id, row.suggestion);
    }
    const ids = new Set(),
      targets = new Set();
    for (const item of body.bindings) {
      if (
        !item ||
        typeof item.id !== 'string' ||
        !Number.isSafeInteger(item.revision) ||
        !components.has(item.globalId)
      )
        fail(400, '资产或 IFC 构件无效');
      if (item.automatic && suggestions.get(item.id) !== item.globalId)
        fail(409, item.id + ' 的编号匹配已变化，请重新匹配');
      if (ids.has(item.id) || targets.has(item.globalId)) fail(409, '同一批内的资产和构件必须一一对应');
      ids.add(item.id);
      targets.add(item.globalId);
      const asset = registry.get(item.id);
      if (!asset || asset.revision !== item.revision || asset.ifcGlobalId || !belongsTo(db, asset, building))
        fail(409, item.id + ' 的台账已变更，请刷新匹配结果');
      registry.bindIfc(asset, building, item.globalId, user.name);
    }
    db.exec('COMMIT');
    return { saved: ids.size };
  } catch (error) {
    db.exec('ROLLBACK');
    if (error.errcode === 2067) fail(409, '构件已被其他资产占用，请刷新匹配结果');
    throw error;
  }
}
