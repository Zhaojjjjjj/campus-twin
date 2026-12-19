import { test, expect } from '@playwright/test';
import { TwinStore } from '../src/data/store';
import type { AssetInfo } from '../src/data/types';

function makeAsset(overrides: Partial<AssetInfo> & Pick<AssetInfo, 'id' | 'type'>): AssetInfo {
  return {
    name: overrides.id,
    meta: {},
    buildingId: 'A',
    buildingName: 'A座·研发中心',
    floorIdx: 2,
    roomId: 'A-F3-R1',
    roomName: '产品研发团队',
    ...overrides
  };
}

test('TwinStore 维护 O(1) 类型统计与告警索引，仅在告警集合变化时触发 onStatsChange', () => {
  const s = new TwinStore();
  let statsEvents = 0;
  const stop = s.onStatsChange(() => { statsEvents++; });

  s.register(makeAsset({ id: 'A-F3-L1', type: 'light' }));
  s.register(makeAsset({ id: 'A-F3-L2', type: 'light', roomId: 'A-F3-R2' }));
  s.register(makeAsset({ id: 'A-F3-SD1', type: 'smokeDetector' }));
  expect(statsEvents).toBe(3);
  expect(s.countByType('light')).toEqual({ total: 2, warning: 0 });
  expect(s.getAssetsByRoom('A-F3-R1').map(a => a.id)).toEqual(['A-F3-L1', 'A-F3-SD1']);
  expect(s.getAssetsByFloor('A', 2)).toHaveLength(3);
  expect(s.getAssetsByBuilding('A')).toHaveLength(3);

  // 普通在线状态更新不触发统计刷新
  statsEvents = 0;
  s.setState('A-F3-L1', { status: 'online', on: true });
  s.setState('A-F3-L1', { status: 'online', on: false });
  expect(statsEvents).toBe(0);

  // 进入 warning 触发一次；重复 warning 不重复触发
  s.setState('A-F3-SD1', { status: 'warning' });
  expect(statsEvents).toBe(1);
  expect(s.countByType('smokeDetector')).toEqual({ total: 1, warning: 1 });
  expect(s.getWarningAssets(['smokeDetector']).map(a => a.id)).toEqual(['A-F3-SD1']);

  s.setState('A-F3-SD1', { status: 'alarm' });
  expect(statsEvents).toBe(1);
  expect(s.countByType('smokeDetector')).toEqual({ total: 1, warning: 1 });

  // 恢复 online 触发一次
  s.setState('A-F3-SD1', { status: 'online' });
  expect(statsEvents).toBe(2);
  expect(s.countByType('smokeDetector')).toEqual({ total: 1, warning: 0 });
  expect(s.getWarningAssets()).toHaveLength(0);

  stop();
});

test('TwinStore 兼容外部直接删除 states 条目', () => {
  const s = new TwinStore();
  s.register(makeAsset({ id: 'A-F3-L1', type: 'light' }));
  s.setState('A-F3-L1', { status: 'warning' });
  expect(s.countByType('light')).toEqual({ total: 1, warning: 1 });

  s.states.delete('A-F3-L1');
  expect(s.countByType('light')).toEqual({ total: 1, warning: 0 });
  expect(s.getWarningAssets(['light'])).toHaveLength(0);
});
