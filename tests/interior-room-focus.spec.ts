import { test, expect, type Page } from '@playwright/test';

async function ready(page: Page) {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__twin?.buildings));
}

async function enterSampleFloor(page: Page) {
  await page.evaluate(() => { window.__twin.enterBuilding('A'); window.__twin.enterFloor(2); });
}

const context = (page: Page) => page.evaluate(() => window.__twin.context);

test('选择房间后标题、用途与楼层明确，并可返回楼层总览', async ({ page }) => {
  await ready(page);
  await enterSampleFloor(page);
  const room = await page.evaluate(() => {
    const plan = window.__twin.buildings[0].floors[2].group.userData.interiorPlan;
    return plan.rooms[0];
  });

  await page.locator('#room-select').selectOption(room.id);

  await expect(page.locator('#scene-title')).toHaveText(room.title);
  await expect(page.locator('#scene-subtitle')).toContainText('3F');
  await expect(page.locator('#scene-subtitle')).toContainText('产品研发与项目协作');
  await expect(page.locator('#room-focus-meta')).toContainText('研发办公');
  await expect(page.locator('#btn-room-back')).toBeVisible();

  await page.locator('#btn-room-back').click();
  await expect(page.locator('#room-select')).toHaveValue('');
  await expect(page.locator('#scene-title')).toContainText('产品研发与项目协作');
  await expect(page.locator('#btn-room-back')).toBeHidden();
  expect(await context(page)).toMatchObject({ mode: 'floor', roomId: '' });
});

test('房间近景在场景中高亮当前房间，复用同一对象并随房间切换', async ({ page }) => {
  await ready(page);
  await enterSampleFloor(page);
  const rooms = await page.evaluate(() => window.__twin.buildings[0].floors[2].group.userData.interiorPlan.rooms);
  await page.locator('#room-select').selectOption(rooms[0].id);

  const first = await page.evaluate(async roomId => {
    const THREE = await import('/node_modules/three/build/three.module.js');
    const b = window.__twin.buildings[0];
    const floor = b.floors[2];
    const focus = floor.interior.getObjectByName('room-focus-highlight') as import('three').Group | undefined;
    const box = focus ? new THREE.Box3().setFromObject(focus) : undefined;
    let count = 0;
    floor.interior.traverse((object: import('three').Object3D) => { if (object.name === 'room-focus-highlight') count++; });
    return {
      exists: Boolean(focus), visible: focus?.visible ?? false, uuid: focus?.uuid,
      count, roomId: roomId, origin: { x: b.cfg.x, z: b.cfg.z },
      box: box ? { min: box.min.toArray(), max: box.max.toArray() } : undefined,
      floorY: floor.group.position.y
    };
  }, rooms[0].id);

  expect(first.exists).toBe(true);
  expect(first.visible).toBe(true);
  expect(first.count).toBe(1);
  expect(first.box!.min[0]).toBeCloseTo(first.origin.x + rooms[0].x0, 1);
  expect(first.box!.max[0]).toBeCloseTo(first.origin.x + rooms[0].x1, 1);
  expect(first.box!.min[2]).toBeCloseTo(first.origin.z + rooms[0].z0, 1);
  expect(first.box!.max[2]).toBeCloseTo(first.origin.z + rooms[0].z1, 1);
  expect(first.box!.min[1] - first.floorY).toBeGreaterThan(0.25);
  expect(first.box!.min[1] - first.floorY).toBeLessThan(0.45);

  await page.locator('#room-select').selectOption(rooms[1].id);
  const second = await page.evaluate(async ({ roomId }) => {
    const THREE = await import('/node_modules/three/build/three.module.js');
    const b = window.__twin.buildings[0];
    const floor = b.floors[2];
    const focus = floor.interior.getObjectByName('room-focus-highlight') as import('three').Group | undefined;
    const room = floor.group.userData.interiorPlan.rooms.find((entry: { id: string }) => entry.id === roomId);
    const box = focus ? new THREE.Box3().setFromObject(focus) : undefined;
    return { visible: focus?.visible ?? false, uuid: focus?.uuid, room, origin: { x: b.cfg.x, z: b.cfg.z }, box: box ? { min: box.min.toArray(), max: box.max.toArray() } : undefined };
  }, { roomId: rooms[1].id });

  expect(second.visible).toBe(true);
  expect(second.uuid).toBe(first.uuid);
  expect(second.box!.min[0]).toBeCloseTo(second.origin.x + second.room.x0, 1);
  expect(second.box!.max[0]).toBeCloseTo(second.origin.x + second.room.x1, 1);

  await page.locator('#btn-room-back').click();
  expect(await page.evaluate(() => {
    const floor = window.__twin.buildings[0].floors[2];
    return floor.interior.getObjectByName('room-focus-highlight')?.visible ?? false;
  })).toBe(false);
});

