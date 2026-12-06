import { test, expect, type Page } from '@playwright/test';

async function ready(page: Page) {
  await page.route('**/__navigation-fixture', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><html lang="zh-CN"><body>navigation fixture</body></html>'
  }));
  await page.goto('/__navigation-fixture');
  await page.evaluate(async () => {
    const navigation = await import('/src/navigation.ts');
    const catalog = {
      buildings: [{ id: 'A', floors: 8 }, { id: 'B', floors: 4 }],
      assets: new Map([
        ['A-F3-L1', { id: 'A-F3-L1', type: 'light', buildingId: 'A', floorIdx: 2 }],
        ['A-EL1', { id: 'A-EL1', type: 'elevator', buildingId: 'A', floorIdx: 0 }]
      ]),
      hasRoom: (buildingId: string, floorIdx: number, id: string) => id === `${buildingId}-F${floorIdx + 1}-R1`,
      elevatorFloor: (id: string) => id === 'A-EL1' ? 3 : undefined
    };
    (window as any).__navigation = { ...navigation, catalog };
  });
}

test('SpatialView hash使用一基楼层，恢复24:00并保留部署路径和query', async ({ page }) => {
  await ready(page);
  const result = await page.evaluate(() => {
    const nav = (window as any).__navigation;
    const view = {
      version: 1, level: 'floor', buildingId: 'A', floorIdx: 2,
      target: { kind: 'room', id: 'A-F3-R1' }, view: 'top', exploded: false, timeMinutes: 1440
    };
    const hash = nav.encodeSpatialHash(view);
    const decoded = nav.decodeSpatialHash(hash, nav.catalog);
    return { hash, decoded, href: nav.withSpatialHash('/nested/campus/?tenant=x#old', view) };
  });
  expect(result.hash).toBe('#v1/floor/A/3?room=A-F3-R1&view=top&time=1440');
  expect(result.decoded.view).toEqual({
    version: 1, level: 'floor', buildingId: 'A', floorIdx: 2,
    target: { kind: 'room', id: 'A-F3-R1' }, view: 'top', exploded: false, timeMinutes: 1440
  });
  expect(result.href).toBe('/nested/campus/?tenant=x#v1/floor/A/3?room=A-F3-R1&view=top&time=1440');
});

test('普通资产定位以注册空间为准并将非法房间降级为楼层总览', async ({ page }) => {
  await ready(page);
  const result = await page.evaluate(() => {
    const nav = (window as any).__navigation;
    const conflicted = nav.decodeSpatialHash('#v1/floor/B/2?asset=A-F3-L1&view=side&time=2000', nav.catalog);
    const invalidRoom = nav.decodeSpatialHash('#v1/floor/A/3?room=A-F3-R9&time=600', nav.catalog);
    return { conflicted, invalidRoom };
  });
  expect(result.conflicted.view).toMatchObject({ level: 'floor', buildingId: 'A', floorIdx: 2, target: { kind: 'asset', id: 'A-F3-L1' }, view: 'perspective', timeMinutes: 1440 });
  expect(result.conflicted.warning).toBeTruthy();
  expect(result.invalidRoom.view).toMatchObject({ level: 'floor', buildingId: 'A', floorIdx: 2, target: { kind: 'overview' } });
  expect(result.invalidRoom.warning).toBeTruthy();
});

test('电梯深链保留同栋有效楼层，否则采用有效遥测层站或1F', async ({ page }) => {
  await ready(page);
  const result = await page.evaluate(() => {
    const nav = (window as any).__navigation;
    return {
      explicit: nav.decodeSpatialHash('#v1/floor/A/5?asset=A-EL1', nav.catalog),
      telemetry: nav.decodeSpatialHash('#v1/building/A?asset=A-EL1', nav.catalog),
      invalidTelemetry: nav.decodeSpatialHash('#v1/building/B?asset=A-EL1', { ...nav.catalog, elevatorFloor: () => 50 })
    };
  });
  expect(result.explicit.view).toMatchObject({ level: 'floor', buildingId: 'A', floorIdx: 4, target: { kind: 'asset', id: 'A-EL1' } });
  expect(result.telemetry.view).toMatchObject({ level: 'floor', buildingId: 'A', floorIdx: 2 });
  expect(result.invalidTelemetry.view).toMatchObject({ level: 'floor', buildingId: 'A', floorIdx: 0 });
  expect(result.invalidTelemetry.warning).toBeTruthy();
});

test('损坏版本、未知楼栋和越界楼层安全回到最近有效父级', async ({ page }) => {
  await ready(page);
  const result = await page.evaluate(() => {
    const nav = (window as any).__navigation, catalog = nav.catalog;
    return {
      version: nav.decodeSpatialHash('#v9/floor/A/3', catalog),
      building: nav.decodeSpatialHash('#v1/building/X', catalog),
      floor: nav.decodeSpatialHash('#v1/floor/A/99?room=A-F3-R1', catalog),
      malformed: nav.decodeSpatialHash('#v1/floor/%E0%A4%A/3', catalog)
    };
  });
  expect(result.version.view).toMatchObject({ level: 'campus', target: { kind: 'overview' } });
  expect(result.building.view).toMatchObject({ level: 'campus', target: { kind: 'overview' } });
  expect(result.floor.view).toMatchObject({ level: 'building', buildingId: 'A', target: { kind: 'overview' } });
  expect(result.malformed.view).toMatchObject({ level: 'campus', target: { kind: 'overview' } });
  for (const item of Object.values(result) as any[]) expect(item.warning).toBeTruthy();
});

