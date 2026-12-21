import { test, expect } from '@playwright/test';
import { CAMPUS } from '../src/config/campus';
import { compileCampusIR, exportCampusIR, validateCampusIR } from '../src/config/campus-ir';
import { buildCampusManifest, buildFloorManifest } from '../src/world/manifest';
import { computeRoomHeatmap, type HeatmapReader } from '../src/world/heatmap';
import { TwinStore } from '../src/data/store';
import { TimelineRecorder } from '../src/data/timeline';
import { SpatialCopilot } from '../src/core/copilot';
import { validateTwinEvent } from '../src/data/validation';
import type { AssetInfo, AssetState, TwinCommand, TwinEvent, TwinSource } from '../src/data/types';

test('P0: 纯数据 CampusManifest 生成精确的 2,117 资产与 98 房间且无需构建 3D 网格', () => {
  const manifest = buildCampusManifest(CAMPUS);
  expect(manifest.buildings).toHaveLength(4);
  expect(manifest.totalRooms).toBe(98);
  expect(manifest.totalAssets).toBe(2117);

  const a3 = buildFloorManifest(CAMPUS.buildings[0], 2);
  expect(a3.plan.id).toBe('A-F3');
  expect(a3.shaftStops).toHaveLength(2);
  expect(a3.assets.some(a => a.id === 'A-F3-L1' && a.type === 'light')).toBe(true);
  expect(a3.assets.some(a => a.id === 'A-F3-SE-1' && a.type === 'sensor')).toBe(true);
  expect(a3.assetPositions.size).toBe(a3.assets.length);
});

test('P1: 空间热力图正确计算温度/CO2/告警，并对过期传感器诚实灰显', () => {
  const sensor: AssetInfo = {
    id: 'B-F2-SE-1', type: 'sensor', name: '机房传感器',
    buildingId: 'B', buildingName: 'B座', floorIdx: 1, roomId: 'B-F2-R1', roomName: '计算资源机房', meta: {}
  };
  const light: AssetInfo = {
    id: 'B-F2-L1', type: 'light', name: '照明1',
    buildingId: 'B', buildingName: 'B座', floorIdx: 1, roomId: 'B-F2-R1', roomName: '计算资源机房', meta: {}
  };
  let state: AssetState = { status: 'online', metrics: { 温度: 29, CO2: 1100 } };
  let stale = false;
  const reader: HeatmapReader = {
    getAssetsByRoom: () => [sensor, light],
    getState: id => (id === sensor.id ? state : { status: 'alarm' }),
    getFreshness: () => ({ synced: true, stale }),
    getSensorMetricFreshness: () => undefined
  };

  const hot = computeRoomHeatmap('temperature', 'B-F2-R1', reader);
  expect(hot.status).toBe('ok');
  expect(hot.value).toBe(29);
  expect(hot.label).toBe('29.0°C');

  const co2 = computeRoomHeatmap('co2', 'B-F2-R1', reader);
  expect(co2.status).toBe('ok');
  expect(co2.value).toBe(1100);

  const alarm = computeRoomHeatmap('alarm', 'B-F2-R1', reader);
  expect(alarm.status).toBe('ok');
  expect(alarm.label).toContain('报警');

  // 传感器过期时必须返回 stale 灰显，不伪造读数
  stale = true;
  const expired = computeRoomHeatmap('temperature', 'B-F2-R1', reader);
  expect(expired.status).toBe('stale');
  expect(expired.label).toBe('数据过期');
  expect(expired.color).toBe(0x9aa29d);
});

test('P2: Campus IR 支持导出、严格校验、编译与非法配置拦截', () => {
  const ir = exportCampusIR(CAMPUS);
  const validated = validateCampusIR(ir);
  expect(validated.ok).toBe(true);
  if (!validated.ok) return;

  const compiled = compileCampusIR(validated.value);
  expect(compiled.campus.name).toBe(CAMPUS.name);
  expect(compiled.campus.buildings).toHaveLength(4);
  expect(Object.keys(compiled.floorPrograms)).toEqual(['A', 'B', 'C', 'D']);

  const bad = validateCampusIR({
    version: 2,
    campus: { name: '', width: -10, depth: 0 },
    buildings: [
      { id: 'A', name: 'A', desc: 'd', x: 0, z: 0, w: 20, d: 20, floors: 2, floorH: 4, kind: 'office' },
      { id: 'A', name: 'Dup', desc: 'd', x: 0, z: 0, w: 20, d: 20, floors: 2, floorH: 4, kind: 'office' }
    ],
    externalModels: [{ buildingId: 'UNKNOWN', url: 'javascript:alert(1)', format: 'obj' }]
  });
  expect(bad.ok).toBe(false);
  if (!bad.ok) {
    expect(bad.errors.length).toBeGreaterThanOrEqual(4);
  }
});

