import { test, expect } from '@playwright/test';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createTelemetryStore } from '../server/telemetry.mjs';
import { createAssetRegistry } from '../server/assets.mjs';
import { orderSchema } from '../server/database.mjs';
import { initClaims } from '../server/incidents.mjs';
import { notificationPolicy, dispatchNotifications, notificationAdministration, startNotificationWorker } from '../server/notifications.mjs';
import { runBackup } from '../server/backup.mjs';
function fixture() {
  const db=new DatabaseSync(':memory:'); db.exec(orderSchema); initClaims(db);
  const registry=createAssetRegistry(db); registry.create({id:'a',name:'Sensor',source:'test',externalId:'s',buildingId:'A',floorIdx:2,modelId:'A-F3-SE-1'},'admin');
  let time=10000;
  const store=createTelemetryStore(db,{registry,source:'test',now:()=>time});
  const policy={...notificationPolicy({TWIN_NOTIFICATION_ENABLED:'true',TWIN_NOTIFICATION_WEBHOOK_URL:'http://127.0.0.1:1',TWIN_INCIDENT_RESOLVE_MINUTES:'1'}),ackMinutes:1};
  return {db,store,policy,tick:(n:number)=>time=n};
}
test('通知投递租约隔离并在失败后用同一消息编号重试',async()=>{
  const {db,store,policy}=fixture();
  try {
    store.ingest({id:'s',state:{status:'alarm',seq:1}});
    store.ingest({id:'s',state:{status:'alarm',seq:1}});
    expect(db.prepare('SELECT count(*) n FROM notification_outbox').get()!.n).toBe(1);
    let release!:()=>void; const wait=new Promise<void>(r=>release=r); const ids:string[]=[];
    const first=dispatchNotifications(db,policy,{now:13000,send:async(p:any)=>{ids.push(p.messages[0].id);await wait;throw Error('temporary');}});
    expect((await dispatchNotifications(db,policy,{now:13000,send:async()=>{throw Error('must not send');}})).sent).toBe(0);
    release(); await first;
    await dispatchNotifications(db,policy,{now:20000,send:async(p:any)=>{ids.push(p.messages[0].id);}});
    expect(ids).toHaveLength(2); expect(ids[0]).toBe(ids[1]);
    expect(db.prepare('SELECT status FROM notification_outbox').get()!.status).toBe('sent');
  } finally{db.close();}
});
test('维护窗口只延后通知，明确恢复抑制待投且不改业务历史',async()=>{
  const {db,store,policy,tick}=fixture();
  try {
    const event=store.ingest({id:'s',state:{status:'alarm',seq:1}}).event;
    notificationAdministration(db,{name:'admin',role:'admin'},'POST',{action:'maintenance',startMs:9000,endMs:30000,buildingId:'A',reason:'local test'});
    let sent=0;
    await dispatchNotifications(db,policy,{now:13000,send:async()=>{sent++;}});
    expect(sent).toBe(0); expect(store.getEvent(event.id).active).toBe(true);
    tick(15000);store.ingest({id:'s',state:{status:'online',seq:2}});
    await dispatchNotifications(db,policy,{now:31000,send:async()=>{sent++;}});
    expect(sent).toBe(0);expect(db.prepare('SELECT status FROM notification_outbox').get()!.status).toBe('suppressed');
    expect(()=>notificationAdministration(db,{role:'viewer'},'POST',{})).toThrow();
  }finally{db.close();}
});
test('后台投递失败写入结构化错误而不是被静默吞掉，停用时不投递',async()=>{
  const errors:string[]=[]; let calls=0;
  const enabled={...notificationPolicy({TWIN_NOTIFICATION_ENABLED:'true',TWIN_NOTIFICATION_WEBHOOK_URL:'http://127.0.0.1:1'}),enabled:true};
  const stop=startNotificationWorker({} as any,enabled,{dispatch:async()=>{calls++;throw Error('database unavailable');},onError:(error:Error)=>errors.push(error.message)});
  await stop();
  expect(calls).toBe(1); expect(errors).toEqual(['database unavailable']);
  const disabled=notificationPolicy({});
  const stopped=startNotificationWorker({} as any,disabled,{dispatch:async()=>{calls++;},onError:()=>errors.push('unexpected')});
  await stopped(); expect(calls).toBe(1); expect(errors).toEqual(['database unavailable']);
});
test('通知随 v3 备份恢复为人工审核而不是自动外发',async()=>{
  const dir=await mkdtemp(join(tmpdir(),'notification-backup-')); const file=join(dir,'source.sqlite');
  const db=new DatabaseSync(file);db.exec(orderSchema);const registry=createAssetRegistry(db);
  registry.create({id:'a',name:'Sensor',source:'test',externalId:'s',modelId:'A-F3-SE-1'},'admin');
  const store=createTelemetryStore(db,{source:'test',registry,now:()=>10000});store.ingest({id:'s',state:{status:'alarm',seq:1}});
  try{
    const archive=join(dir,'backup.json'),restored=join(dir,'restore.sqlite');
    await runBackup('create',archive,undefined,file);
    expect(JSON.parse(await readFile(archive,'utf8')).version).toBe(3);
    await runBackup('restore',archive,restored);
    const restoredDb=new DatabaseSync(restored);
    try{expect(restoredDb.prepare('SELECT status FROM notification_outbox').get()!.status).toBe('review');}finally{restoredDb.close();}
  }finally{db.close();await rm(dir,{recursive:true,force:true});}
});
