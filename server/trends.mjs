const minute = 60000;
const day = 1440 * minute;

export function createTrendWriter(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS sensor_minutes(
    assetId TEXT NOT NULL, atMs INTEGER NOT NULL, temp REAL, humidity REAL, co2 REAL,
    PRIMARY KEY(assetId,atMs));
    CREATE INDEX IF NOT EXISTS sensor_expiry ON sensor_minutes(atMs)`);
  const save = db.prepare(`INSERT INTO sensor_minutes VALUES(?,?,?,?,?) ON CONFLICT(assetId,atMs)
    DO UPDATE SET temp=coalesce(excluded.temp,temp),humidity=coalesce(excluded.humidity,humidity),co2=coalesce(excluded.co2,co2)`);
  const prune = db.prepare('DELETE FROM sensor_minutes WHERE atMs<?');
  let nextPrune = 0;
  return (asset, metrics, received) => {
    if (received >= nextPrune) {
      prune.run(received - 7 * day);
      nextPrune = received + 3600000;
    }
    if (!asset || !metrics) return;
    const number = (...names) => {
      for (const name of names)
        if (typeof metrics[name] === 'number' && Number.isFinite(metrics[name])) return metrics[name];
      return null;
    };
    const values = [
      number('温度', 'temperature', 'temp'),
      number('湿度', 'humidity'),
      number('CO2', 'CO₂', 'co2')
    ];
    if (values.some((v) => v !== null)) save.run(asset.id, Math.floor(received / minute) * minute, ...values);
  };
}
export function readTrend(db, modelId, now = Date.now()) {
  const asset = db
    .prepare("SELECT id FROM physical_assets WHERE json_extract(data,'$.modelId')=?")
    .get(modelId ?? '');
  if (!modelId || !asset)
    throw Object.assign(new Error('设备尚未绑定实物资产，暂无现场趋势'), { status: 404 });
  const start = Math.floor(now / minute) * minute - day + minute;
  const samples = db
    .prepare(
      'SELECT atMs,temp,humidity,co2 FROM sensor_minutes WHERE assetId=? AND atMs BETWEEN ? AND ? ORDER BY atMs'
    )
    .all(asset.id, start, now);
  const events = db
    .prepare(
      `SELECT m.atMs,m.status FROM incident_moments m JOIN telemetry_events e ON e.id=m.eventId
    WHERE json_extract(e.data,'$.assetId')=? AND m.atMs BETWEEN ? AND ? AND m.status IN ('alarm','warning','offline','online') ORDER BY m.atMs`
    )
    .all(asset.id, start, now);
  return { assetId: asset.id, start, end: now, samples, events };
}