test('P2: 指令 ACK 事务状态机完整覆盖 acked / rejected / timeout 与协议校验', async () => {
  expect(validateTwinEvent({ kind: 'ack', commandId: 'cmd-1', ok: true }).ok).toBe(true);
  expect(validateTwinEvent({ kind: 'ack', commandId: '', ok: true }).ok).toBe(false);

  const testStore = new TwinStore();
  testStore.register({
    id: 'A-F1-L1', type: 'light', name: '1F灯1',
    buildingId: 'A', buildingName: 'A座', floorIdx: 0, meta: {}
  });

  let emitEvent: ((e: TwinEvent) => void) | null = null;
  const sent: TwinCommand[] = [];
  const fakeSource: TwinSource = {
    label: 'FakeWS',
    kind: 'ws',
    health: { kind: 'ws', status: 'connected' },
    start() {},
    stop() {},
    onEvent(cb) { emitEvent = cb; return () => { emitEvent = null; }; },
    injectAlarm() { return { status: 'failed' }; },
    command(cmd) {
      sent.push(cmd);
      return { status: 'sent', commandId: cmd.commandId };
    }
  };
  testStore.bindSource(fakeSource);

  // 1. ACK 成功
  const pAck = testStore.commandWithAck({ type: 'light.toggle', id: 'A-F1-L1' }, { timeoutMs: 500 });
  const cmdId1 = sent[0].commandId!;
  expect(testStore.getTransaction(cmdId1)?.state).toBe('sent');
  emitEvent!({ kind: 'ack', commandId: cmdId1, ok: true, assetId: 'A-F1-L1' });
  const tx1 = await pAck;
  expect(tx1.state).toBe('acked');

  // 2. ACK 拒绝
  const pRej = testStore.commandWithAck({ type: 'light.toggle', id: 'A-F1-L1' }, { timeoutMs: 500 });
  const cmdId2 = sent[1].commandId!;
  emitEvent!({ kind: 'ack', commandId: cmdId2, ok: false, reason: '权限不足', assetId: 'A-F1-L1' });
  const tx2 = await pRej;
  expect(tx2.state).toBe('rejected');
  expect(tx2.reason).toBe('权限不足');

  // 3. ACK 超时
  const tx3 = await testStore.commandWithAck({ type: 'light.toggle', id: 'A-F1-L1' }, { timeoutMs: 40 });
  expect(tx3.state).toBe('timeout');
  expect(testStore.getLatestTransaction('A-F1-L1')?.state).toBe('timeout');
});

test('P3: 4D 时间轴环形缓冲捕获、拖动回放、告警标记与返回实时', () => {
  const testStore = new TwinStore();
  testStore.register({
    id: 'A-F1-S1', type: 'smokeDetector', name: '烟感1',
    buildingId: 'A', buildingName: 'A座', floorIdx: 0, meta: {}
  });
  const applied: Array<string | null> = [];
  const recorder = new TimelineRecorder(testStore, {
    maxFrames: 10,
    onApplyFrame: frame => applied.push(frame ? (frame.states.get('A-F1-S1')?.status ?? 'none') : null)
  });

  testStore.setState('A-F1-S1', { status: 'online' });
  recorder.capture(1000);
  testStore.setState('A-F1-S1', { status: 'alarm' });
  recorder.capture(2000);
  testStore.setState('A-F1-S1', { status: 'online' });
  recorder.capture(3000);

  const st = recorder.getState();
  expect(st.count).toBe(3);
  expect(st.alarmIndices).toEqual([1]);

  recorder.seek(1);
  expect(recorder.getState().replaying).toBe(true);
  expect(applied[applied.length - 1]).toBe('alarm');

  recorder.exitReplay();
  expect(recorder.getState().replaying).toBe(false);
  expect(applied[applied.length - 1]).toBeNull();
  recorder.dispose();
});

test('P3: SpatialCopilot 本地空间工具链正确解析查询并执行定位/热力图指令', async () => {
  const testStore = new TwinStore();
  testStore.register({
    id: 'B-F2-SE-1', type: 'sensor', name: '计算资源机房·环境传感器',
    buildingId: 'B', buildingName: 'B座', floorIdx: 1, roomId: 'B-F2-R1', roomName: '计算资源机房', meta: {}
  });
  testStore.register({
    id: 'A-F3-SE-1', type: 'sensor', name: '研发区·环境传感器',
    buildingId: 'A', buildingName: 'A座', floorIdx: 2, roomId: 'A-F3-R1', roomName: '产品研发团队', meta: {}
  });
  testStore.setState('B-F2-SE-1', { status: 'online', metrics: { 温度: 28.4, CO2: 720 } });
  testStore.setState('A-F3-SE-1', { status: 'online', metrics: { 温度: 22.1, CO2: 490 } });

  const calls: string[] = [];
  const copilot = new SpatialCopilot({
    store: testStore,
    getRooms: () => [
      { id: 'B-F2-R1', title: '计算资源机房', kind: 'rack', buildingId: 'B', buildingName: 'B座', floorIdx: 1 },
      { id: 'A-F3-R1', title: '产品研发团队', kind: 'work', buildingId: 'A', buildingName: 'A座', floorIdx: 2 }
    ],
    navigateToCampus: () => calls.push('campus'),
    navigateToBuilding: id => calls.push(`building:${id}`),
    navigateToFloor: (b, f) => calls.push(`floor:${b}:${f}`),
    navigateToRoom: (b, f, r) => calls.push(`room:${b}:${f}:${r}`),
    navigateToAsset: id => calls.push(`asset:${id}`),
    setHeatmap: mode => calls.push(`heatmap:${mode}`),
    setTimeOfDay: h => calls.push(`time:${h}`),
    toggleTimeline: open => calls.push(`timeline:${open}`)
  });

  const hot = await copilot.ask('B座温度最高的房间并定位');
  expect(hot.answer).toContain('计算资源机房');
  expect(hot.answer).toContain('28.4');
  expect(calls).toContain('asset:B-F2-SE-1');

  const heat = await copilot.ask('打开CO2热力图');
  expect(heat.toolCalls[0]).toEqual({ tool: 'set_heatmap', args: { mode: 'co2' } });
  expect(calls).toContain('heatmap:co2');

  await copilot.ask('飞到A座3楼');
  expect(calls).toContain('floor:A:2');

  await copilot.ask('切换到夜景');
  expect(calls).toContain('time:21');

  await copilot.ask('打开4D时间轴回放');
  expect(calls).toContain('timeline:true');
});
