import { test, expect, type Page } from '@playwright/test';

async function ready(page: Page, hash = '') {
  await page.goto(`/${hash}`);
  await page.waitForFunction(() => Boolean(window.__twin?.engine));
}

const context = (page: Page) => page.evaluate(() => (window.__twin as any).context);

test('设备深链进入登记楼层，恢复视角和24:00且刷新后仍可操作', async ({ page }) => {
  await ready(page, '#v1/floor/B/2?asset=A-F3-L1&view=top&time=1440');
  await expect(page.locator('#detail')).toContainText('A-F3-L1');
  expect(await context(page)).toMatchObject({ mode: 'floor', buildingId: 'A', floorIdx: 2, view: 'top', selectedId: 'A-F3-L1', timeMinutes: 1440 });
  await expect(page.locator('#time-val')).toHaveText('24:00');
  await expect(page.locator('#navigation-notice')).toContainText('登记位置');
  await expect(page).toHaveURL(/#v1\/floor\/A\/3\?asset=A-F3-L1&view=top&time=1440$/);
  await page.reload();
  await expect(page.locator('#detail')).toContainText('A-F3-L1');
  await expect(page.locator('#detail .d-actions .btn')).toBeEnabled();
});

test('浏览器前进后退恢复楼层、房间、设备与展示状态，不生成循环历史', async ({ page }) => {
  await ready(page);
  await page.locator('.bld-item[data-id="A"]').click();
  await page.locator('#floor-buttons [data-f="2"]').click();
  const room = await page.locator('#room-select option').nth(1).getAttribute('value');
  await page.locator('#room-select').selectOption(room!);
  const roomUrl = page.url();
  await page.evaluate(() => window.__twin.showAssetDetail('A-F3-L1'));
  const assetUrl = page.url();
  expect(assetUrl).not.toBe(roomUrl);
  await page.goBack();
  await expect(page.locator('#room-select')).toHaveValue(room!);
  await expect(page.locator('#detail')).toBeHidden();
  await page.goForward();
  await expect(page.locator('#detail')).toContainText('A-F3-L1');
  expect(page.url()).toBe(assetUrl);
  await page.locator('#detail .d-close').click();
  await expect(page).not.toHaveURL(/asset=/);
});

test('resize与俯视切换保留房间或设备目标和详情阅读状态', async ({ page }) => {
  await ready(page, '#v1/floor/A/3?asset=A-F3-L1&time=600');
  await expect(page.locator('#detail')).toBeVisible();
  await page.locator('.d-meta-details summary').click();
  const before = page.url();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('.d-meta-details')).toHaveAttribute('open', '');
  expect(page.url()).toBe(before);
  expect(await context(page)).toMatchObject({ selectedId: 'A-F3-L1' });
  await page.setViewportSize({ width: 1440, height: 960 });
  await page.locator('#btn-view-top').click();
  await expect(page.locator('#detail')).toContainText('A-F3-L1');
  await expect(page.locator('.d-meta-details')).toHaveAttribute('open', '');
  expect(await context(page)).toMatchObject({ view: 'top', selectedId: 'A-F3-L1' });
  await page.evaluate(() => { location.hash = '#v1/floor/A/3?room=A-F3-R1&time=600'; });
  await expect(page.locator('#room-select')).toHaveValue('A-F3-R1');
  await page.setViewportSize({ width: 812, height: 375 });
  await expect(page.locator('#room-select')).toHaveValue('A-F3-R1');
});

test('电梯链接框选指定层厅门，不追随其他楼层轿厢', async ({ page }) => {
  await ready(page, '#v1/floor/A/5?asset=A-EL1&time=600');
  await expect(page.locator('#detail')).toContainText('A-EL1');
  const result = await page.evaluate(() => {
    const t = window.__twin, e = t.engine!;
    const b = t.buildings!.find(b => b.cfg.id === 'A')!;
    const selection = e.scene.getObjectByName('asset-selection') as import('three').Box3Helper;
    const center = selection.box.getCenter(e.controls.target.clone());
    return { visible: selection.visible, y: center.y, targetY: e.controls.target.y, floorH: b.cfg.floorH };
  });
  expect(result.visible).toBe(true);
  expect(result.y).toBeGreaterThan(result.floorH * 4);
  expect(result.y).toBeLessThan(result.floorH * 5);
  expect(result.targetY).toBeCloseTo(result.y, 0);
});

test('普通灯具单击只打开档案，不主动移动当前镜头', async ({ page }) => {
  await ready(page, '#v1/floor/A/3?time=600');
  const before = await page.evaluate(() => {
    const { engine, buildings } = window.__twin;
    engine!.scene.updateMatrixWorld(true);
    engine!.camera.updateMatrixWorld(true);
    const floor = buildings!.find(b => b.cfg.id === 'A')!.floors[2];
    const pick = floor.instPicks.find(p => p.resolve(0) === 'A-F3-L1')!;
    const mesh = pick.mesh as import('three').InstancedMesh;
    const matrix = mesh.matrix.clone();
    mesh.getMatrixAt(0, matrix);
    const point = mesh.position.clone().setFromMatrixPosition(matrix).applyMatrix4(mesh.matrixWorld).project(engine!.camera);
    const rect = engine!.renderer.domElement.getBoundingClientRect();
    return {
      x: rect.left + (point.x + 1) * rect.width / 2,
      y: rect.top + (1 - point.y) * rect.height / 2,
      camera: engine!.camera.position.toArray(), target: engine!.controls.target.toArray()
    };
  });
  await page.mouse.click(before.x, before.y);
  await expect(page.locator('#detail')).toContainText('A-F3-L1');
  const after = await page.evaluate(() => ({
    camera: window.__twin.engine!.camera.position.toArray(),
    target: window.__twin.engine!.controls.target.toArray()
  }));
  expect(after.camera).toEqual(before.camera);
  expect(after.target).toEqual(before.target);
});

