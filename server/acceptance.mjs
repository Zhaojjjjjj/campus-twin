import { modelPoint } from './model-location.mjs';

export function initAcceptance(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS device_acceptance(
    assetId TEXT NOT NULL, revision INTEGER NOT NULL, modelId TEXT NOT NULL, source TEXT NOT NULL,
    externalId TEXT NOT NULL, seenMs INTEGER NOT NULL, acceptedMs INTEGER NOT NULL, actor TEXT NOT NULL,
    PRIMARY KEY(assetId,revision))`);
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function inspect(db, registry, columns) {
  const [id, source, externalId, modelId] = columns;
  const row = { id, source, externalId, modelId };
  if (columns.length !== 4 || columns.some(value => !value || value.length > 200))
    return { ...row, issue: '请填写四列完整编号' };
  const asset = registry.get(id);
  const point = modelPoint(modelId,db);
  if (!point) return { ...row, issue: '模型点位不存在' };
  const external = registry.findByExternalId(externalId, source);
  if (external && external.id !== id) return { ...row, issue: '外部编号已绑定其他实物' };
  const bound = db.prepare("SELECT id FROM physical_assets WHERE json_extract(data,'$.modelId')=?").get(modelId);
  if (bound && bound.id !== id) return { ...row, issue: '模型已绑定其他实物' };
  if (!asset) return { ...row, issue: '请先在实物台账登记设备' };
  if (asset.source !== source || asset.externalId !== externalId || asset.modelId !== modelId)
    return { ...row, issue: '清单与实物台账绑定不一致' };
  if (asset.buildingId !== point.buildingId || (point.floorIdx >= 0 && asset.floorIdx !== point.floorIdx) ||
      (asset.roomId && asset.roomId !== point.roomId))
    return { ...row, issue: '实物位置与模型不一致' };
  const sample = db.prepare('SELECT seenMs FROM telemetry_devices WHERE source=? AND identity=? AND externalId=?')
    .get(source, 'asset:' + id, externalId);
  const receipt = db.prepare('SELECT * FROM device_acceptance WHERE assetId=? AND revision=?').get(id, asset.revision);
  return { ...row, location: point.label, revision: asset.revision, seenMs: sample?.seenMs, receipt,
    issue: sample && sample.seenMs >= Date.parse(asset.updatedAt) ? '' : '等待当前绑定的有效上报' };
}

function preview(db, registry, text) {
  if (typeof text !== 'string') fail(400, '请粘贴设备清单');
  const lines = text.split(/\r?\n/).map((line, index) => ({ line: index + 1, columns: line.split('\t').map(s => s.trim()) }))
    .filter(row => row.columns.some(Boolean));
  if (!lines.length || lines.length > 100) fail(400, '每批请输入 1–100 行设备');
  const counts = new Map();
  const keys = ([id, source, external, model]) => [['id', id], ['source', source, external], ['model', model]].map(k => JSON.stringify(k));
  for (const { columns } of lines)
    for (const key of keys(columns)) counts.set(key, (counts.get(key) || 0) + 1);
  return lines.map(({ line, columns }) => {
    const row = inspect(db, registry, columns);
    if (columns.length === 4 && keys(columns).some(key => counts.get(key) > 1)) row.issue = '清单内实物、外部绑定或模型编号重复';
    return { ...row, line };
  });
}

export function handleAcceptance({db, registry, user, req, res, path, body}) {
  const canEdit = user.role !== 'viewer';
  if (req.method === 'GET' && path === '/api/acceptance') {
    const recent = db.prepare(`SELECT r.*,json_extract(a.data,'$.revision') AS currentRevision FROM device_acceptance r
      LEFT JOIN physical_assets a ON a.id=r.assetId ORDER BY acceptedMs DESC,r.rowid DESC LIMIT 30`).all();
    return res.end(JSON.stringify({recent, canEdit}));
  }
  if (req.method !== 'POST') fail(405, '请求方法无效');
  if (path === '/api/acceptance/preview')
    return res.end(JSON.stringify({rows: preview(db, registry, body.text), canEdit}));
  if (path !== '/api/acceptance/confirm') fail(404, '接口不存在');
  if (!canEdit) fail(403, '当前账号仅可查阅验收');
  if (body.locationConfirmed !== true || !Number.isSafeInteger(body.revision)) fail(400, '请先核对现场点位');
  const columns = [body.id, body.source, body.externalId, body.modelId];
  if (!columns.every(v => typeof v === 'string')) fail(400, '验收设备字段无效');
  db.exec('BEGIN IMMEDIATE');
  try {
    const row = inspect(db, registry, columns);
    if (row.issue || row.revision !== body.revision) fail(409, row.issue || '资产已变更，请重新预览');
    if (!row.receipt) db.prepare('INSERT INTO device_acceptance VALUES (?,?,?,?,?,?,?,?)')
      .run(row.id,row.revision,row.modelId,row.source,row.externalId,row.seenMs,Date.now(),user.name);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  res.end(JSON.stringify({ok:true}));
}
