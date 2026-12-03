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
  const models = await page.evaluate(() => (window.__twin.buildings ?? []).map(b => {
    let panes = 0;
    b.group.traverse(o => {
      const mesh = o as typeof o & { isInstancedMesh?: boolean; count?: number };
      if (mesh.isInstancedMesh && mesh.name.startsWith('facade-window')) panes += mesh.count ?? 0;
    });
    return { id: b.cfg.id, w: b.cfg.w, d: b.cfg.d, floors: b.floors.length, panes };
  }));
  expect(models).toHaveLength(4);
  expect(models.map(m => [m.id, m.w, m.d, m.floors])).toEqual([
    ['A', 44, 24, 8], ['B', 36, 28, 4], ['C', 32, 22, 6], ['D', 48, 28, 2]
  ]);
  models.forEach(m => expect(m.panes).toBeGreaterThan(50));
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

test('窄屏总览的园区边界完整位于画布内', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page);
  const outside = await page.evaluate(() => {
    const t = window.__twin as typeof window.__twin & { resetView(duration: number): void };
    t.resetView(0);
    const engine = t.engine!;
    engine.scene.updateMatrixWorld(true);
    let outside = 0;
    for (const x of [-121.5, 121.5]) for (const z of [-91.5, 91.5]) {
      const point = engine.controls.target.clone().set(x, -1.3, z).project(engine.camera);
      if (Math.abs(point.x) > 1 || Math.abs(point.y) > 1) outside++;
    }
    return outside;
  });
  expect(outside).toBe(0);
});
