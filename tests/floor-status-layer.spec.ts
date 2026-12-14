import { test, expect, type Page } from '@playwright/test';
import type { AssetInfo, AssetState, AssetFreshness } from '../src/data/types';

interface StatusFloor {
  assets: { info: AssetInfo }[];
  group: { userData: { interiorPlan: unknown }; getObjectByName(name: string): any; traverse(callback: (object: any) => void): void };
}
interface TwinDebug {
  store: {
    assets: Map<string, AssetInfo>;
    getState(id: string): AssetState | undefined;
    setState(id: string, state: Partial<AssetState>): boolean;
    getFreshness(id: string): AssetFreshness;
    setStaleAfter(id: string, milliseconds?: number): void;
    bindSource(source: any): void;
  };
  engine: any;
  buildings: { cfg: { id: string }; floors: StatusFloor[] }[];
  showAssetDetail(id: string): boolean;
  enterBuilding(id: string): void;
  context: { mode: string; buildingId?: string; floorIdx: number; roomId: string; selectedId: string | null };
}

declare global {
  interface Window { __twin: TwinDebug }
}

test.beforeEach(async ({ page }) => {
  await page.route('**/@vite/client', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
});

async function ready(page: Page, viewport = { width: 1440, height: 960 }) {
  await page.setViewportSize(viewport);
  await page.goto('/#v1/floor/A/3?time=600');
  await page.waitForFunction(() => Boolean(window.__twin?.engine));
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
}

async function settle(page: Page) {
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

async function markerState(page: Page, ids: string[]) {
  return page.evaluate(ids => {
    const twin = window.__twin;
    const floor = twin.buildings.find(building => building.cfg.id === twin.context.buildingId)!.floors[twin.context.floorIdx];
    const marker = floor.group.getObjectByName('floor-status-markers');
    const freshness = floor.group.getObjectByName('floor-freshness-markers');
    return {
      markerVisible: marker?.visible ?? false,
      markerIds: marker?.userData.assetIds ?? [],
      markerCount: marker?.count ?? 0,
      freshnessVisible: freshness?.visible ?? false,
      ids: ids.map(id => ({ id, status: twin.store.getState(id)?.status ?? 'unknown', stale: twin.store.getFreshness(id).synced && twin.store.getFreshness(id).stale })),
      floorAssetCount: floor.assets.length
    };
  }, ids);
}

test('楼层图层展示业务状态与独立过期标记，只筛状态标记', async ({ page }) => {
  test.setTimeout(90000);
  await ready(page);
  const ids = await page.evaluate(() => {
    const floor = window.__twin.buildings.find(building => building.cfg.id === 'A')!.floors[2];
    return floor.assets.slice(0, 5).map(asset => asset.info.id);
  });
  expect(ids).toHaveLength(5);
  await page.evaluate(() => {
    window.__twin.store.bindSource({
      label: 'isolated test source', kind: 'unknown',
      health: { kind: 'unknown', status: 'degraded' },
      start() {}, stop() {}, command() { return { status: 'failed', reason: 'test source' }; },
      injectAlarm() { return { status: 'failed', reason: 'test source' }; },
      onEvent() { return () => {}; }, onHealth() { return () => {}; }
    });
  });
  await page.evaluate(ids => {
    const store = window.__twin.store;
    store.setState(ids[0], { status: 'online' });
    store.setState(ids[1], { status: 'offline' });
    store.setState(ids[2], { status: 'warning' });
    store.setState(ids[3], { status: 'alarm' });
    store.setStaleAfter(ids[0], 1);
  }, ids);
  await expect.poll(() => page.evaluate(id => window.__twin.store.getFreshness(id).stale, ids[0])).toBe(true);
  await settle(page);

  const markers = await markerState(page, ids);
  expect(markers.markerVisible).toBe(false);
  expect(markers.markerIds).toHaveLength(markers.floorAssetCount);
  expect(new Set(markers.markerIds).size).toBe(markers.floorAssetCount);
  expect(markers.markerCount).toBe(markers.floorAssetCount);

  await page.getByRole('button', { name: '状态图层', exact: true }).click();
  await expect(page.getByRole('button', { name: '状态图层', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-status-total]')).toHaveText('142');
  await expect(page.locator('[data-status-count="alarm"]')).toHaveText('1');
  await expect(page.locator('[data-status-count="warning"]')).toHaveText('1');
  await expect(page.locator('[data-status-count="offline"]')).toHaveText('1');
  await expect(page.locator('[data-status-count="online"]')).toHaveText('1');
  await expect(page.locator('[data-status-count="unknown"]')).toHaveText('138');
  await expect(page.locator('[data-freshness-count="stale"]')).toHaveText('1');
  await expect(page.locator('[data-status-legend="unknown"]')).toContainText('待同步');
  await expect(page.locator('[data-freshness-legend="stale"]')).toContainText('数据过期');
  await settle(page);
  const capturePresentation = () => page.evaluate(() => {
    const twin = window.__twin;
    const floor = twin.buildings.find(building => building.cfg.id === twin.context.buildingId)!.floors[twin.context.floorIdx];
    const marker = floor.group.getObjectByName('floor-status-markers');
    const freshness = floor.group.getObjectByName('floor-freshness-markers');
    const modelVisibility: [string, boolean][] = [];
    floor.group.traverse(object => {
      if (object !== marker && object !== freshness) modelVisibility.push([object.uuid, object.visible]);
    });
    let raycastIsNoop = true;
    try { marker.raycast(new Proxy({}, { get() { throw new Error('unexpected marker raycast'); } }), [], {}); }
    catch { raycastIsNoop = false; }
    return { modelVisibility, memory: { ...twin.engine.renderer.info.memory },
      markerGeometry: marker.geometry.uuid, markerMaterial: marker.material.uuid,
      freshnessGeometry: freshness.geometry.uuid, freshnessMaterial: freshness.material.uuid,
      hasPickData: Boolean(marker.userData.pick), raycastIsNoop };
  });
  const presentationBeforeFilter = await capturePresentation();
  expect(presentationBeforeFilter.hasPickData).toBe(false);
  expect(presentationBeforeFilter.raycastIsNoop).toBe(true);

  await page.getByRole('button', { name: '仅看异常', exact: true }).click();
  const filtered = await page.evaluate(ids => {
    const floor = window.__twin.buildings.find(building => building.cfg.id === window.__twin.context.buildingId)!.floors[window.__twin.context.floorIdx];
    const mesh = floor.group.getObjectByName('floor-status-markers');
    const states = window.__twin.store;
    const matrices = mesh.instanceMatrix.array as Float32Array;
    const visible = new Set<string>();
    for (let i = 0; i < mesh.count; i++) {
      const offset = i * 16;
      if (matrices[offset] !== 0 || matrices[offset + 5] !== 0 || matrices[offset + 10] !== 0) visible.add(mesh.userData.assetIds[i]);
    }
    return { visible: ids.filter(id => visible.has(id)), states: ids.map(id => states.getState(id)?.status ?? 'unknown') };
  }, ids);
  expect(filtered.visible).toEqual(expect.arrayContaining([ids[0], ids[1], ids[2], ids[3]]));
  expect(filtered.visible).not.toContain(ids[4]);
  expect(await page.getByRole('button', { name: '仅看异常', exact: true }).getAttribute('aria-pressed')).toBe('true');
  await page.evaluate(id => window.__twin.store.setStaleAfter(id), ids[0]);
  await expect(page.locator('[data-freshness-count="stale"]')).toHaveText('0');
  await expect.poll(() => page.evaluate(() => {
    const twin = window.__twin;
    const floor = twin.buildings.find(building => building.cfg.id === twin.context.buildingId)!.floors[twin.context.floorIdx];
    const mesh = floor.group.getObjectByName('floor-status-markers');
    return [...mesh.userData.assetIds].filter((id: string, index: number) => {
      const offset = index * 16, matrices = mesh.instanceMatrix.array as Float32Array;
      return matrices[offset] !== 0 || matrices[offset + 5] !== 0 || matrices[offset + 10] !== 0;
    });
  })).not.toContain(ids[0]);
  for (let i = 0; i < 3; i++) {
    await page.getByRole('button', { name: '状态图层', exact: true }).click();
    await page.getByRole('button', { name: '状态图层', exact: true }).click();
  }
  await settle(page);
  expect(await capturePresentation()).toEqual(presentationBeforeFilter);
});

test('图层与过滤不改变相机、房间设备焦点或导航历史', async ({ page }) => {
  test.setTimeout(90000);
  await ready(page);
  await page.locator('#room-select').selectOption('A-F3-R1');
  const targetId = await page.evaluate(() => {
    const floor = window.__twin.buildings.find(building => building.cfg.id === 'A')!.floors[2];
    return floor.assets.find(asset => asset.info.roomId === 'A-F3-R1')!.info.id;
  });
  await page.evaluate(id => window.__twin.showAssetDetail(id), targetId);
  await settle(page);
  const before = await page.evaluate(() => {
    const { engine, context } = window.__twin;
    return {
      position: engine.camera.position.toArray(), quaternion: engine.camera.quaternion.toArray(),
      target: engine.controls.target.toArray(), offset: engine.camera.view ? { ...engine.camera.view } : null,
      context: { ...context }, hash: location.hash, history: history.length
    };
  });
  await page.getByRole('button', { name: '状态图层', exact: true }).click();
  await page.getByRole('button', { name: '仅看异常', exact: true }).click();
  await settle(page);
  const after = await page.evaluate(() => {
    const { engine, context } = window.__twin;
    return {
      position: engine.camera.position.toArray(), quaternion: engine.camera.quaternion.toArray(),
      target: engine.controls.target.toArray(), offset: engine.camera.view ? { ...engine.camera.view } : null,
      context: { ...context }, hash: location.hash, history: history.length
    };
  });
  expect(after).toEqual(before);
});

test('楼层展开快捷键在按钮焦点下不触发', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__twin?.engine));
  await page.evaluate(() => window.__twin.enterBuilding('A'));
  const explode = page.locator('#btn-explode');
  await expect(explode).toBeVisible();
  await explode.focus();
  await page.keyboard.press('e');
  await expect(explode).toHaveAttribute('aria-pressed', 'false');
  await explode.evaluate(button => button.blur());
  await page.keyboard.press('e');
  await expect(explode).toHaveAttribute('aria-pressed', 'true');
});

for (const viewport of [{ width: 390, height: 844 }, { width: 812, height: 375 }]) {
  test(`${viewport.width}×${viewport.height}状态图层控件可见且可命中`, async ({ page }) => {
    await ready(page, viewport);
    async function toggleControls(pressed: boolean) {
      for (const name of ['状态图层', '仅看异常']) {
        const button = page.getByRole('button', { name, exact: true });
        await expect(button).toBeInViewport({ ratio: 1 });
        const bounds = await button.boundingBox();
        expect(bounds?.width).toBeGreaterThanOrEqual(44);
        expect(bounds?.height).toBeGreaterThanOrEqual(44);
        await button.click();
        await expect(button).toHaveAttribute('aria-pressed', String(pressed));
      }
    }
    await toggleControls(true);
    const id = await page.evaluate(() => window.__twin.buildings.find(building => building.cfg.id === 'A')!.floors[2].assets[0].info.id);
    await page.evaluate(assetId => window.__twin.showAssetDetail(assetId), id);
    await expect(page.locator('#detail')).toBeVisible();
    await toggleControls(false);
    await page.getByRole('button', { name: '展开完整信息' }).click();
    await toggleControls(true);
    await expect(page.getByRole('button', { name: '收起完整信息' })).toBeVisible();
  });
}