test('房间内定位本房间设备后保留房间感，关闭详情回到同一房间近景', async ({ page }) => {
  await ready(page);
  await enterSampleFloor(page);
  const sample = await page.evaluate(() => {
    const floor = window.__twin.buildings[0].floors[2];
    const plan = floor.group.userData.interiorPlan;
    const room = plan.rooms[0];
    const asset = floor.assets.find((entry: { info: { roomId?: string; type: string } }) => entry.info.roomId === room.id && entry.info.type === 'light');
    return { room, assetId: asset.info.id };
  });

  await page.locator('#room-select').selectOption(sample.room.id);
  await page.evaluate(id => window.__twin.showAssetDetail(id), sample.assetId);
  await expect(page.locator('#detail')).toContainText(sample.assetId);
  expect(await context(page)).toMatchObject({ mode: 'floor', roomId: sample.room.id });
  await expect(page.locator('#room-select')).toHaveValue(sample.room.id);
  await expect(page.locator('#scene-title')).toHaveText(sample.room.title);
  expect(await page.evaluate(() => window.__twin.buildings[0].floors[2].interior.getObjectByName('room-focus-highlight')?.visible ?? false)).toBe(true);
  const selectionStyle = await page.evaluate(() => {
    const marker = window.__twin.engine!.scene.getObjectByName('asset-selection') as import('three').LineSegments & { material: import('three').LineBasicMaterial };
    return { visible: marker.visible, depthTest: marker.material.depthTest, renderOrder: marker.renderOrder };
  });
  expect(selectionStyle.visible).toBe(true);
  expect(selectionStyle.depthTest).toBe(false);
  expect(selectionStyle.renderOrder).toBeGreaterThan(0);

  await page.locator('#detail .d-close').click();
  await expect(page.locator('#detail')).toBeHidden();
  expect(await context(page)).toMatchObject({ mode: 'floor', roomId: sample.room.id });
  await expect(page.locator('#room-select')).toHaveValue(sample.room.id);
  expect(page.url()).toContain(`room=${sample.room.id}`);
  expect(await page.evaluate(() => window.__twin.buildings[0].floors[2].interior.getObjectByName('room-focus-highlight')?.visible ?? false)).toBe(true);
});

test('定位其他房间设备后关闭详情回到楼层总览，不残留原房间', async ({ page }) => {
  await ready(page);
  await enterSampleFloor(page);
  const sample = await page.evaluate(() => {
    const floor = window.__twin.buildings[0].floors[2];
    const plan = floor.group.userData.interiorPlan;
    const room = plan.rooms[0];
    const asset = floor.assets.find((entry: { info: { roomId?: string; type: string } }) => entry.info.roomId && entry.info.roomId !== room.id && entry.info.type === 'light');
    return { room, assetId: asset.info.id };
  });

  await page.locator('#room-select').selectOption(sample.room.id);
  await page.evaluate(id => window.__twin.showAssetDetail(id), sample.assetId);
  await expect(page.locator('#detail')).toContainText(sample.assetId);
  expect(await context(page)).toMatchObject({ mode: 'floor', roomId: '' });

  await page.locator('#detail .d-close').click();
  await expect(page.locator('#detail')).toBeHidden();
  expect(await context(page)).toMatchObject({ mode: 'floor', roomId: '' });
  await expect(page.locator('#room-select')).toHaveValue('');
  await expect(page.locator('#scene-title')).toContainText('产品研发与项目协作');
  expect(await page.evaluate(() => window.__twin.buildings[0].floors[2].interior.getObjectByName('room-focus-highlight')?.visible ?? false)).toBe(false);
});

test('Esc 从房间先回楼层总览，再回楼栋', async ({ page }) => {
  await ready(page);
  await enterSampleFloor(page);
  const room = await page.evaluate(() => window.__twin.buildings[0].floors[2].group.userData.interiorPlan.rooms[0]);
  await page.locator('#room-select').selectOption(room.id);
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());

  await page.keyboard.press('Escape');
  await expect.poll(() => context(page)).toMatchObject({ mode: 'floor', roomId: '' });
  await expect(page.locator('#room-select')).toHaveValue('');

  await page.keyboard.press('Escape');
  await expect.poll(() => context(page)).toMatchObject({ mode: 'building', roomId: '' });
});