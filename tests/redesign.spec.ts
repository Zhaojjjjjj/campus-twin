import { test, expect, type Page } from '@playwright/test';
import type { Engine } from '../src/core/engine';
import type { BuildingBuild } from '../src/world/building';
import type { AssetInfo, AssetState } from '../src/data/types';

interface TwinDebug {
  store: {
    assets: Map<string, AssetInfo>;
    getState(id: string): AssetState | undefined;
    alarmActive: boolean;
  };
  engine?: Engine;
  buildings?: BuildingBuild[];
  enterBuilding(id: string): void;
  enterFloor(idx: number): void;
  showAssetDetail(id: string): void;
  goCampus(): void;
}

declare global {
  interface Window { __twin: TwinDebug }
}

async function ready(page: Page) {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__twin?.store));
}

test('暖白工作台提供语义空间导航，模型不被侧栏遮挡', async ({ page }) => {
  await ready(page);
  await expect(page.getByRole('complementary', { name: '空间导航' })).toBeVisible();
  await expect(page.locator('.bld-item')).toHaveCount(4);
  await expect(page.locator('.bld-item').first()).toHaveAttribute('type', 'button');
  const bounds = await page.locator('#scene').boundingBox();
  const side = await page.getByRole('complementary', { name: '空间导航' }).boundingBox();
  expect(bounds).not.toBeNull();
  expect(side).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(side!.x + side!.width - 1);
});

test('四个屏幕空间楼栋标签可进入楼栋、楼层和返回园区', async ({ page }) => {
  await ready(page);
  await expect(page.locator('[data-map-building]')).toHaveCount(4);
  await page.locator('[data-map-building="A"]').click();
  await expect(page.locator('#floor-dock')).toBeVisible();
  await page.locator('#floor-dock button[data-f="2"]').click();
  await expect(page.locator('#crumb')).toContainText('3F');
  await page.getByRole('button', { name: '园区总览', exact: true }).click();
  await expect(page.locator('#floor-dock')).toBeHidden();
  await expect(page.locator('[data-map-building="A"]')).toBeVisible();
});

test('建筑保留米制参数，使用窗格而不是整层条纹', async ({ page }) => {
  await ready(page);
  const result = await page.evaluate(async () => {
    const moduleUrl = '/src/config/campus.ts';
    const { CAMPUS } = await import(moduleUrl);
    return { width: CAMPUS.width, depth: CAMPUS.depth, models: (window.__twin.buildings ?? []).map(b => {
      let panes = 0;
      b.group.traverse(o => {
        const mesh = o as typeof o & { isInstancedMesh?: boolean; count?: number };
        if (mesh.isInstancedMesh && mesh.name.startsWith('facade-window')) panes += mesh.count ?? 0;
      });
      return { id: b.cfg.id, x: b.cfg.x, z: b.cfg.z, w: b.cfg.w, d: b.cfg.d,
        floors: b.floors.length, floorH: b.cfg.floorH, panes,
        position: b.group.position.toArray(), rotation: b.group.rotation.toArray(), scale: b.group.scale.toArray() };
    }) };
  });
  expect([result.width, result.depth]).toEqual([240, 180]);
  expect(result.models).toHaveLength(4);
  expect(result.models.map(m => [m.id, m.x, m.z, m.w, m.d, m.floors, m.floorH])).toEqual([
    ['A', -52, -26, 44, 24, 8, 3.8], ['B', 38, -44, 36, 28, 4, 4.6],
    ['C', 30, 32, 32, 22, 6, 3.6], ['D', -46, 44, 48, 28, 2, 5.2]
  ]);
  result.models.forEach(m => {
    expect(m.panes).toBeGreaterThan(50);
    expect(m.position).toEqual([m.x, 0, m.z]);
    expect(m.rotation).toEqual([0, 0, 0, 'XYZ']);
    expect(m.scale).toEqual([1, 1, 1]);
  });
});

