import { test, expect, type Page } from '@playwright/test';

const ids = ['A', 'B', 'C', 'D'];
const nativeLabelInfo = [
  { id: 'A', name: '研发中心', fullName: 'A座 · 研发中心', floors: 8 },
  { id: 'B', name: '数据中心', fullName: 'B座 · 数据中心', floors: 4 },
  { id: 'C', name: '综合办公', fullName: 'C座 · 综合办公', floors: 6 },
  { id: 'D', name: '会议中心', fullName: 'D座 · 会议中心', floors: 2 }
] as const;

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

async function afterRender(page: Page) {
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

async function expectNativeLabelSemantics(page: Page, selected?: string) {
  const native = page.locator('[data-map-building]');
  await expect(native).toHaveCount(4);
  expect(await native.evaluateAll(labels => labels.map(label => ({
    id: (label as HTMLElement).dataset.mapBuilding, tag: label.tagName,
    type: label.getAttribute('type'), tabIndex: (label as HTMLElement).tabIndex
  })))).toEqual(nativeLabelInfo.map(({ id }) => ({ id, tag: 'BUTTON', type: 'button', tabIndex: 0 })));
  for (const info of nativeLabelInfo) {
    const label = page.locator(`[data-map-building="${info.id}"]`);
    const current = info.id === selected;
    const accessibleName = `进入 ${info.fullName}${current ? ' 1F 室内' : ''}`;
    await expect(label).toHaveAttribute('aria-label', accessibleName);
    await expect(label).toHaveAttribute('aria-pressed', String(current));
    await expect(label).toBeEnabled();
    await expect(label).toContainText(info.name);
    await expect(label).toContainText(new RegExp(`${info.floors}\\s*层`));
    if (await label.isVisible()) await expect(label).toHaveAccessibleName(accessibleName);
  }
}

async function expectViewportContained(page: Page) {
  const result = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth <= innerWidth,
    body: document.body.scrollWidth <= innerWidth,
    outsideLabels: [...document.querySelectorAll<HTMLElement>('[data-map-building]')]
      .filter(label => label.getClientRects().length)
      .filter(label => {
        const rect = label.getBoundingClientRect();
        return rect.left < 0 || rect.right > innerWidth || rect.top < 0 || rect.bottom > innerHeight;
      }).map(label => label.dataset.mapBuilding)
  }));
  expect(result).toEqual({ document: true, body: true, outsideLabels: [] });
}

async function nativeLabelCenter(page: Page, id: string) {
  await afterRender(page);
  const label = page.locator(`[data-map-building="${id}"]`);
  await expect(label).toBeVisible();
  const rect = await label.boundingBox();
  expect(rect, `${id}: native label must supply the actual touch coordinates`).not.toBeNull();
  const point = { x: rect!.x + rect!.width / 2, y: rect!.y + rect!.height / 2 };
  const viewport = page.viewportSize()!;
  expect(point.x).toBeGreaterThan(0);
  expect(point.x).toBeLessThan(viewport.width);
  expect(point.y).toBeGreaterThan(0);
  expect(point.y).toBeLessThan(viewport.height);
  return point;
}

