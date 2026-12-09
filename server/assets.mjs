import { randomUUID } from 'node:crypto';

const attributes = ['name', 'source', 'externalId', 'buildingId', 'floorIdx', 'roomId', 'modelId'];
const bad = (status, message) => {
  throw Object.assign(new Error(message), { status });
};
export function createAssetRegistry(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS physical_assets(id TEXT PRIMARY KEY, source TEXT NOT NULL, externalId TEXT NOT NULL, data TEXT NOT NULL);
    CREATE UNIQUE INDEX IF NOT EXISTS asset_binding ON physical_assets(source,externalId) WHERE externalId<>'';
    CREATE UNIQUE INDEX IF NOT EXISTS asset_model_binding ON physical_assets(json_extract(data,'$.modelId')) WHERE json_extract(data,'$.modelId')<>'';
    CREATE UNIQUE INDEX IF NOT EXISTS asset_ifc_binding ON physical_assets(json_extract(data,'$.buildingId'),json_extract(data,'$.ifcGlobalId')) WHERE json_extract(data,'$.ifcGlobalId')<>'';
    CREATE TABLE IF NOT EXISTS asset_changes(seq INTEGER PRIMARY KEY,assetId TEXT NOT NULL,changedAt TEXT NOT NULL,changedBy TEXT NOT NULL,reason TEXT NOT NULL,snapshot TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS asset_history_lookup ON asset_changes(assetId,seq)`);
  const parse = (row) => (row ? JSON.parse(row.data) : null);
  const get = (id) => parse(db.prepare('SELECT data FROM physical_assets WHERE id=?').get(id));
  function persist(asset, previousRevision, actor, reason) {
    asset.updatedAt = new Date().toISOString();
    asset.revision = previousRevision + 1;
    const data = JSON.stringify(asset);
    db.prepare(
      'INSERT INTO physical_assets VALUES (?,?,?,?) ON CONFLICT(id) DO UPDATE SET source=excluded.source,externalId=excluded.externalId,data=excluded.data'
    ).run(asset.id, asset.source, asset.externalId, data);
    db.prepare(
      'INSERT INTO asset_changes(assetId,changedAt,changedBy,reason,snapshot) VALUES(?,?,?,?,?)'
    ).run(asset.id, asset.updatedAt, actor, reason, data);
  }
  function save(id, input, actor) {
    const creating = !id;
    if (creating) id = input.id ?? randomUUID();
    if (
      typeof id !== 'string' ||
      !id.trim() ||
      id.length > 128 ||
      /[\/\x00-\x1f]/.test(id) ||
      ['.', '..'].includes(id)
    )
      bad(400, '资产编号无效');
    db.exec('BEGIN IMMEDIATE');
    try {
      const previous = get(id);
      if (creating && previous) bad(409, '资产编号已存在');
      if (!creating && !previous) bad(404, '资产不存在');
      if (input.id !== undefined && input.id !== id) bad(400, '实物编号不可修改');
      if (input.revision !== undefined && input.revision !== previous?.revision)
        bad(409, '资产已更新，请刷新后核对');
      const asset = { id };
      for (const key of attributes) {
        const value = Object.hasOwn(input, key) ? input[key] : previous?.[key];
        if (key === 'floorIdx') {
          if (value != null && (!Number.isSafeInteger(value) || value < 0 || value > 999))
            bad(400, '楼层索引无效');
          asset[key] = value ?? null;
        } else {
          if (value != null && (typeof value !== 'string' || value.length > 200 || /[\x00-\x1f]/.test(value)))
            bad(400, '资产字段格式无效');
          asset[key] = (value ?? '').trim();
        }
      }
      if (!asset.name || Boolean(asset.source) !== Boolean(asset.externalId))
        bad(400, '请填写名称，并成对填写来源和外部编号');
      const reason = input.reason ?? '';
      if (typeof reason !== 'string' || reason.length > 500) bad(400, '变更说明无效');
      if (input.ifcGlobalId !== undefined && input.ifcGlobalId !== '' && input.ifcGlobalId !== previous?.ifcGlobalId)
        bad(400, '请通过 IFC 构件绑定选择目标');
      if (previous?.ifcGlobalId && input.ifcGlobalId !== '') {
        if (asset.buildingId !== previous.buildingId) bad(409, '请先解除 IFC 绑定再变更楼栋');
        asset.ifcGlobalId = previous.ifcGlobalId;
      }
      if (previous && asset.ifcGlobalId === previous.ifcGlobalId && attributes.every((k) => asset[k] === previous[k])) {
        db.exec('COMMIT');
        return previous;
      }
      persist(asset, previous?.revision ?? 0, actor, reason);
      db.exec('COMMIT');
      return asset;
    } catch (error) {
      db.exec('ROLLBACK');
      if (error.errcode === 2067) bad(409, '外部设备或模型对象已绑定其他实物资产');
      throw error;
    }
  }
  return {
    get,
    create: (input, actor) => save(null, input, actor),
    update: save,
    // The batch service holds one write transaction for every row and its audit entry.
    bindIfc: (asset, buildingId, ifcGlobalId, actor) =>
      persist({ ...asset, buildingId, ifcGlobalId }, asset.revision, actor, '绑定 IFC 构件'),
    list: () => db.prepare('SELECT data FROM physical_assets ORDER BY id').all().map(parse),
    findByExternalId: (externalId, source) =>
      parse(
        db.prepare('SELECT data FROM physical_assets WHERE source=? AND externalId=?').get(source, externalId)
      ),
    history: (id) =>
      db
        .prepare(
          'SELECT changedAt,changedBy,reason,snapshot FROM asset_changes WHERE assetId=? ORDER BY seq DESC'
        )
        .all(id)
        .map((e) => ({ ...e, snapshot: JSON.parse(e.snapshot) }))
  };
}

function assetPage(db, params) {
  const page = Number(params.get('page') || 1);
  const floor = params.get('floor');
  const binding = params.get('binding') || '';
  const query = params.get('q') || '';
  if (
    !Number.isSafeInteger(page) ||
    page < 1 ||
    query.length > 512 ||
    (floor && (!/^\d+$/.test(floor) || Number(floor) < 1 || Number(floor) > 1000)) ||
    !['', 'bound', 'unbound'].includes(binding)
  )
    bad(400, '资产筛选条件无效');
  const clauses = [],
    args = [];
  if (floor) {
    clauses.push("json_extract(data,'$.floorIdx')=?");
    args.push(Number(floor) - 1);
  }
  if (params.get('building')) {
    clauses.push("json_extract(data,'$.buildingId')=?");
    args.push(params.get('building'));
  }
  if (params.has('ifcGlobalId')) {
    clauses.push("json_extract(data,'$.ifcGlobalId')=?");
    args.push(params.get('ifcGlobalId'));
  }
  if (binding)
    clauses.push("coalesce(json_extract(data,'$.modelId'),'')" + (binding === 'bound' ? "!=''" : "=''"));
  for (const word of query.trim().toLowerCase().split(/\s+/).filter(Boolean)) {
    clauses.push(`instr(lower(id||' '||source||' '||externalId||' '||json_extract(data,'$.name')||' '||
      json_extract(data,'$.buildingId')||' '||coalesce((json_extract(data,'$.floorIdx')+1)||'F','')||' '||
      json_extract(data,'$.roomId')||' '||json_extract(data,'$.modelId')),?)>0`);
    args.push(word);
  }
  const condition = clauses.length ? ' WHERE ' + clauses.join(' AND ') : '';
  const total = db.prepare('SELECT count(*) AS n FROM physical_assets' + condition).get(...args).n;
  const actualPage = Math.min(page, Math.max(1, Math.ceil(total / 20)));
  const assets = db
    .prepare('SELECT data FROM physical_assets' + condition + ' ORDER BY id LIMIT 20 OFFSET ?')
    .all(...args, (actualPage - 1) * 20)
    .map((row) => JSON.parse(row.data));
  return { assets, total, page: actualPage };
}

export function handleAssets({ db, registry, user, req, res, path, body, params }) {
  const match = /^\/api\/assets(?:\/([^/]+)(?:\/(history))?)?$/.exec(path);
  if (!match) bad(404, '资产接口不存在');
  const [, id, suffix] = match;
  let key;
  try {
    key = id && decodeURIComponent(id);
  } catch {
    bad(400, '资产编号无效');
  }
  let data;
  if (req.method === 'GET') {
    if (key && !registry.get(key)) bad(404, '资产不存在');
    data = !key
      ? { ...(params.has('page') ? assetPage(db, params) : { assets: registry.list() }), role: user.role }
      : suffix
        ? { history: registry.history(key) }
        : { asset: registry.get(key) };
  } else {
    if (user.role !== 'admin') bad(403, '仅管理员可维护资产台账');
    if (req.method === 'POST' && !key) {
      data = { asset: registry.create(body, user.name) };
      res.statusCode = 201;
    } else if (req.method === 'PATCH' && key && !suffix)
      data = { asset: registry.update(key, body, user.name) };
    else bad(405, '请求方法无效');
  }
  res.end(JSON.stringify(data));
}
