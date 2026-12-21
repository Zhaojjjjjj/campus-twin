import { test, expect } from '@playwright/test';
import { CAMPUS } from '../src/config/campus';
import { createInteriorPlan, getFloorProgram, isCustomFloorProgram, resetFloorProgram, setFloorProgram } from '../src/world/interior-plan';
import { TwinStore } from '../src/data/store';
import {
  analyzePixelsToStats,
  loadSavedCustomFloors,
  parseVisionFloorResponse,
  removeSavedCustomFloor,
  saveCustomFloor,
  synthesizeFloorFromStats
} from '../src/world/photo-floor';

function makeRgba(width: number, height: number, fill: (x: number, y: number) => [number, number, number]): Uint8ClampedArray {
  const buf = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = fill(x, y);
      const i = (y * width + x) * 4;
      buf[i] = r; buf[i + 1] = g; buf[i + 2] = b; buf[i + 3] = 255;
    }
  }
  return buf;
}

test('本地像素分析正确识别暗冷机房与明亮暖调展示空间，并生成合法楼层平面', () => {
  // 1. 暗冷高竖线特征 -> 推断机房
  const rackPixels = makeRgba(64, 48, (x) => (x % 4 < 2 ? [28, 42, 68] : [60, 82, 118]));
  const rackStats = analyzePixelsToStats(rackPixels, 64, 48);
  const rackDraft = synthesizeFloorFromStats([rackStats], CAMPUS.buildings[1]);
  expect(rackDraft.source).toBe('local-offline');
  expect(rackDraft.program.north.some(r => r.kind === 'rack') || rackDraft.program.south.some(r => r.kind === 'rack')).toBe(true);

  // 2. 明亮暖木高饱和特征 -> 推断展陈/会客空间，并能通过 createInteriorPlan 生成完整几何房间
  const warmPixels = makeRgba(64, 48, (_x, y) => (y < 16 ? [242, 232, 214] : y > 32 ? [196, 152, 98] : [214, 158, 92]));
  const warmStats = analyzePixelsToStats(warmPixels, 64, 48);
  const warmDraft = synthesizeFloorFromStats([warmStats, rackStats], CAMPUS.buildings[0]);
  expect(warmDraft.photoCount).toBe(2);
  expect(warmDraft.program.north.length).toBeGreaterThanOrEqual(1);
  expect(warmDraft.program.south.length).toBeGreaterThanOrEqual(1);

  setFloorProgram('A', 2, warmDraft.program);
  expect(isCustomFloorProgram('A', 2)).toBe(true);
  const plan = createInteriorPlan(CAMPUS.buildings[0], 2);
  expect(plan.rooms.length).toBeGreaterThanOrEqual(4);
  resetFloorProgram('A', 2);
  expect(isCustomFloorProgram('A', 2)).toBe(false);
  expect(getFloorProgram('A', 2)?.title).toBe('产品研发与项目协作');
});

test('多模态视觉 API JSON 响应解析支持 markdown 包裹、hex 颜色与越界保护', () => {
  const raw = '```json\n' + JSON.stringify({
    title: '视觉识别研发层',
    brief: '开放办公 / 会议 / 实验',
    spine: 99,
    palette: { wall: '#f2efe6', floor: '#d6dcd4', timber: '#b89464', fabric: '#7f9888', accent: '#2f5f4d' },
    anchor: { kind: 'exhibition', title: '实景展厅', weight: 1, width: 80 },
    north: [
      { kind: 'work', title: '研发办公', weight: 1.8 },
      { kind: 'invalid_kind', title: '兜底房间', weight: 0.1 }
    ],
    south: [
      { kind: 'lab', title: '硬件实验室', weight: 1.5 }
    ]
  }) + '\n```';

  const parsed = parseVisionFloorResponse(raw, CAMPUS.buildings[0]);
  expect(parsed).not.toBeNull();
  expect(parsed!.title).toBe('视觉识别研发层');
  expect(parsed!.palette.accent).toBe(0x2f5f4d);
  expect(parsed!.north[1].kind).toBe('work');
  expect(parsed!.north[1].weight).toBeGreaterThanOrEqual(0.6);
  expect(parsed!.anchor!.width).toBeLessThanOrEqual(12);
  expect(Math.abs(parsed!.spine)).toBeLessThanOrEqual(CAMPUS.buildings[0].d * 0.12 + 0.01);

  expect(parseVisionFloorResponse('not json at all', CAMPUS.buildings[0])).toBeNull();
});

test('localStorage 持久化支持写入、读取、删除及损坏数据隔离', () => {
  const map = new Map<string, string>();
  const mockStorage = {
    get length() { return map.size; },
    clear: () => map.clear(),
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => { map.set(k, v); },
    removeItem: (k: string) => { map.delete(k); }
  } as Storage;

  const base = getFloorProgram('A', 2)!;
  expect(saveCustomFloor('A', 2, { ...base, title: '持久化测试层' }, mockStorage)).toBe(true);
  const loaded = loadSavedCustomFloors(CAMPUS.buildings, mockStorage);
  expect(loaded.get('A:2')?.title).toBe('持久化测试层');

  expect(removeSavedCustomFloor('A', 2, mockStorage)).toBe(true);
  expect(loadSavedCustomFloors(CAMPUS.buildings, mockStorage).size).toBe(0);

  map.set('campus-twin:custom-floors:v1', '{broken-json');
  expect(loadSavedCustomFloors(CAMPUS.buildings, mockStorage).size).toBe(0);
});

test('TwinStore.unregisterFloor 精确清理单层资产与索引，保留电梯及其他楼层', () => {
  const s = new TwinStore();
  s.register({ id: 'A-EL1', type: 'elevator', name: '电梯1', buildingId: 'A', buildingName: 'A座', floorIdx: 0, meta: {} });
  s.register({ id: 'A-F1-L1', type: 'light', name: '1F灯1', buildingId: 'A', buildingName: 'A座', floorIdx: 0, roomId: 'A-F1-R1', meta: {} });
  s.register({ id: 'A-F2-L1', type: 'light', name: '2F灯1', buildingId: 'A', buildingName: 'A座', floorIdx: 1, roomId: 'A-F2-R1', meta: {} });
  s.setState('A-F1-L1', { status: 'alarm', on: true });

  const removed = s.unregisterFloor('A', 0);
  expect(removed).toEqual(['A-F1-L1']);
  expect(s.assets.has('A-F1-L1')).toBe(false);
  expect(s.assets.has('A-EL1')).toBe(true);
  expect(s.assets.has('A-F2-L1')).toBe(true);
  expect(s.countByType('light')).toEqual({ total: 1, warning: 0 });
  expect(s.getAssetsByRoom('A-F1-R1')).toHaveLength(0);
});