async function tabToNativeLabel(page: Page, id: string) {
  const seen: string[] = [];
  const focusTrail: string[] = [];
  // Real native Tab traversal from startup focus: no focus(), tabindex rewrite,
  // synthetic focus event, mouse click, or sidebar fallback to reach a label.
  for (let step = 0; step < 32; step++) {
    await page.keyboard.press('Tab');
    const active = await page.evaluate(() => {
      const el = document.activeElement as HTMLElement | null;
      return { label: el?.dataset.mapBuilding, description: el?.id || el?.getAttribute('aria-label') || el?.tagName || 'none' };
    });
    focusTrail.push(active.description);
    if (active.label) seen.push(active.label);
    if (active.label === id || seen.length > ids.length) break;
  }
  expect(seen, `Native Tab order to ${id}; focus trail: ${focusTrail.join(' -> ')}`).toEqual(ids.slice(0, ids.indexOf(id) + 1));
  await expect(page.locator(`[data-map-building="${id}"]`)).toBeFocused();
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

test.describe('390×844 原生楼栋标签真实触摸', () => {
  // The Playwright page fixture owns an isolated temporary context, never a daily profile/CDP page.
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  for (const info of nativeLabelInfo) {
    test(`[campus-layout] 触摸${info.id}原生标签中心进入正确楼栋，可见当前标签再次触摸进入1F`, async ({ page }) => {
      await ready(page);
      await expect(page.locator('[data-map-building]:visible')).toHaveCount(4);
      await expectNativeLabelSemantics(page);
      await expectViewportContained(page);
      const center = await nativeLabelCenter(page, info.id);
      // Coordinate input deliberately has no locator auto-scroll/force or sidebar fallback.
      // If C/D overlap sends the real tap to a neighbour, the building assertions must fail.
      await page.touchscreen.tap(center.x, center.y);
      await expect(page.locator('#ui')).toHaveAttribute('data-mode', 'building');
      await expect(page.locator('#scene-title')).toHaveText(info.fullName);
      await expect(page.locator(`.bld-item[data-id="${info.id}"]`)).toHaveAttribute('aria-pressed', 'true');
      await afterRender(page);
      await expectNativeLabelSemantics(page, info.id);
      await expectViewportContained(page);
      const current = page.locator(`[data-map-building="${info.id}"]`);
      // A legitimately hidden roof label is not replaced by a different entry route.
      // When visible, its advertised second activation must open this building's real 1F.
      if (await current.isVisible()) {
        await expect(current).toHaveAccessibleName(`进入 ${info.fullName} 1F 室内`);
        const again = await nativeLabelCenter(page, info.id);
        await page.touchscreen.tap(again.x, again.y);
        await expectInterior(page, info.id);
        await expect(current).toBeHidden();
        await expectViewportContained(page);
      }
    });
  }
});

test.describe('390×844 原生楼栋标签键盘', () => {
  test.use({ viewport: { width: 390, height: 844 } });

  test('[campus-layout] 原生Tab按稳定A/B/C/D DOM顺序到达四个完整名称标签', async ({ page }) => {
    await ready(page);
    await expect(page.locator('[data-map-building]:visible')).toHaveCount(4);
    await expectNativeLabelSemantics(page);
    await tabToNativeLabel(page, 'D');
    await expect(page.locator('#ui')).toHaveAttribute('data-mode', 'campus');
    await expectViewportContained(page);
  });

  // One short route per key/building, rather than an eight-navigation timeout-prone loop.
  for (const key of ['Enter', 'Space']) for (const info of nativeLabelInfo) {
    test(`[campus-layout] Tab后${key}激活${info.id}进入正确楼栋，当前标签可再次进入1F`, async ({ page }) => {
      await ready(page);
      await expect(page.locator('[data-map-building]:visible')).toHaveCount(4);
      await expectNativeLabelSemantics(page);
      await tabToNativeLabel(page, info.id);
      await page.keyboard.press(key);
      await expect(page.locator('#ui')).toHaveAttribute('data-mode', 'building');
      await expect(page.locator('#scene-title')).toHaveText(info.fullName);
      await expect(page.locator(`.bld-item[data-id="${info.id}"]`)).toHaveAttribute('aria-pressed', 'true');
      await afterRender(page);
      await expectNativeLabelSemantics(page, info.id);
      await expectViewportContained(page);
      const current = page.locator(`[data-map-building="${info.id}"]`);
      if (await current.isVisible()) {
        await expect(current).toBeFocused();
        await expect(current).toHaveAccessibleName(`进入 ${info.fullName} 1F 室内`);
        await page.keyboard.press(key);
        await expectInterior(page, info.id);
        await expect(current).toBeHidden();
        await expectViewportContained(page);
      }
    });
  }
});