test('进入3F后照明开关同步修改当前楼层的三维灯具', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => {
    window.__twin.enterBuilding('A');
    window.__twin.enterFloor(2);
    window.__twin.showAssetDetail('A-F3-L1');
  });
  const before = await page.evaluate(() => {
    const floor = window.__twin.buildings?.find(b => b.cfg.id === 'A')?.floors[2];
    const light = floor?.instPicks.find(p => p.resolve(0) === 'A-F3-L1');
    const obj = light?.mesh as typeof light.mesh & { instanceColor?: { array: ArrayLike<number> } };
    return obj?.instanceColor ? Array.from(obj.instanceColor.array).slice(0, 3) : null;
  });
  expect(before).not.toBeNull();
  const on = await page.evaluate(() => window.__twin.store.getState('A-F3-L1')?.on);
  await page.locator('#detail .d-actions .btn').first().click();
  const after = await page.evaluate(() => {
    const floor = window.__twin.buildings?.find(b => b.cfg.id === 'A')?.floors[2];
    const light = floor?.instPicks.find(p => p.resolve(0) === 'A-F3-L1');
    const obj = light?.mesh as typeof light.mesh & { instanceColor?: { array: ArrayLike<number> } };
    return {
      on: window.__twin.store.getState('A-F3-L1')?.on,
      color: obj?.instanceColor ? Array.from(obj.instanceColor.array).slice(0, 3) : null,
      mapped: Boolean(light?.mesh.userData.pick?.resolve)
    };
  });
  expect(after.on).toBe(!on);
  expect(after.color).not.toEqual(before);
  expect(after.mapped).toBe(true);
});

test('俯视、重置、昼夜和消防演练保持可操作', async ({ page }) => {
  await ready(page);
  await page.getByRole('button', { name: '俯视', exact: true }).click();
  await expect(page.getByRole('button', { name: '俯视', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: '重置视角', exact: true }).click();
  await page.getByRole('button', { name: '夜景', exact: true }).click();
  await expect(page.locator('#time-slider')).toHaveValue('21');
  await page.locator('#btn-alarm').click();
  await expect(page.locator('#alarm-banner')).toBeVisible();
  await page.locator('#btn-alarm').click();
  await expect(page.locator('#alarm-banner')).toBeHidden();
});

test('窄屏导航可折叠，主要控件无横向溢出', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page);
  await page.getByRole('button', { name: '打开空间导航', exact: true }).click();
  await expect(page.getByRole('complementary', { name: '空间导航' })).toBeVisible();
  await page.locator('.bld-item[data-id="C"]').click();
  await expect(page.locator('#floor-dock')).toBeVisible();
  await page.locator('#floor-dock button[data-f="1"]').click();
  await expect(page.locator('#crumb')).toContainText('2F');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('资产注册与逐层生成设备一致，正常加载没有WebGL遮罩或脚本错误', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await ready(page);
  await expect(page.locator('#webgl-error')).toBeHidden();
  const totals = await page.evaluate(() => ({
    registered: window.__twin.store.assets.size,
    modeled: window.__twin.buildings!.reduce((sum, b) => sum + b.elevatorIds.length + b.floors.reduce((n, f) => n + f.assets.length, 0), 0)
  }));
  expect(totals.registered).toBe(totals.modeled);
  expect(totals.registered).toBeGreaterThan(600);
  await page.waitForTimeout(300);
  expect(errors).toEqual([]);
});

test('房间家具实际加入楼层场景，而不是只有标签与空墙', async ({ page }) => {
  await page.goto('/');
  const furniture = await page.evaluate(async () => {
    const { buildFloor } = await import('/src/world/floor.ts');
    const { CAMPUS } = await import('/src/config/campus.ts');
    const floor = buildFloor(CAMPUS.buildings[0], 2);
    const furniture = floor.interior.getObjectByName('floor-furniture');
    return furniture?.children.length ?? 0;
  });
  expect(furniture).toBeGreaterThan(0);
});

