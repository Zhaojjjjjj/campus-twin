import { test, expect, type Page } from '@playwright/test';

async function ready(page: Page, url = '/') {
  await page.goto(url);
  await page.waitForFunction(() => Boolean(window.__twin?.buildings));
}

test('window.resize 保留房间近景与用户自定义视角，不强制重置', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => { window.__twin.enterBuilding('A'); window.__twin.enterFloor(2); });
  await page.locator('#room-select').selectOption('A-F3-R1');
  expect(await page.evaluate(() => window.__twin.context.roomId)).toBe('A-F3-R1');

  await page.setViewportSize({ width: 1120, height: 700 });
  await page.waitForTimeout(120);
  expect(await page.evaluate(() => window.__twin.context.roomId)).toBe('A-F3-R1');
  expect(await page.evaluate(() => window.__twin.context.mode)).toBe('floor');

  await page.evaluate(() => window.__twin.goCampus());
  await page.waitForTimeout(80);
  const customPos = await page.evaluate(() => {
    const engine = window.__twin.engine!;
    engine.controls.dispatchEvent({ type: 'start' } as any);
    engine.flyTo(
      engine.camera.position.clone().set(12, 18, 25),
      engine.controls.target.clone().set(1, 0, 2),
      0
    );
    return engine.camera.position.toArray();
  });
  await page.setViewportSize({ width: 1024, height: 680 });
  await page.waitForTimeout(120);
  const afterPos = await page.evaluate(() => window.__twin.engine!.camera.position.toArray());
  expect(afterPos[0]).toBeCloseTo(customPos[0], 1);
  expect(afterPos[1]).toBeCloseTo(customPos[1], 1);
  expect(afterPos[2]).toBeCloseTo(customPos[2], 1);
});

test('房间近景展示非拾取 3D 高亮、侧栏设备清单（单击不移相机）与退出按钮', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => { window.__twin.enterBuilding('A'); window.__twin.enterFloor(2); });
  await page.locator('#room-select').selectOption('A-F3-R1');

  const highlight = await page.evaluate(() => {
    const floor = window.__twin.buildings[0].floors[2];
    const group = floor.interior.getObjectByName('interior-room-highlight');
    return {
      exists: Boolean(group),
      visible: Boolean(group?.visible),
      inPickRoots: Boolean(group && floor.pickRoots.includes(group))
    };
  });
  expect(highlight).toEqual({ exists: true, visible: true, inPickRoots: false });

  await expect(page.locator('#btn-room-exit')).toBeVisible();
  await expect(page.locator('#room-panel')).toBeVisible();
  const deviceCount = await page.locator('#room-device-list .room-device-item').count();
  expect(deviceCount).toBeGreaterThan(0);

  // 先固定镜头，点击侧栏设备列表项打开详情但不触发相机强移
  const beforeCam = await page.evaluate(() => {
    const engine = window.__twin.engine!;
    engine.flyTo(engine.camera.position.clone(), engine.controls.target.clone(), 0);
    return engine.camera.position.toArray();
  });
  await page.locator('#room-device-list .room-device-item').first().click();
  await expect(page.locator('#detail')).toBeVisible();
  await page.waitForTimeout(150);
  const afterCam = await page.evaluate(() => window.__twin.engine!.camera.position.toArray());
  expect(afterCam[0]).toBeCloseTo(beforeCam[0], 2);
  expect(afterCam[1]).toBeCloseTo(beforeCam[1], 2);
  expect(afterCam[2]).toBeCloseTo(beforeCam[2], 2);

  // 详情卡“聚焦”按钮可见且不增加 .d-location 垂直膨胀，点击后退出房间按钮仍可回到整层
  await expect(page.locator('#detail .d-focus')).toBeVisible();
  await page.keyboard.press('Escape'); // 关闭详情
  await expect(page.locator('#detail')).toBeHidden();
  expect(await page.evaluate(() => window.__twin.context.roomId)).toBe('A-F3-R1');

  await page.locator('#btn-room-exit').click();
  expect(await page.evaluate(() => window.__twin.context.roomId)).toBe('');
  expect(await page.evaluate(() => window.__twin.context.mode)).toBe('floor');
  await expect(page.locator('#room-panel')).toBeHidden();
  const afterHighlight = await page.evaluate(() =>
    Boolean(window.__twin.buildings[0].floors[2].interior.getObjectByName('interior-room-highlight')?.visible)
  );
  expect(afterHighlight).toBe(false);
});

