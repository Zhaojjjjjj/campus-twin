import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { queryBackupHistory } from './backup-status.mjs';
import { csvLine } from '../shared/csv.mjs';

const results = { created: '备份成功', existing: '已有快照校验通过', failed: '备份失败' };
function invalid() { throw Object.assign(new Error('备份历史查询参数无效'), { status: 400 }); }
function integer(params, key, min, max, fallback) {
  const raw = params.get(key);
  if (raw === null) return fallback;
  const value = Number(raw);
  if (!/^-?\d+$/.test(raw) || !Number.isSafeInteger(value) || value < min || value > max) invalid();
  return value;
}

export async function serveBackupHistory(source, params, res) {
  const page = integer(params, 'page', 1, Number.MAX_SAFE_INTEGER, 1);
  const size = integer(params, 'pageSize', 1, 100, 20);
  const from = integer(params, 'from', -8640000000000000, 8640000000000000);
  const until = integer(params, 'until', -8640000000000000, 8640000000000000);
  const result = params.get('result'), snapshot = params.get('snapshot'), format = params.get('format');
  if ((from != null && until != null && from >= until) || (result !== null && !Object.hasOwn(results, result))) invalid();
  if (snapshot !== null && (!/^\d{1,16}(:[0-9a-f-]{36})?$/.test(snapshot) || !Number.isSafeInteger(Number(snapshot.split(':')[0])))) invalid();
  if (format !== null && format !== 'csv') invalid();
  const filters = { from, until, result };
  if (!format) {
    const data = await queryBackupHistory(source, filters, { page, size, snapshot });
    return res.end(JSON.stringify(data));
  }
  let clock;
  try {
    clock = new Intl.DateTimeFormat('zh-CN', { timeZone: params.get('tz') ?? 'UTC', hour12: false,
      year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: '2-digit', second: '2-digit' });
  } catch { invalid(); }
  // Release each read transaction before writing to the client, so a slow export cannot hold up the scheduler.
  const batchSize = 256;
  let batch = await queryBackupHistory(source, filters, { size: batchSize, snapshot, before: null });
  async function* csv() {
    yield '\uFEFF' + csvLine(['检查时间（本地）', '执行结果', '快照时间（本地）', '执行来源', '操作人', '失败原因']);
    for (;;) {
      yield batch.history.map(row => csvLine([clock.format(row.checkedAt), results[row.result],
        row.snapshotAt ? clock.format(row.snapshotAt) : '', row.actor ? '手动重试' : row.origin === 'legacy' ? '升级前记录' : '备份任务',
        row.actor ?? '', row.problem ?? ''])).join('');
      if (batch.history.length < batchSize) return;
      batch = await queryBackupHistory(source, filters, { size: batchSize, snapshot: batch.snapshot, before: batch.history.at(-1).id });
    }
  }
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', 'attachment; filename="backup-history.csv"');
  await pipeline(Readable.from(csv()), res);
}
