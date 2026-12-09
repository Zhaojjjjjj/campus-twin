import { DatabaseSync } from 'node:sqlite';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { orderSchema } from '../server/database.mjs';
import { queryOrders } from '../server/order-query.mjs';

const folder = mkdtempSync(join(tmpdir(), 'twin-order-bench-'));
const db = new DatabaseSync(join(folder, 'orders.sqlite'));
try {
  db.exec(orderSchema);
  const size = 10000,
    start = 1700000000000;
  const insert = db.prepare('INSERT INTO orders VALUES (?,?,?)');
  db.exec('BEGIN');
  for (let i = 0; i < size; i++) {
    const id = 'bench-' + i,
      history = [];
    for (let n = 0; n < 8; n++)
      history.push({
        atMs: start + i + n,
        actor: 'operator',
        owner: '值班班组',
        note: '交接说明 ' + n,
        status: 'open'
      });
    const order = {
      id,
      eventKey: id,
      source: 'bench',
      assetId: 'A-F3-SE-1',
      title: '温度异常',
      owner: '值班班组',
      status: 'open',
      revision: 8,
      startedAtMs: start + i,
      updatedAtMs: start + i + 7,
      recoveredAtMs: null,
      history
    };
    insert.run(id, id, JSON.stringify(order));
  }
  db.exec('COMMIT');
  function measure(fn) {
    const begin = performance.now(),
      value = fn(),
      bytes = Buffer.byteLength(JSON.stringify(value));
    return { ms: Math.round((performance.now() - begin) * 10) / 10, bytes };
  }
  const filter = new URLSearchParams({ status: 'active', q: '值班班组 温度异常' });
  function summary() {
    const page = queryOrders(db, filter);
    assert.equal(page.rows.length, 20);
    assert.equal(page.matched, size);
    return page;
  }
  const legacy = measure(() =>
    db
      .prepare('SELECT data FROM orders ORDER BY rowid DESC')
      .all()
      .map(r => JSON.parse(r.data))
  );
  const firstSummary = measure(summary);
  const warm = Array.from({ length: 5 }, () => measure(summary)).sort((a, b) => a.ms - b.ms)[2];
  console.log(
    JSON.stringify(
      { orders: size, historyEntriesPerOrder: 8, legacy, firstSummary, warmSummaryMedian: warm },
      null,
      2
    )
  );
} finally {
  db.close();
  rmSync(folder, { recursive: true, force: true });
}
