import {test,expect} from '@playwright/test';
import {mkdtemp,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {DatabaseSync} from 'node:sqlite';
import {createServer,type ViteDevServer} from 'vite';
import {openAccounts,manageAccount} from '../server/accounts.mjs';
import {createTelemetryStore} from '../server/telemetry.mjs';
import {initRoster,roster} from '../server/roster.mjs';
import {runBackup} from '../server/backup.mjs';

test('排班、签交与逐项接班，冻结班末现场并恢复双方签认',async({page})=>{
  test.setTimeout(60000);
  const dir=await mkdtemp(join(tmpdir(),'twin-roster-'));
  const file=join(dir,'work.sqlite');
  const old=process.env.TWIN_WORK_ORDERS_FILE;
  const backup = process.env.TWIN_BACKUP_ENABLED;
  process.env.TWIN_BACKUP_ENABLED='false';
  process.env.TWIN_WORK_ORDERS_FILE=file;
  let server:ViteDevServer|undefined;
  try {
    const accounts=await openAccounts(file+'.accounts.sqlite');
    const passwords=new Map();
    for(const [name,role] of [['scheduler','admin'],['out','operator'],['next','operator'],['read','viewer']])
      passwords.set(name,await manageAccount(accounts,'create',name,role));
    accounts.close();
    const day='2025-02-10', start=+new Date(day+'T08:00:00');
    const db=new DatabaseSync(file);
    createTelemetryStore(db,{now:()=>start+1000}).ingest({id:'probe',state:{status:'alarm'}});
    db.close();
    server=await createServer({server:{host:'127.0.0.1',port:0},logLevel:'error'});
    await server.listen();
    const addr=server.resolvedUrls!.local[0];
    const login=async(name:string)=>expect((await page.request.post(addr+'api/work-orders/session',{data:{name,password:passwords.get(name)}})).ok()).toBe(true);
    const path=addr+'api/duty-roster?day='+day+'&shift=8';
    const post=(data:object)=>page.request.post(path,{data});
    await login('scheduler');
    await page.goto(addr);
    await page.getByRole('button',{name:'搜索设备',exact:true}).click();
    await page.locator('#workspace-tab-shift').click();
    const pane=page.locator('#workspace-pane-shift');
    await expect(pane.getByLabel('交班账号')).toBeVisible();
    await pane.getByLabel('班次开始日期').fill(day);
    await pane.locator('select[name=shift]').selectOption('8');
    await pane.getByLabel('交班账号').selectOption('out');
    await pane.getByLabel('接班账号').selectOption('next');
    await pane.getByRole('button',{name:'保存排班'}).click();
    await expect(pane).toContainText('已排班 · 交班人 out');
    expect((await post({action:'schedule',revision:0,outgoing:'scheduler',incoming:'next'})).status()).toBe(409);
    expect((await post({action:'submit',note:'代签',revision:1})).status()).toBe(403);
    await login('out');
    await pane.getByRole('button',{name:'刷新班次'}).click();
    await pane.getByLabel('交班重点').fill('继续跟进探头');
    await pane.getByRole('button',{name:'签交本班记录'}).click();
    await expect(pane).toContainText('继续跟进探头');
    const sent=(await (await page.request.get(path)).json()).record;
    expect(sent.snapshot.incidents).toHaveLength(1);
    expect((await post({action:'submit',revision:1,note:'继续跟进探头'})).ok()).toBe(true);
    await login('next');
    expect((await post({action:'receive',revision:2,checked:[]})).status()).toBe(400);
    await pane.getByRole('button',{name:'刷新班次'}).click();
    await pane.getByRole('checkbox').check();
    await pane.getByRole('button',{name:'签认接班'}).click();
    await expect(pane).toContainText('已核对 1 项');
    expect((await post({action:'receive',revision:2,checked:[0]})).ok()).toBe(true);
    await login('read');
    expect((await post({action:'receive',revision:2,checked:[0]})).status()).toBe(403);
    await runBackup('create',join(dir,'save.json'),undefined,file);
    await runBackup('restore',join(dir,'save.json'),join(dir,'copy.sqlite'));
    const restored=new DatabaseSync(join(dir,'copy.sqlite'));
    const row=JSON.parse(restored.prepare('SELECT data FROM duty_roster').get()!.data as string);
    expect(row).toMatchObject({status:'received',snapshot:sent.snapshot,sentBy:'out',receivedBy:'next',checked:[0]});
    restored.close();
  } finally {
    await server?.close();
    if(backup===undefined) delete process.env.TWIN_BACKUP_ENABLED;
    else process.env.TWIN_BACKUP_ENABLED=backup;
    if(old===undefined) delete process.env.TWIN_WORK_ORDERS_FILE;
    else process.env.TWIN_WORK_ORDERS_FILE=old;
    await rm(dir,{recursive:true,force:true});
  }
});

test('夜班跨日，未来班次可排班且无法提前签交',()=>{
  const db=new DatabaseSync(':memory:');
  try {
    initRoster(db);
    const params=new URLSearchParams({day:'2099-12-31',shift:'20'});
    const admin={name:'plan',role:'admin'}, operator={name:'甲',role:'operator'};
    const staff=['甲','乙'];
    const entry={action:'schedule',revision:0,outgoing:'甲',incoming:'乙'};
    const save=(user:typeof admin,body:object)=>roster(db,user,staff,'POST',params,body);
    expect(()=>save(operator,entry)).toThrow('仅管理员');
    expect(()=>save(admin,{...entry,incoming:'甲'})).toThrow('不同');
    save(admin,entry);
    const view=roster(db,admin,staff,'GET',params,{});
    expect(new Date(view.period.end)).toEqual(new Date('2100-01-01T08:00:00'));
    expect(view.week).toHaveLength(1);
    expect(()=>save(operator,{action:'submit',revision:1,note:''})).toThrow('结束后');
    expect(()=>save({...operator,name:'乙'},{action:'receive',revision:1,checked:[]})).toThrow('等待交班');
  } finally { db.close(); }
});
