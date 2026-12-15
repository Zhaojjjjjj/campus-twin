import { notificationPolicy, startNotificationWorker, notificationAdministration } from './notifications.mjs';
import { ifcBindings } from './ifc-bindings.mjs';
import { modelLocation } from './model-location.mjs';
import { initSpace, manageSpace, publishedSpace } from './space.mjs';
import { initRoster, roster } from './roster.mjs';
import { initAcceptance, handleAcceptance } from './acceptance.mjs';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { accountService } from './accounts.mjs';
import { orderFile, orderSchema } from './database.mjs';
import { serveBackupHistory } from './backup-history.mjs';
import { readBackupReport } from './backup-status.mjs';
import { backupPolicy, retryFailedBackup } from './scheduled-backup.mjs';
import { createAssetRegistry, handleAssets } from './assets.mjs';
import { createTelemetryStore } from './telemetry.mjs';
import { startTelemetryCollector } from './telemetry-collector.mjs';
import { handleIncidents } from './incidents.mjs';
import { queryOrders, streamOrderCsv } from './order-query.mjs';
import { snapshot } from './backup.mjs';
import { handleInspections, initInspections } from './inspections.mjs';
import { readTrend } from './trends.mjs';
import { shiftSummary } from './shift.mjs';

function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}
function field(value, max) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) fail(400, '请检查必填字段和内容长度');
  return value.trim();
}
async function payload(req, limit = 16384) {
  if (req.headers['content-type']?.split(';')[0] !== 'application/json') fail(415, '需要 JSON 请求');
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    if (size > limit) fail(413, '提交内容过长');
    chunks.push(chunk);
  }
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString());
    if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  } catch {}
  fail(400, '提交内容无效');
}

