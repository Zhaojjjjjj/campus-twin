import { test, expect, type Page } from '@playwright/test';

const ids = ['A', 'B', 'C', 'D'];

async function ready(page: Page) {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__twin?.engine));
}

async function modelPoint(page: Page, id: string) {
  return page.evaluate(id => {
    const { engine, buildings } = window.__twin;
    engine!.scene.updateMatrixWorld(true);
    engine!.camera.updateMatrixWorld(true);
    const b = buildings!.find(b => b.cfg.id === id)!.cfg;
    const point = engine!.controls.target.clone().set(b.x, b.floors * b.floorH * 0.65, b.z).project(engine!.camera);
    const rect = engine!.renderer.domElement.getBoundingClientRect();
    const x = rect.left + (point.x + 1) * rect.width / 2;
    const y = rect.top + (1 - point.y) * rect.height / 2;
    return { x, y, canvas: document.elementFromPoint(x, y)?.id === 'scene' };
  }, id);
}

async function expectInterior(page: Page, id: string) {
  await expect(page.locator('#ui')).toHaveAttribute('data-mode', 'floor');
  await expect(page.locator('#floor-buttons [data-f="0"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('#scene-title')).toContainText('1F');
  const visible = await page.evaluate(() => window.__twin.buildings!
    .filter(b => b.group.visible)
    .flatMap(b => b.floors.filter(f => f.group.visible && f.interior.visible).map(f => ({ building: b.cfg.id, floor: f.group.name }))));
  expect(visible).toEqual([{ building: id, floor: `floor-${id}-1` }]);
}

for (const route of ['model', 'label', 'sidebar'] as const) {
  test(`四栋建筑通过${route}进入后再次点击可进入实际室内`, async ({ page }) => {
    await ready(page);
    for (const id of ids) {
      const enter = async () => {
        if (route === 'model') {
          const point = await modelPoint(page, id);
          expect(point.canvas).toBe(true);
          await page.mouse.click(point.x, point.y);
        } else await page.locator(route === 'label' ? `[data-map-building="${id}"]` : `.bld-item[data-id="${id}"]`).click();
      };
      await enter();
      await expect(page.locator('#ui')).toHaveAttribute('data-mode', 'building');
      await expect(page.locator(`.bld-item[data-id="${id}"]`)).toHaveAttribute('aria-pressed', 'true');
      await enter();
      await expectInterior(page, id);
      await page.getByRole('button', { name: '园区总览', exact: true }).click();
      await expect(page.locator('#ui')).toHaveAttribute('data-mode', 'campus');
    }
  });
}

test('手机触摸入口提供明确的进入室内按钮，楼栋返回与展开仍可用', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  const page = await context.newPage();
  try {
    await page.goto('http://127.0.0.1:5185/');
    await page.waitForFunction(() => Boolean(window.__twin?.engine));
    await page.getByRole('button', { name: '打开空间导航', exact: true }).tap();
    await page.locator('.bld-item[data-id="A"]').tap();
    await page.getByRole('button', { name: '进入 1F 室内', exact: true }).tap();
    await expectInterior(page, 'A');
    await expect(page.locator('#btn-enter-interior')).toBeHidden();
    await page.locator('#crumb [data-l="bld"]').tap();
    await expect(page.locator('#ui')).toHaveAttribute('data-mode', 'building');
    await page.locator('#btn-explode').tap();
    await expect(page.locator('#btn-explode')).toHaveAttribute('aria-pressed', 'true');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole('button', { name: '进入 1F 室内', exact: true }).tap();
    await expectInterior(page, 'A');
  } finally { await context.close(); }
});

test('正常动画下点击三维楼栋完成相机定位，室内按钮可继续进入', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await ready(page);
  for (const id of ids) {
    const point = await modelPoint(page, id);
    expect(point.canvas).toBe(true);
    await page.mouse.click(point.x, point.y);
    await expect(page.locator('#ui')).toHaveAttribute('data-mode', 'building');
    await expect.poll(() => page.evaluate(id => {
      const { engine, buildings } = window.__twin;
      const b = buildings!.find(b => b.cfg.id === id)!.cfg;
      return Math.hypot(engine!.controls.target.x - b.x, engine!.controls.target.z - b.z);
    }, id), { timeout: 10000 }).toBeLessThan(0.05);
    await page.getByRole('button', { name: '进入 1F 室内', exact: true }).click();
    await expectInterior(page, id);
    await page.getByRole('button', { name: '园区总览', exact: true }).click();
    await expect.poll(() => page.evaluate(() => window.__twin.engine!.controls.target.length()), { timeout: 10000 }).toBeLessThan(17);
    await page.waitForTimeout(1100);
  }
});

test('双击三维建筑后显示室内，不会被双击回调重新切回外观', async ({ page }) => {
  await ready(page);
  for (const id of ids) {
    const point = await modelPoint(page, id);
    await page.mouse.dblclick(point.x, point.y, { delay: 80 });
    await expectInterior(page, id);
    await page.getByRole('button', { name: '园区总览', exact: true }).click();
  }
});
