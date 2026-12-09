import { modelLocation } from './model-location.mjs';
import { csvLine } from '../shared/csv.mjs';
import { randomUUID } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
const labels = { open: '处理中', review: '待复核', closed: '已结案' };
const normalize = value =>
  String(value ?? '')
    .normalize('NFKC')
    .toLowerCase();
const initialized = new WeakSet();
const invalid = () => {
  throw Object.assign(new Error('无效的工单查询条件'), { status: 400 });
};

function prepareOrderIndex(db) {
  if (!initialized.has(db)) {
    db.exec(`CREATE TABLE IF NOT EXISTS order_summaries(id TEXT PRIMARY KEY,ord INTEGER NOT NULL,status TEXT,startedMs INTEGER,keywords TEXT,summary TEXT);
      CREATE INDEX IF NOT EXISTS summary_order ON order_summaries(ord);
      CREATE INDEX IF NOT EXISTS summary_status ON order_summaries(status,ord);
      CREATE INDEX IF NOT EXISTS summary_date ON order_summaries(startedMs);
      CREATE INDEX IF NOT EXISTS summary_pending ON order_summaries(id) WHERE summary IS NULL;
      CREATE TRIGGER IF NOT EXISTS summary_insert AFTER INSERT ON orders BEGIN INSERT OR REPLACE INTO order_summaries(id,ord) VALUES(NEW.id,NEW.rowid); END;
      CREATE TRIGGER IF NOT EXISTS summary_update AFTER UPDATE ON orders BEGIN UPDATE order_summaries SET summary=NULL WHERE id=NEW.id; END;
      CREATE TRIGGER IF NOT EXISTS summary_delete AFTER DELETE ON orders BEGIN DELETE FROM order_summaries WHERE id=OLD.id; END;
      INSERT OR IGNORE INTO order_summaries(id,ord) SELECT id,rowid FROM orders`);
  }
  const read =
    db.prepare(`SELECT i.id,json_remove(o.data,'$.history') AS data,json_extract(o.data,'$.history[#-1].note') AS note
    FROM order_summaries i JOIN orders o ON o.id=i.id WHERE i.summary IS NULL LIMIT 128`);
  const save = db.prepare('UPDATE order_summaries SET status=?,startedMs=?,keywords=?,summary=? WHERE id=?');
  for (let batch; (batch = read.all()).length; ) {
    for (const { id, data, note } of batch) {
      const row = JSON.parse(data);
      row.locationText ||= modelLocation(row.assetId);
      row.lastNote = note ?? '';
      const words = [id, row.title, row.owner, row.assetId, row.externalId, row.locationText]
        .map(normalize)
        .join('\n');
      save.run(row.status, row.startedAtMs, words, JSON.stringify(row), id);
    }
  }
}
function filter(params) {
  const where = [],
    values = [];
  const status = params.get('status') || 'all';
  if (status === 'active') where.push("status IN ('open','review')");
  else if (status !== 'all') {
    if (!Object.hasOwn(labels, status)) invalid();
    where.push('status=?');
    values.push(status);
  }
  for (const [name, op] of [
    ['from', '>='],
    ['until', '<']
  ]) {
    if (!params.has(name)) continue;
    const ms = Number(params.get(name));
    if (!Number.isSafeInteger(ms)) invalid();
    where.push('startedMs' + op + '?');
    values.push(ms);
  }
  if (params.has('from') && params.has('until') && Number(params.get('from')) >= Number(params.get('until')))
    invalid();
  const query = params.get('q') || '';
  if (query.length > 512) invalid();
  for (const word of new Set(normalize(query).split(/\s+/).filter(Boolean))) {
    where.push('instr(keywords,?)>0');
    values.push(word);
  }
  return { clause: where.length ? ' WHERE ' + where.join(' AND ') : '', values };
}
export function queryOrders(db, params) {
  const { clause, values } = filter(params);
  const desired = Number(params.get('page') || 1);
  if (!Number.isSafeInteger(desired) || desired < 1) invalid();
  db.exec('BEGIN IMMEDIATE');
  try {
    prepareOrderIndex(db);
    const count = 'SELECT count(*) AS n FROM order_summaries';
    const total = db.prepare(count).get().n;
    const matched = clause ? db.prepare(count + clause).get(...values).n : total;
    const pages = Math.max(1, Math.ceil(matched / 20)),
      page = Math.min(desired, pages);
    const rows = db
      .prepare('SELECT summary FROM order_summaries' + clause + ' ORDER BY ord DESC LIMIT 20 OFFSET ?')
      .all(...values, (page - 1) * 20)
      .map(row => JSON.parse(row.summary));
    db.exec('COMMIT');
    initialized.add(db);
    return { rows, total, matched, page, pages };
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}
export async function streamOrderCsv(db, params, res) {
  const { clause, values } = filter(params);
  let date;
  try {
    date = new Intl.DateTimeFormat('zh-CN', {
      dateStyle: 'short',
      timeStyle: 'medium',
      hour12: false,
      timeZone: params.get('tz') || 'UTC'
    });
  } catch {
    invalid();
  }
  const snapshot = 'export_' + randomUUID().replaceAll('-', '');
  db.exec('BEGIN IMMEDIATE');
  try {
    prepareOrderIndex(db);
    db.exec('CREATE TEMP TABLE ' + snapshot + '(ord INTEGER PRIMARY KEY,summary TEXT NOT NULL)');
    db.prepare('INSERT INTO ' + snapshot + ' SELECT ord,summary FROM order_summaries' + clause).run(
      ...values
    );
    db.exec('COMMIT');
    initialized.add(db);
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  const read = db.prepare('SELECT ord,summary FROM ' + snapshot + ' WHERE ord<? ORDER BY ord DESC LIMIT 128');
  async function* chunks() {
    yield '\uFEFF' +
      csvLine([
        '工单编号',
        '标题',
        '工单状态',
        '负责人或班组',
        '设备编号',
        '设备位置',
        '异常发生时间（本地）',
        '设备恢复时间（本地）',
        '最近交接说明'
      ]);
    let cursor = Number.MAX_SAFE_INTEGER;
    for (let batch; (batch = read.all(cursor)).length; ) {
      yield batch
        .map(({ summary }) => {
          const r = JSON.parse(summary);
          return csvLine([
            r.id,
            r.title,
            labels[r.status],
            r.owner,
            r.assetId,
            r.locationText,
            date.format(r.startedAtMs),
            r.recoveredAtMs == null ? '' : date.format(r.recoveredAtMs),
            r.lastNote
          ]);
        })
        .join('');
      cursor = batch.at(-1).ord;
    }
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  const filename = '工单台账-' + new Date().toISOString().replace(/[:.]/g, '-') + '.csv';
  res.setHeader(
    'Content-Disposition',
    'attachment; filename="work-orders.csv"; filename*=UTF-8\'\'' + encodeURIComponent(filename)
  );
  try {
    await pipeline(Readable.from(chunks()), res);
  } finally {
    db.exec('DROP TABLE temp.' + snapshot);
  }
}
