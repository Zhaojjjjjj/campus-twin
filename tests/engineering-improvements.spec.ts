import { test, expect } from '@playwright/test';
import { existsSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { createTelemetryStore } from '../server/telemetry.mjs';
import { startTelemetryCollector } from '../server/telemetry-collector.mjs';

test('性能门禁拒绝不同环境并要求显式回归幅度', async () => {
  expect(existsSync(new URL('../scripts/scene-performance.mjs',import.meta.url))).toBe(true);
  const { percentile, comparePerformance }=await import('../scripts/scene-performance.mjs');
  expect(percentile([10,20,30,40,50],0.5)).toBe(30);
  const baseline={environment:{browser:'same'},metrics:{floorMs:{p50:10,p95:20}}};
  expect(comparePerformance(baseline,baseline,0.2).status).toBe('passed');
  expect(comparePerformance(baseline,{...baseline,environment:{browser:'other'}},0.2).status).toBe('incomparable');
  expect(comparePerformance(baseline,baseline).status).toBe('report-only');
  expect(comparePerformance(baseline,{...baseline,metrics:{floorMs:{p50:15,p95:30}}},0.2).status).toBe('failed');
});

test('控制点配准使用刚体变换并报告独立残差', async () => {
  expect(existsSync(new URL('../shared/model-calibration.mjs',import.meta.url))).toBe(true);
  const { calibrateModel }=await import('../shared/model-calibration.mjs');
  const points=[{source:[0,0,0],target:[3,2,4]},{source:[2,0,0],target:[3,2,6]},{source:[0,0,2],target:[1,2,4]}];
  const fit=calibrateModel(points,0.01);
  expect(fit.placement.x).toBeCloseTo(3); expect(fit.placement.z).toBeCloseTo(4);
  expect(fit.placement.elevation).toBeCloseTo(2); expect(fit.placement.angle).toBeCloseTo(-90);
  expect(fit.rms).toBeLessThan(0.00001); expect(fit.withinTolerance).toBe(true);
  expect(calibrateModel(points).withinTolerance).toBe(null);
  expect(()=>calibrateModel([points[0],points[0],points[1]])).toThrow();
});

test('通知默认关闭且重复异常只产生一个待投事件', async () => {
  expect(existsSync(new URL('../server/notifications.mjs',import.meta.url))).toBe(true);
  const { notificationPolicy, initNotifications, enqueueNotification, dispatchNotifications }=await import('../server/notifications.mjs');
  expect(notificationPolicy({}).enabled).toBe(false);
  expect(()=>notificationPolicy({TWIN_NOTIFICATION_ENABLED:'yes'})).toThrow();
  const db=new DatabaseSync(':memory:');
  try {
    initNotifications(db);
    const event={id:'event-1',assetId:'a',active:true,status:'alarm',source:'local',createdAtMs:1000};
    enqueueNotification(db,event,'opened',1000); enqueueNotification(db,event,'opened',1001);
    expect(db.prepare('SELECT count(*) n FROM notification_outbox').get().n).toBe(1);
    let sent=0;
    await dispatchNotifications(db,{enabled:false},{send:async()=>{sent++;}});
    expect(sent).toBe(0);
  } finally {db.close();}
});

test('采集诊断把消息时间和有效接收时间分开', () => {
  const collector=startTelemetryCollector({ingest(){return {accepted:false,reason:'stale'};}},{});
  try { expect(collector.status()).toHaveProperty('lastAcceptedAtMs'); } finally { collector.stop(); }
});
