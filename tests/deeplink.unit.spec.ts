import { test, expect } from '@playwright/test';
import { formatDeepLink, parseDeepLink } from '../src/core/deeplink';

test('parseDeepLink 解析有效 hash 并转换 1-based 楼层索引', () => {
  expect(parseDeepLink('#b=A&f=3&r=A-F3-R1&a=A-F3-SE-1')).toEqual({
    buildingId: 'A',
    floorIdx: 2,
    roomId: 'A-F3-R1',
    assetId: 'A-F3-SE-1'
  });
  expect(parseDeepLink('b=B&f=1')).toEqual({ buildingId: 'B', floorIdx: 0 });
  expect(parseDeepLink('#a=A-EL1')).toEqual({ assetId: 'A-EL1' });
});

test('parseDeepLink 忽略空串与畸形输入', () => {
  expect(parseDeepLink('')).toBeNull();
  expect(parseDeepLink('#')).toBeNull();
  expect(parseDeepLink('#f=0')).toBeNull();
  expect(parseDeepLink('#f=-2')).toBeNull();
  expect(parseDeepLink('#f=abc')).toBeNull();
  expect(parseDeepLink('#b=../etc/passwd')).toBeNull();
  expect(parseDeepLink('#b=A&r=bad%20space')).toEqual({ buildingId: 'A' });
  expect(parseDeepLink(`#a=${'X'.repeat(65)}`)).toBeNull();
});

test('formatDeepLink 仅在存在有效字段时输出 hash 并可往返解析', () => {
  expect(formatDeepLink({})).toBe('');
  expect(formatDeepLink({ floorIdx: 2 })).toBe('');
  const hash = formatDeepLink({ buildingId: 'A', floorIdx: 2, roomId: 'A-F3-R1', assetId: 'A-F3-SE-1' });
  expect(hash).toBe('#b=A&f=3&r=A-F3-R1&a=A-F3-SE-1');
  expect(parseDeepLink(hash)).toEqual({
    buildingId: 'A',
    floorIdx: 2,
    roomId: 'A-F3-R1',
    assetId: 'A-F3-SE-1'
  });
  expect(formatDeepLink({ buildingId: 'C' })).toBe('#b=C');
});