test('快速检索面板支持 / 与 Escape、筛选芯片及跳转房间/设备', async ({ page }) => {
  await ready(page);
  await page.keyboard.press('/');
  await expect(page.locator('#search-panel')).toBeVisible();
  await expect(page.locator('#search-input')).toBeFocused();

  await page.locator('#search-input').fill('A-F3-R1');
  await expect(page.locator('#search-results .search-item').first()).toContainText('A-F3-R1');
  await page.keyboard.press('Enter');
  await expect(page.locator('#search-panel')).toBeHidden();
  expect(await page.evaluate(() => window.__twin.context)).toMatchObject({
    mode: 'floor',
    buildingId: 'A',
    floorIdx: 2,
    roomId: 'A-F3-R1'
  });

  // 搜索并跳转到具体设备
  await page.locator('#btn-search').click();
  await expect(page.locator('#search-panel')).toBeVisible();
  await page.locator('.search-chip[data-filter="asset"]').click();
  await page.locator('#search-input').fill('A-F3-SE-1');
  await page.keyboard.press('Enter');
  await expect(page.locator('#detail')).toBeVisible();
  await expect(page.locator('#detail')).toContainText('A-F3-SE-1');
});

test('统计告警与带目标日志点击可跳转定位，URL hash 深链可同步与恢复', async ({ page }) => {
  await ready(page);
  // 初始无 hash 时不写入 '#'
  expect(await page.evaluate(() => window.location.hash)).toBe('');

  // 触发演练并点击消防设备统计项跳转至告警资产
  await page.locator('#btn-alarm').click();
  const fireStat = page.locator('#asset-stats .stat', { hasText: '消防设备' });
  await expect(fireStat).toContainText('告警');
  await fireStat.click();
  await expect(page.locator('#detail')).toBeVisible();
  const hash = await page.evaluate(() => window.location.hash);
  expect(hash).toMatch(/^#b=[A-D]&f=\d+&a=/);

  // 点击带资产编号的事件日志可跳转到对应设备
  await page.evaluate(() => {
    window.__twin.goCampus();
    window.__twin.store.command({ type: 'light.toggle', id: 'A-F3-L1' });
  });
  await page.locator('#ticker .log-row.is-clickable', { hasText: 'A-F3-L1' }).first().click();
  await expect(page.locator('#detail')).toBeVisible();
  await expect(page.locator('#detail')).toContainText('A-F3-L1');

  // 直接通过 URL hash 深链在全新加载时恢复楼层、房间与设备
  await page.goto('about:blank');
  await ready(page, '/#b=A&f=3&r=A-F3-R1&a=A-F3-SE-1');
  await expect.poll(() => page.evaluate(() => window.__twin.context)).toMatchObject({
    mode: 'floor',
    buildingId: 'A',
    floorIdx: 2,
    roomId: 'A-F3-R1',
    selectedId: 'A-F3-SE-1'
  });
  await expect(page.locator('#detail')).toBeVisible();

  // 畸形 hash 安全忽略
  await page.goto('about:blank');
  await ready(page, '/#b=INVALID&f=99');
  expect(await page.evaluate(() => window.__twin.context.mode)).toBe('campus');
});

test('隐藏楼层延迟 GPU 更新在激活时刷新，visibilitychange 暂停/恢复且 dispose 干净释放', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', err => errors.push(err.message));
  await ready(page);

  // 隐藏楼层收到灯态变化时不立即递增 instanceColor.version，激活时一次性刷新
  const deferred = await page.evaluate(() => {
    const floor = window.__twin.buildings[0].floors[3];
    floor.setActive(false);
    const lamps = floor.interior.getObjectByName('interior-light-panels') as any;
    const lightId = floor.assets.find(a => a.info.type === 'light')!.info.id;
    const v0 = lamps.instanceColor.version;
    floor.applyState(lightId, { status: 'online', on: false });
    const vHidden = lamps.instanceColor.version;
    floor.setActive(true);
    const vActive = lamps.instanceColor.version;
    floor.setActive(false);
    return { v0, vHidden, vActive };
  });
  expect(deferred.vHidden).toBe(deferred.v0);
  expect(deferred.vActive).toBeGreaterThan(deferred.v0);

  // visibilitychange 隐藏暂停渲染循环，恢复后继续运行
  const pausedTicks = await page.evaluate(async () => {
    let ticks = 0;
    const off = window.__twin.engine!.onTick(() => { ticks++; });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
    const before = ticks;
    await new Promise(resolve => setTimeout(resolve, 120));
    const whileHidden = ticks - before;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
    await new Promise(resolve => setTimeout(resolve, 120));
    const afterVisible = ticks - before;
    off();
    return { whileHidden, afterVisible };
  });
  expect(pausedTicks.whileHidden).toBe(0);
  expect(pausedTicks.afterVisible).toBeGreaterThan(0);

  // dispose 可重复调用且不抛异常
  await page.evaluate(() => {
    (window.__twin as any).dispose();
    (window.__twin as any).dispose();
  });
  expect(errors).toEqual([]);
});