test('鼠标在三维灯具上点击可打开对应设备详情', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => {
    window.__twin.enterBuilding('A');
    window.__twin.enterFloor(2);
  });
  const point = await page.evaluate(() => {
    const t = window.__twin;
    const engine = t.engine!;
    engine.scene.updateMatrixWorld(true);
    engine.camera.updateMatrixWorld(true);
    const floor = t.buildings!.find(b => b.cfg.id === 'A')!.floors[2];
    const light = floor.instPicks.find(p => p.resolve(0) === 'A-F3-L1')!;
    const mesh = light.mesh as typeof light.mesh & { getMatrixAt(i: number, matrix: typeof light.mesh.matrix): void };
    const matrix = mesh.matrix.clone();
    mesh.getMatrixAt(0, matrix);
    const center = mesh.position.clone().setFromMatrixPosition(matrix).applyMatrix4(mesh.matrixWorld).project(engine.camera);
    const rect = engine.renderer.domElement.getBoundingClientRect();
    return { x: rect.left + (center.x + 1) * rect.width / 2, y: rect.top + (1 - center.y) * rect.height / 2 };
  });
  await page.mouse.click(point.x, point.y);
  await expect(page.locator('#detail')).toBeVisible();
  await expect(page.locator('#detail')).toContainText('A-F3-L1');
});

test('夜景标题与实际场景背景保持可读对比', async ({ page }) => {
  await ready(page);
  await page.getByRole('button', { name: '夜景', exact: true }).click();
  const contrast = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = getComputedStyle(document.getElementById('scene-title')!).color;
    ctx.fillRect(0, 0, 1, 1);
    const text = Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
    const background = window.__twin.engine!.scene.background as unknown as { getHexString(): string };
    const hex = background.getHexString();
    const bg = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16));
    const luminance = (rgb: number[]) => rgb.map(c => {
      const v = c / 255;
      return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    }).reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i], 0);
    const a = luminance(text), b = luminance(bg);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
  expect(contrast).toBeGreaterThanOrEqual(4.5);
});

for (const [width, height] of [[1440, 960], [820, 960], [390, 844], [812, 375]]) {
  for (const view of ['透视', '俯视']) {
    test(`${width}×${height}${view}总览和楼栋返回后边界完整位于画布内`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      await ready(page);
      await page.getByRole('button', { name: view, exact: true }).click();
      const outside = () => page.evaluate(async () => {
        const t = window.__twin;
        await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
        const engine = t.engine!;
        engine.scene.updateMatrixWorld(true);
        engine.camera.updateMatrixWorld(true);
        const points = [];
        for (const x of [-121.5, 121.5]) for (const z of [-91.5, 91.5]) points.push([x, -1.3, z]);
        for (const { cfg: b } of t.buildings!) for (const x of [b.x - b.w / 2 - 1, b.x + b.w / 2 + 1]) {
          for (const z of [b.z - b.d / 2 - 1, b.z + b.d / 2 + 1]) points.push([x, b.floors * b.floorH + 5, z]);
        }
        return points.map(([x, y, z]) => engine.controls.target.clone().set(x, y, z).project(engine.camera))
          .filter(p => ![p.x, p.y, p.z].every(Number.isFinite) || Math.abs(p.x) > 1 || Math.abs(p.y) > 1 || Math.abs(p.z) > 1)
          .map(p => p.toArray());
      });
      const expectOverview = async (expectedView: string) => {
        await expect(page.locator('#ui')).toHaveAttribute('data-mode', 'campus');
        await expect(page.getByRole('button', { name: expectedView, exact: true })).toHaveAttribute('aria-pressed', 'true');
        await expect.poll(outside).toEqual([]);
        const vertical = () => page.evaluate(() => {
          const { camera, controls } = window.__twin.engine!;
          return camera.position.clone().sub(controls.target).normalize().y;
        });
        if (expectedView === '俯视') await expect.poll(vertical).toBeGreaterThan(0.99);
        else await expect.poll(vertical).toBeLessThan(0.9);
      };
      await expectOverview(view);
      await page.locator('[data-map-building="A"]').click();
      await expect(page.locator('#ui')).toHaveAttribute('data-mode', 'building');
      await page.getByRole('button', { name: '园区总览', exact: true }).click();
      await expectOverview(view);
      await page.getByRole('button', { name: '重置视角', exact: true }).click();
      await expectOverview('透视');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });
  }
}