export function orderService(filename = orderFile(), server, { env = process.env } = {}) {
  const policy = notificationPolicy(env);
  const accounts = accountService(filename + '.accounts.sqlite');
  let db, registry, telemetry, collector, stopNotifications, closing, closed = false;
  async function database() {
    if (db) return db;
    const { DatabaseSync } = await import('node:sqlite');
    if (closed) throw new Error("工单服务已关闭");
    if (!db) {
      mkdirSync(dirname(filename), { recursive: true, mode: 0o700 });
      const connection = new DatabaseSync(filename);
      try {
        connection.exec('PRAGMA busy_timeout=3000; ' + orderSchema);
        initSpace(connection);
        initRoster(connection);
        initInspections(connection);
        initAcceptance(connection);
        registry = createAssetRegistry(connection);
        telemetry = createTelemetryStore(connection, {registry});
        collector = startTelemetryCollector(telemetry, env);
        stopNotifications = startNotificationWorker(connection, policy);
        db = connection;
      } catch (error) { connection.close(); throw error; }
    }
    return db;
  }
  if (env.TWIN_TELEMETRY_URL) void database().catch(error => console.error('遥测采集启动失败', error.message));
  function close() {
    if (closing) return closing;
    closed = true; collector?.stop();
    closing = (async () => { await stopNotifications?.(); db?.close(); db = undefined; await accounts.close(); })();
    return closing;
  }
  server?.once('close', () => {
    void close().catch(() => console.error(JSON.stringify({ type: 'order-service-close-failed' })));
  });
  const middleware = async (req, res, next) => {
    const path = (req.url ?? '').split('?')[0];
    const match = /^\/api\/work-orders(?:\/([a-zA-Z0-9-]+))?$/.exec(path);
    const operations = /^\/api\/(assets|incidents)(?:\/[^/]+(?:\/(?:history|claim))?)?$/.exec(path);
    const snapshotRoute = path === '/api/telemetry/snapshot';
    const diagnosticRoute = path === '/api/telemetry/diagnostics';
    const notificationRoute = path === '/api/notifications';
    const inspectionRoute = /^\/api\/inspections(?:\/[\w-]+)?$/.test(path);
    const shiftRoute = path === '/api/shift-summary';
    const trendRoute = path === '/api/telemetry/history';
    const acceptanceRoute = /^\/api\/acceptance(?:\/(?:preview|confirm))?$/.test(path);
    const ifcRoute = path === '/api/ifc-bindings';
    const rosterRoute = path === '/api/duty-roster';
    const spaceRoute = /^\/api\/space(?:\/(?:manage|draft|publish))?$/.test(path);
    if (!diagnosticRoute && !notificationRoute && !ifcRoute && !spaceRoute && !rosterRoute && !acceptanceRoute && !match && !operations && !snapshotRoute && !inspectionRoute && !shiftRoute && !trendRoute) return next();
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    try {
      if (req.method !== 'GET' && req.headers.origin && new URL(req.headers.origin).host !== req.headers.host) fail(403, '来源无效');
      if (match?.[1] === 'session') {
        if (req.method === 'GET') return res.end(JSON.stringify(await accounts.current(req) ?? null));
        if (req.method === 'POST') return res.end(JSON.stringify(await accounts.login(req, res, await payload(req))));
        if (req.method === 'DELETE') { await accounts.logout(req, res); return res.end('null'); }
        fail(405, '请求方法无效');
      }
      if (path === '/api/space' && req.method === 'GET') {
        if (!existsSync(filename)) return res.end('[]');
        const versions = publishedSpace(await database());
        return res.end(JSON.stringify(versions.map(({building,assets,revision})=>({building,assets,revision}))));
      }
      const user = await accounts.current(req);
      if (!user && req.method==='GET' && path==='/api/incidents' && new URLSearchParams(req.url.split('?')[1]).get('view')==='overdue') {
        return res.end(JSON.stringify({count:0}));
      }
      if (!user) fail(401, '请先登录工单账号');
      const params = new URLSearchParams((req.url ?? '').split('?')[1]);
      if (notificationRoute) {
        await database();
        const body = req.method === 'POST' ? await payload(req) : {};
        return res.end(JSON.stringify({enabled: policy.enabled, resolveMinutes: policy.resolveMinutes ?? null, ...notificationAdministration(db,user,req.method,body)}));
      }
      if (diagnosticRoute) {
        if(req.method !== 'GET') fail(405,'诊断接口仅支持读取');
        await database();
        const health=collector.status();
        const snapshot=telemetry.modelSnapshot(health.source,health.staleAfterMs);
        const building=params.get('building'), floor=params.get('floor');
        const assets=registry.list().filter(a=>(!building||a.buildingId===building)&&(floor===null||a.floorIdx===Number(floor)));
        const devices=assets.map(a=>{const freshness=snapshot.freshness[a.modelId];return {id:a.id,modelId:a.modelId,source:a.source,buildingId:a.buildingId,floorIdx:a.floorIdx,bound:Boolean(a.modelId&&a.externalId&&a.source),receivedAtMs:freshness?.receivedAtMs??null,stale:Boolean(freshness&&health.staleAfterMs!==undefined&&Date.now()-freshness.receivedAtMs>=health.staleAfterMs),status:snapshot.states[a.modelId]?.status??'unknown'};});
        return res.end(JSON.stringify({health,scope:{building,floor},counts:{registered:devices.length,bound:devices.filter(d=>d.bound).length,sampled:devices.filter(d=>d.receivedAtMs!==null).length,stale:devices.filter(d=>d.stale).length,unknown:devices.filter(d=>d.status==='unknown').length},devices}));
      }
      if (ifcRoute) {
        if (user.role !== 'admin') fail(403, '仅管理员可批量绑定 IFC 构件');
        const body = req.method === 'POST' ? await payload(req, 8*1024*1024) : {};
        const connection = await database();
        return res.end(JSON.stringify(ifcBindings(connection, registry, user, req.method, params, body)));
      }
      if (spaceRoute) {
        if (user.role !== 'admin') fail(403,'仅管理员可管理园区空间');
        const body = req.method==='POST' ? await payload(req, 8*1024*1024) : {};
        const action = path.split('/')[3];
        return res.end(JSON.stringify(manageSpace(await database(),user,req.method,action==='manage'?'':action,body)));
      }
      if (snapshotRoute) {
        if(req.method!=='GET') fail(405,'采集接口只支持读取');
        await database();
        const health=collector.status();
        if(!health.configured || !health.connected) fail(503,'常驻采集尚未连接');
        return res.end(JSON.stringify(telemetry.modelSnapshot(health.source, health.staleAfterMs)));
      }
      if (rosterRoute) {
        const body = req.method === 'POST' ? await payload(req, 1024 * 1024) : {};
        const staff = user.role === 'admin' ? await accounts.dutyStaff() : [];
        return res.end(JSON.stringify(roster(await database(),user,staff,req.method,params,body)));
      }
      if (shiftRoute || trendRoute) {
        if (req.method !== 'GET') fail(405,'接口只支持读取');
        const db = await database();
        return res.end(JSON.stringify(shiftRoute ? shiftSummary(db,params) : readTrend(db,params.get('modelId'))));
      }
      if (operations || inspectionRoute || acceptanceRoute) {
        const db = await database();
        const body = ['POST','PATCH'].includes(req.method) ? await payload(req, path === '/api/acceptance/preview' ? 262144 : undefined) : {};
        const context = {db,registry,user,req,res,path,params,body,health:collector.status()};
        if (acceptanceRoute) return handleAcceptance(context);
        if (inspectionRoute) return handleInspections(context);
        return operations[1] === 'assets' ? handleAssets(context) : handleIncidents(context);
      }
      if (match[1] === 'backup-history') {
        if (user.role !== 'admin') fail(403, '仅管理员可查看备份历史');
        if (req.method !== 'GET') fail(405, '请求方法无效');
        return await serveBackupHistory(filename, params, res);
      }
      if (match[1] === 'backup-status') {
        if (user.role !== 'admin') fail(403, '仅管理员可查看备份状态');
        if (req.method !== 'GET') fail(405, '请求方法无效');
        let scheduling;
        try { scheduling = backupPolicy().enabled ? 'enabled' : 'disabled'; }
        catch { scheduling = 'invalid'; }
        return res.end(JSON.stringify({ scheduling, ...await readBackupReport(filename, params.has('summary') ? 1 : 50) }));
      }
      if (match[1] === 'backup-retry') {
        if (user.role !== 'admin') fail(403, '仅管理员可重试备份');
        if (req.method !== 'POST') fail(405, '请求方法无效');
        const { failureKey } = await payload(req);
        if (typeof failureKey !== 'string' || !failureKey || failureKey.length > 100) fail(400, '请提供当前失败记录的标识');
        await retryFailedBackup(filename, failureKey, user.name);
        return res.end(JSON.stringify({ ok: true }));
      }
      if (match[1] === 'backup') {
        if (req.method !== 'GET') fail(405, '请求方法无效');
        if (user.role !== 'admin') fail(403, '仅管理员可导出备份');
        const backup = snapshot(await database());
        const stamp = backup.createdAt.replace(/[:.]/g, '-');
        res.setHeader('Content-Disposition', `attachment; filename="work-orders-${stamp}.json"`);
        return res.end(JSON.stringify(backup));
      }
      if (match[1] === 'observed-recoveries' && req.method === 'POST') {
        if (user.role === 'viewer') fail(403,'当前账号仅可查阅工单');
        const {events}=await payload(req);
        if (!Array.isArray(events)||events.length>20||events.some(e=>typeof e?.key!=='string'||!Number.isSafeInteger(e.at))) fail(400,'恢复记录格式无效');
        const db=await database();
        const update=db.prepare("UPDATE orders SET data=json_set(data,'$.recoveredAtMs',?) WHERE eventKey=? AND json_extract(data,'$.eventId') IS NULL AND json_extract(data,'$.recoveredAtMs') IS NULL AND json_extract(data,'$.startedAtMs')<=?");
        for(const e of events) update.run(e.at,e.key,e.at);
        return res.end('null');
      }
      if (req.method === 'GET' && !match[1]) {
        const db = await database();
        if (params.get('format') === 'csv') return await streamOrderCsv(db,params,res);
        if (params.get('view') === 'summary') return res.end(JSON.stringify(queryOrders(db,params)));
        const rows = db.prepare('SELECT data FROM orders ORDER BY rowid DESC').all();
        return res.end(JSON.stringify(rows.map(row => JSON.parse(row.data))));
      }
      if (req.method === 'GET' && match[1]) {
        const row = (await database()).prepare('SELECT data FROM orders WHERE id=?').get(match[1]);
        if (!row) fail(404, '工单不存在');
        const order = JSON.parse(row.data);
        if (order.eventId || order.physicalId) order.currentModelId = registry.get(order.assetId)?.modelId || null;
        return res.end(JSON.stringify(order));
      }
      if (!(req.method === 'POST' && !match[1] || req.method === 'PATCH' && match[1])) fail(405, '请求方法无效');
      if (!['operator', 'admin'].includes(user.role)) fail(403, '当前账号仅可查阅工单');
      const body = await payload(req);
      await database();
      if (body.status === 'closed' && user.role !== 'admin') fail(403, '仅管理员可复核结案');
      const now = Date.now();
      db.exec('BEGIN IMMEDIATE');
      let order;
      try {
        if (req.method === 'POST') {
          let event;
          if (body.eventId !== undefined) {
            event = telemetry.getEvent(field(body.eventId, 160));
            if (!event) fail(404, '共享事件不存在');
            if (!event.assetId) fail(409, '事件发生时尚未绑定实物资产');
            Object.assign(body, {assetId:event.assetId, source:event.source, eventKey:'incident:'+event.id,title:event.title,startedAtMs:event.startedAtMs});
          } else if (typeof body.eventKey === 'string' && body.eventKey.startsWith('incident:')) fail(400, '请使用共享事件编号派单');
          if (typeof body.eventKey === 'string' && body.eventKey.startsWith('inspection:')) fail(400,'请从巡检检查项派单');
          const assetId = field(body.assetId, 160), source = field(body.source, 160);
          const eventKey = field(body.eventKey, 240), title = field(body.title, 240);
          const owner = field(body.owner, 80), note = field(body.note, 1000);
          if (!Number.isSafeInteger(body.startedAtMs) || body.startedAtMs <= 0) fail(400, '事件时间无效');
          const existing = db.prepare('SELECT data FROM orders WHERE eventKey=?').get(eventKey);
          if (existing) {
            order = JSON.parse(existing.data);
            const first = order.history[0];
            if (assetId !== order.assetId || source !== order.source || owner !== first.owner || note !== first.note) {
              fail(409, '此事件已派单，请打开交接台账查看现有记录');
            }
          } else {
            const open = db.prepare("SELECT id FROM orders WHERE json_extract(data,'$.assetId')=? AND json_extract(data,'$.source')=? AND json_extract(data,'$.status')!='closed'").get(assetId, source);
            if (open) fail(409, '此设备已有未结工单，请在交接台账继续处理');
            order = { id: randomUUID(), eventKey, assetId, title, source, owner, status: 'open',
              ...(event ? {eventId:event.id, externalId:event.externalId, location:event.location,locationText:[event.location?.buildingId,Number.isInteger(event.location?.floorIdx)?(event.location.floorIdx+1)+'F':'',event.location?.roomId,event.location?.modelId,assetId].filter(Boolean).join(' · ')} :
                body.locationText ? {locationText:field(body.locationText,512)} : {locationText:modelLocation(assetId,db)}),
              startedAtMs: body.startedAtMs, recoveredAtMs: event?.resolvedAtMs ?? null, updatedAtMs: now, revision: 1,
              history: [{ atMs: now, actor: user.name, owner, note, status: 'open' }] };
            db.prepare('INSERT INTO orders VALUES (?,?,?)').run(order.id, eventKey, JSON.stringify(order));
            res.statusCode = 201;
          }
        } else {
          const row = db.prepare('SELECT data FROM orders WHERE id=?').get(match[1]);
          if (!row) fail(404, '工单不存在');
          order = JSON.parse(row.data);
          if ('recoveredAtMs' in body) {
            if (order.eventId) fail(409,'该工单的设备恢复由服务端采集确认');
            if (body.eventKey !== order.eventKey || !Number.isSafeInteger(body.recoveredAtMs) || body.recoveredAtMs < order.startedAtMs) fail(400, '恢复记录与原事件不匹配');
            if (order.recoveredAtMs == null) {
              order.recoveredAtMs = body.recoveredAtMs;
              db.prepare('UPDATE orders SET data=? WHERE id=?').run(JSON.stringify(order), order.id);
            }
          } else {
            if (body.revision !== order.revision) fail(409, '工单已有新记录，请重新打开后核对');
            if (order.status === 'closed') fail(409, '工单已结案');
            const owner = field(body.owner, 80), note = field(body.note, 1000);
            const status = body.status;
            if (!['open', 'review', 'closed'].includes(status) || status === 'closed' && order.status !== 'review') fail(400, '结案前请先提交复核');
            order.owner = owner;
            order.status = status;
            order.history.push({ atMs: now, actor: user.name, owner, note, status });
            order.updatedAtMs = now;
            order.revision++;
            db.prepare('UPDATE orders SET data=? WHERE id=?').run(JSON.stringify(order), order.id);
          }
        }
        db.exec('COMMIT');
      } catch (error) { db.exec('ROLLBACK'); throw error; }
      res.end(JSON.stringify(order));
    } catch (error) {
      if (res.destroyed || res.headersSent) return res.destroy();
      res.statusCode = error.status ?? 503;
      if (!error.status) console.error('工单服务异常', error.message);
      res.end(JSON.stringify({ error: error.status ? error.message : '工单服务暂不可用，请检查服务端数据库及 Node.js 版本' }));
    }
  };
  middleware.initialize = async () => { await accounts.initialize(); await database(); };
  middleware.health = () => ({ready:Boolean(db)&&!closed,collector:collector?.status()});
  middleware.close = close;
  return middleware;
}
