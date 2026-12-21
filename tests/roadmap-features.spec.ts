import { test, expect, type Page } from '@playwright/test';

async function ready(page: Page) {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__twin?.buildings));
}

test('P0: 首屏 0 层室内提前构建、全量 2117 资产即时可用，进入单层仅懒加载该层', async ({ page }) => {
  await ready(page);
  const initial = await page.evaluate(() => ({
    materialized: window.__twin.materializedFloors,
    assets: window.__twin.store.assets.size,
    campusMode: window.__twin.context.mode
  }));
  expect(initial).toEqual({ materialized: 0, assets: 2117, campusMode: 'campus' });

  // 不进入任何楼层即可检索房间和资产
  await page.keyboard.press('/');
  await page.locator('#search-input').fill('A-F3-SE-1');
  await expect(page.locator('#search-results .search-item').first()).toContainText('A-F3-SE-1');
  await page.keyboard.press('Escape');

  // 进入 A 座 3F：仅构建这 1 层
  await page.evaluate(() => {
    window.__twin.enterBuilding('A');
    window.__twin.enterFloor(2);
  });
  expect(await page.evaluate(() => window.__twin.materializedFloors)).toBe(1);
});

test('P0: 按需渲染在场景静止后自动进入 0 FPS 空闲，交互立即唤醒，WebGL 上下文丢失可恢复', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', err => errors.push(err.message));
  await ready(page);

  // 等待静止宽限期结束，验证进入空闲态且 renderCount 不再增长
  await expect.poll(() => page.evaluate(() => window.__twin.engine.isIdle), { timeout: 3000 }).toBe(true);
  const idleCount1 = await page.evaluate(() => window.__twin.engine.renderCount);
  await page.waitForTimeout(250);
  const idleCount2 = await page.evaluate(() => window.__twin.engine.renderCount);
  expect(idleCount2).toBe(idleCount1);

  // 主动唤醒
  await page.evaluate(() => window.__twin.engine.requestRender());
  await expect.poll(() => page.evaluate(() => window.__twin.engine.renderCount)).toBeGreaterThan(idleCount2);

  // 模拟 WebGL context lost & restored
  const recovery = await page.evaluate(() => {
    const canvas = document.querySelector<HTMLCanvasElement>('#scene')!;
    const lost = new Event('webglcontextlost', { cancelable: true });
    canvas.dispatchEvent(lost);
    const duringLost = { defaultPrevented: lost.defaultPrevented, contextLost: window.__twin.engine.contextLost };
    canvas.dispatchEvent(new Event('webglcontextrestored'));
    const afterRestore = { contextLost: window.__twin.engine.contextLost };
    return { duringLost, afterRestore };
  });
  expect(recovery.duringLost).toEqual({ defaultPrevented: true, contextLost: true });
  expect(recovery.afterRestore).toEqual({ contextLost: false });
  expect(errors).toEqual([]);
});

test('P1: 空间热力图层切换与非拾取叠加层生效，告警穿透信标可一键飞向异常设备', async ({ page }) => {
  await ready(page);

  // 开启消防演练 -> 总览界面出现告警穿透信标 -> 点击直达报警设备
  await page.locator('#btn-alarm').click();
  const beacon = page.locator('#alarm-beacons .alarm-beacon').first();
  await expect(beacon).toBeVisible();
  await beacon.click();
  await expect(page.locator('#detail')).toBeVisible();
  expect(await page.evaluate(() => window.__twin.context.mode)).toBe('floor');

  // 打开热力图面板并切换温度模式
  await page.locator('#btn-heatmap').click();
  await expect(page.locator('#heatmap-panel')).toBeVisible();
  await page.locator('.heatmap-chip[data-heatmap="temperature"]').click();
  await expect(page.locator('#heatmap-legend')).toBeVisible();
  await expect(page.locator('#heatmap-legend')).toContainText('空间温度场');

  const overlay = await page.evaluate(() => {
    const { buildingId, floorIdx } = window.__twin.context;
    const b = window.__twin.buildings.find(entry => entry.cfg.id === buildingId)!;
    const floor = b.floors[floorIdx];
    const group = floor.interior.getObjectByName('interior-heatmap-overlay');
    return {
      exists: Boolean(group),
      visible: Boolean(group?.visible),
      rooms: group?.children.length ?? 0,
      inPickRoots: Boolean(group && floor.pickRoots.includes(group))
    };
  });
  expect(overlay.exists).toBe(true);
  expect(overlay.visible).toBe(true);
  expect(overlay.rooms).toBeGreaterThan(0);
  expect(overlay.inPickRoots).toBe(false);

  // 关闭热力图
  await page.locator('.heatmap-chip[data-heatmap="off"]').click();
  await expect(page.locator('#heatmap-panel')).toBeHidden();
});

test('P3: 4D 时间轴回放与空间指令助手可端到端交互', async ({ page }) => {
  await ready(page);

  // 制造两帧历史记录并验证时间轴拖动回放与返回实时
  await page.evaluate(() => {
    window.__twin.timeline?.capture();
    window.__twin.store.injectAlarm(true);
    window.__twin.timeline?.capture();
    window.__twin.store.injectAlarm(false);
    window.__twin.timeline?.capture();
  });

  await page.locator('#btn-timeline').click();
  await expect(page.locator('#timeline-bar')).toBeVisible();
  await page.evaluate(() => window.__twin.timeline?.seek(0));
  await expect(page.locator('#timeline-badge')).toHaveText('回放');
  await expect(page.locator('#btn-timeline-live')).toBeVisible();
  await page.locator('#btn-timeline-live').click();
  await expect(page.locator('#timeline-badge')).toHaveText('实时');
  await expect(page.locator('#btn-timeline-live')).toBeHidden();

  // 打开空间指令助手并执行自然语言查询与点击定位
  await page.locator('#btn-copilot').click();
  await expect(page.locator('#copilot-panel')).toBeVisible();
  await page.locator('#copilot-input').fill('B座温度最高的房间');
  await page.locator('.copilot-send').click();
  await expect(page.locator('#copilot-thread .copilot-a').last()).toContainText('B座');
  await page.locator('#copilot-thread .copilot-item').first().click();
  await expect(page.locator('#detail')).toBeVisible();
  expect(await page.evaluate(() => window.__twin.context.buildingId)).toBe('B');
});