test('规范化拒绝未知结构版本，目标降级保留展示状态且设备不继承楼栋展开', async ({ page }) => {
  await ready(page);
  const result = await page.evaluate(() => {
    const nav = (window as any).__navigation;
    return {
      version: nav.normalizeSpatialView({ version: 2, level: 'building', buildingId: 'A' }, nav.catalog),
      missing: nav.decodeSpatialHash('#v1/floor/A/3?room=missing&view=top&time=1440', nav.catalog),
      asset: nav.decodeSpatialHash('#v1/building/A?asset=A-F3-L1&exploded=1&time=1440', nav.catalog)
    };
  });
  expect(result.version.view.level).toBe('campus');
  expect(result.version.warning).toBeTruthy();
  expect(result.missing.view).toMatchObject({ level: 'floor', floorIdx: 2, target: { kind: 'overview' }, view: 'top', timeMinutes: 1440 });
  expect(result.asset.view).toMatchObject({ level: 'floor', target: { kind: 'asset', id: 'A-F3-L1' }, exploded: false, timeMinutes: 1440 });
});

test('非法一基楼层保留有效楼栋父级，不回园区或重新定位设备', async ({ page }) => {
  await ready(page);
  const result = await page.evaluate(() => {
    const nav = (window as any).__navigation;
    const floors = ['0', '-1', 'NaN', '1.5', 'Infinity', 'invalid', '99'];
    return {
      floors: floors.map(floor => ({
        floor,
        ...nav.decodeSpatialHash(`#v1/floor/A/${floor}?room=A-F3-R1`, nav.catalog)
      })),
      elevator: nav.decodeSpatialHash('#v1/floor/A/0?asset=A-EL1', nav.catalog),
      unknownBuilding: nav.decodeSpatialHash('#v1/floor/missing/0', nav.catalog)
    };
  });
  for (const item of [...result.floors, result.elevator]) {
    expect(item.view).toMatchObject({
      level: 'building', buildingId: 'A', target: { kind: 'overview' },
      view: 'perspective', exploded: false, timeMinutes: 600
    });
    expect(item.view.floorIdx).toBeUndefined();
    expect(item.warning).toBeTruthy();
  }
  expect(result.unknownBuilding.view).toMatchObject({ level: 'campus', target: { kind: 'overview' } });
  expect(result.unknownBuilding.warning).toBeTruthy();
});

test('无效楼层降级保留有效俯视和24:00，规范编码不回写默认展示值', async ({ page }) => {
  await ready(page);
  const result = await page.evaluate(() => {
    const nav = (window as any).__navigation;
    const floors = [undefined, NaN, Infinity, -1, 0.5, 99];
    const normalized = floors.map(floorIdx => nav.normalizeSpatialView({
      version: 1, level: 'floor', buildingId: 'A', floorIdx,
      target: { kind: 'room', id: 'A-F3-R1' }, view: 'top', exploded: false, timeMinutes: 1440
    }, nav.catalog));
    const decoded = nav.decodeSpatialHash('#v1/floor/A/99?room=A-F3-R1&view=top&time=1440', nav.catalog);
    const sanitized = nav.normalizeSpatialView({
      version: 1, level: 'floor', buildingId: 'A', floorIdx: 99,
      target: { kind: 'overview' }, view: 'side', exploded: false, timeMinutes: 2000
    }, nav.catalog);
    return {
      normalized, decoded, sanitized,
      hashes: [...normalized, decoded].map(item => nav.encodeSpatialHash(item.view))
    };
  });
  for (const item of [...result.normalized, result.decoded]) {
    expect(item.view).toMatchObject({
      level: 'building', buildingId: 'A', target: { kind: 'overview' },
      view: 'top', exploded: false, timeMinutes: 1440
    });
    expect(item.view.floorIdx).toBeUndefined();
    expect(item.warning).toBeTruthy();
  }
  expect(result.hashes).toEqual(Array(7).fill('#v1/building/A?view=top&time=1440'));
  expect(result.sanitized.view).toMatchObject({ level: 'building', buildingId: 'A', view: 'perspective', timeMinutes: 1440 });
  expect(result.sanitized.warning).toBeTruthy();
});

test('hash往返规范化且不接受重复或自由文本参数', async ({ page }) => {
  await ready(page);
  const result = await page.evaluate(() => {
    const nav = (window as any).__navigation, catalog = nav.catalog;
    return {
      canonical: nav.decodeSpatialHash('#v1/floor/A/3?time=600&room=A-F3-R1&view=top', catalog),
      duplicate: nav.decodeSpatialHash('#v1/floor/A/3?room=A-F3-R1&room=A-F3-R1', catalog),
      encoded: nav.encodeSpatialHash(nav.decodeSpatialHash('#v1/floor/A/3?time=600&room=A-F3-R1&view=top', catalog).view)
    };
  });
  expect(result.canonical.warning).toBeUndefined();
  expect(result.encoded).toBe('#v1/floor/A/3?room=A-F3-R1&view=top&time=600');
  expect(result.duplicate.view).toMatchObject({ level: 'floor', buildingId: 'A', floorIdx: 2, target: { kind: 'overview' } });
  expect(result.duplicate.warning).toBeTruthy();
});
