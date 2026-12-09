import { shiftSummary } from './shift.mjs';

export function initRoster(db) {
  db.exec('CREATE TABLE IF NOT EXISTS duty_roster(start INTEGER PRIMARY KEY, data TEXT NOT NULL)');
}

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}

function slot(day, shift) {
  if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day) || !['8','20'].includes(shift))
    fail(400, '请选择日期和班次');
  const start = new Date(day + (shift === '8' ? 'T08:00:00' : 'T20:00:00'));
  const local = new Date(+start - start.getTimezoneOffset() * 60000);
  if (!Number.isFinite(+start) || local.toISOString().slice(0,10) !== day) fail(400, '日期无效');
  const end = new Date(start);
  end.setHours(end.getHours() + 12);
  return {day,shift,start:+start,end:+end};
}

function tasks(summary) {
  return [...summary.incidents, ...summary.claimed, ...summary.orders];
}

export function roster(db, user, staff, method, params, body) {
  let day = params.get('day'), shift = params.get('shift');
  if (method === 'GET' && day === null && shift === null) {
    const today = new Date();
    const hour = today.getHours();
    shift = hour >= 8 && hour < 20 ? '8' : '20';
    if (hour < 8) today.setDate(today.getDate() - 1);
    day = [today.getFullYear(), String(today.getMonth()+1).padStart(2,'0'), String(today.getDate()).padStart(2,'0')].join('-');
  }
  const period = slot(day, shift);
  const read = () => {
    const row = db.prepare('SELECT data FROM duty_roster WHERE start=?').get(period.start);
    return row ? JSON.parse(row.data) : null;
  };
  if (method === 'GET') {
    const first = new Date(period.start);
    first.setHours(0,0,0,0);
    first.setDate(first.getDate() - (first.getDay() + 6) % 7);
    const last = new Date(first);
    last.setDate(last.getDate() + 7);
    const week = db.prepare(`SELECT json_extract(data,'$.day') day,json_extract(data,'$.shift') shift,
      json_extract(data,'$.outgoing') outgoing,json_extract(data,'$.incoming') incoming,
      json_extract(data,'$.status') status FROM duty_roster WHERE start>=? AND start<? ORDER BY start`).all(+first,+last);
    return {period, record:read(), week, user, staff, timezone:Intl.DateTimeFormat().resolvedOptions().timeZone, ended:Date.now() >= period.end};
  }
  if (method !== 'POST') fail(405, '请求方法无效');
  if (user.role === 'viewer') fail(403, '当前账号仅可查看排班');
  db.exec('BEGIN IMMEDIATE');
  try {
    let row = read();
    const now = Date.now();
    if (body.action === 'schedule') {
      if (user.role !== 'admin') fail(403, '仅管理员可排班');
      if (![body.outgoing,body.incoming].every(name => staff.includes(name)) || body.outgoing === body.incoming)
        fail(400, '请选择两个不同的有效值班账号');
      if (row && row.status !== 'scheduled') fail(409, '已交班的排班已锁定');
      if (row?.outgoing !== body.outgoing || row?.incoming !== body.incoming) {
        if (body.revision !== (row?.revision ?? 0)) fail(409, '排班已更新，请刷新');
        row = {...period, outgoing:body.outgoing, incoming:body.incoming, status:'scheduled',
          revision:(row?.revision ?? 0)+1, scheduledBy:user.name, scheduledAt:now};
      }
    } else {
      if (!row) fail(404, '请先安排本班人员');
      if (body.action === 'submit') {
        if (user.name !== row.outgoing) fail(403, '仅本班交班人可签交');
        if (typeof body.note !== 'string' || body.note.trim().length > 1000) fail(400, '交班备注最多 1000 字');
        if (now < row.end) fail(409, '班次结束后可提交交班');
        if (!row.snapshot) {
          if (row.revision !== body.revision) fail(409, '排班已更新，请刷新');
          const snapshot = shiftSummary(db, new URLSearchParams({start:String(row.start),end:String(row.end)}));
          Object.assign(row,{snapshot,note:body.note.trim(),sentBy:user.name,sentAt:now,status:'submitted',revision:row.revision+1});
        } else if (row.note !== body.note.trim()) fail(409, '已签交的记录不可改写');
      } else if (body.action === 'receive') {
        if (user.name !== row.incoming) fail(403, '仅指定接班人可签收');
        if (!row.snapshot) fail(409, '请等待交班人签交');
        // Indices refer to the immutable incident / claimed / order arrays in the signed snapshot.
        const count = tasks(row.snapshot).length;
        const checked = body.checked;
        if (!Array.isArray(checked) || checked.length !== count ||
            !checked.every((v,i) => v === i)) fail(400, '请逐项确认所有交班待办');
        if (row.status !== 'received') {
          if (row.revision !== body.revision) fail(409, '记录已更新，请刷新');
          Object.assign(row,{receivedBy:user.name,receivedAt:now,checked,status:'received',revision:row.revision+1});
        }
      } else fail(400, '未知排班操作');
    }
    db.prepare('INSERT INTO duty_roster VALUES(?,?) ON CONFLICT(start) DO UPDATE SET data=excluded.data')
      .run(row.start,JSON.stringify(row));
    db.exec('COMMIT');
    return row;
  } catch (error) { db.exec('ROLLBACK'); throw error; }
}