test('普通电梯拾取仍框选轿厢，而非新定位路径的厅门', async ({ page }) => {
  await ready(page, '#v1/floor/A/1?view=top&time=600');
  const before = await page.evaluate(() => {
    window.dispatchEvent(new Event('pagehide'));
    const { engine, buildings } = window.__twin;
    engine!.scene.updateMatrixWorld(true);
    engine!.camera.updateMatrixWorld(true);
    const cab = buildings!.find(b => b.cfg.id === 'A')!.group.getObjectByName('elevator-cab-A-EL1')!;
    const selection = engine!.scene.getObjectByName('asset-selection') as import('three').Box3Helper;
    const center = selection.box.clone().setFromObject(cab).getCenter(cab.position.clone());
    const projected = center.clone().project(engine!.camera);
    const rect = engine!.renderer.domElement.getBoundingClientRect();
    return {
      x: rect.left + (projected.x + 1) * rect.width / 2,
      y: rect.top + (1 - projected.y) * rect.height / 2,
      center: center.toArray()
    };
  });
  await page.mouse.click(before.x, before.y);
  await expect(page.locator('#detail')).toContainText('A-EL1');
  const center = await page.evaluate(() => {
    const engine = window.__twin.engine!;
    const selection = engine.scene.getObjectByName('asset-selection') as import('three').Box3Helper;
    return selection.box.getCenter(engine.controls.target.clone()).toArray();
  });
  for (let i = 0; i < 3; i++) expect(center[i]).toBeCloseTo(before.center[i], 4);
});

test('展开楼栋的普通拾取经时间、视角、resize与分享仍保持原场景', async ({ page }) => {
  await ready(page, '#v1/building/A?exploded=1&time=600');
  await page.waitForFunction(() => {
    const building = window.__twin.buildings!.find(b => b.cfg.id === 'A')!;
    return building.floors[6].group.position.y > building.cfg.floorH * 6 * 1.95;
  });
  const point = await page.evaluate(() => {
    window.dispatchEvent(new Event('pagehide'));
    const { engine, buildings } = window.__twin;
    engine!.scene.updateMatrixWorld(true);
    const door = buildings!.find(b => b.cfg.id === 'A')!.floors[6].shaftDoors.find(d => d.pickId === 'A-EL1')!.object;
    const selection = engine!.scene.getObjectByName('asset-selection') as import('three').Box3Helper;
    const center = selection.box.clone().setFromObject(door).getCenter(engine!.controls.target.clone());
    engine!.controls.target.copy(center);
    engine!.camera.position.copy(center).add(center.clone().set(-12, 2, 0));
    engine!.camera.lookAt(center);
    engine!.controls.update();
    const rect = engine!.renderer.domElement.getBoundingClientRect();
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
  });
  await page.mouse.click(point.x, point.y);
  await expect(page.locator('#detail')).toContainText('A-EL1');
  expect(await context(page)).toMatchObject({ mode: 'building', buildingId: 'A', exploded: true, selectedId: 'A-EL1' });
  await page.locator('#time-slider').evaluate(el => {
    const slider = el as HTMLInputElement;
    slider.value = '12'; slider.dispatchEvent(new Event('input', { bubbles: true }));
  });
  expect(await context(page)).toMatchObject({ mode: 'building', exploded: true, selectedId: 'A-EL1', timeMinutes: 720 });
  await page.locator('#btn-view-top').click();
  expect(await context(page)).toMatchObject({ mode: 'building', exploded: true, selectedId: 'A-EL1', view: 'top' });
  await page.locator('#btn-bookmarks').click();
  const dialog = page.getByRole('dialog', { name: '空间工作台' });
  await dialog.getByRole('button', { name: '分享链接', exact: true }).click();
  await expect(dialog.locator('#workspace-share-link')).toHaveValue(/#v1\/floor\/A\/\d+\?asset=A-EL1&view=top&time=720$/);
  expect(await context(page)).toMatchObject({ mode: 'building', exploded: true, selectedId: 'A-EL1' });
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.locator('#detail')).toContainText('A-EL1');
  expect(await context(page)).toMatchObject({ mode: 'building', exploded: true, selectedId: 'A-EL1' });
  await page.locator('#detail .d-close').click();
  await expect(page.locator('#detail')).toBeHidden();
  expect(await context(page)).toMatchObject({ mode: 'building', exploded: true, selectedId: null });
});

test('坏链接显示可读降级提示并规范化到最近有效空间', async ({ page }) => {
  await ready(page, '#v1/floor/A/99?asset=missing');
  await expect(page.locator('#navigation-notice')).toBeVisible();
  expect(await context(page)).toMatchObject({ mode: 'building', buildingId: 'A' });
  await expect(page).toHaveURL(/#v1\/building\/A\?time=600$/);
  await expect(page.locator('#detail')).toBeHidden();
});

test('展开与时间滑块写入历史，恢复时不重复跳转，连续input仅替换当前条目', async ({ page }) => {
  await ready(page, '#v1/building/A?exploded=1&time=1440');
  await expect(page.locator('#btn-explode')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#time-val')).toHaveText('24:00');
  const historyLength = await page.evaluate(() => history.length);
  await page.locator('#time-slider').evaluate(el => {
    const slider = el as HTMLInputElement;
    for (const value of ['20', '21', '22']) { slider.value = value; slider.dispatchEvent(new Event('input', { bubbles: true })); }
  });
  await expect(page.locator('#time-val')).toHaveText('22:00');
  expect(await page.evaluate(() => history.length)).toBe(historyLength);
  await expect(page).toHaveURL(/exploded=1&time=1320$/);
});
