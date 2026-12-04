import { test, expect, type Page } from '@playwright/test';
import type { Hud } from '../src/ui/hud';

declare global {
  interface Window {
    __motionHud: Hud;
    __motionCalls: string[];
    __motionDetail: HTMLElement;
  }
}

async function fixture(page: Page, reducedMotion: 'reduce' | 'no-preference' = 'no-preference') {
  await page.emulateMedia({ reducedMotion });
  await page.route('**/__motion-fixture', route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><html lang="zh-CN"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/src/styles.css"></head><body><main id="app"><div id="ui"></div></main></body></html>'
  }));
  await page.goto('/__motion-fixture');
  await page.evaluate(async () => {
    const { createHud } = await import('/src/ui/hud.ts');
    window.__motionCalls = [];
    let building = 'A';
    const hud = createHud(document.querySelector<HTMLElement>('#ui')!, {
      onBuilding(id) { building = id; hud.setContext('building', id); },
      onFloor(idx) { window.__motionCalls.push(`floor:${idx}`); hud.setContext('floor', building, idx); },
      onHome() { hud.setContext('campus'); }, onBuildingLevel() { hud.setContext('building', building); },
      onAlarm() {}, onExplode() {}, onTime() {},
      onView(view) { window.__motionCalls.push(`view:${view}`); },
      onReset() { window.__motionCalls.push('reset'); }, onZoom(factor) { window.__motionCalls.push(`zoom:${factor}`); }
    });
    window.__motionHud = hud;
    hud.setBuildings([
      { id: 'A', name: 'A座 · 研发中心', desc: '研发办公', floors: 8 },
      { id: 'B', name: 'B座 · 数据中心', desc: '数据机房', floors: 4 }
    ]);
    hud.positionBuildingLabel('A', 700, 470, true);
  });
  await page.waitForTimeout(250);
}

async function showElevator(page: Page, floor = 1) {
  await page.evaluate(async floor => {
    const { renderDetail } = await import('/src/ui/detail.ts');
    const el = document.createElement('div');
    window.__motionDetail = el;
    renderDetail(el, { id: 'A-EL1', name: 'A座 电梯1', type: 'elevator', buildingId: 'A', buildingName: 'A座', floorIdx: 0, meta: { 型号: '示范电梯' } },
      { status: 'online', metrics: { 楼层: floor, 载荷: 0 }, ts: Date.now() / 1000 }, [{ label: '3F', run() {} }], () => window.__motionHud.hideDetail(), '模拟数据');
    window.__motionHud.showDetail(el);
  }, floor);
}

async function updateElevator(page: Page, floor: number) {
  return page.evaluate(async floor => {
    const { renderDetail } = await import('/src/ui/detail.ts');
    renderDetail(window.__motionDetail, { id: 'A-EL1', name: 'A座 电梯1', type: 'elevator', buildingId: 'A', buildingName: 'A座', floorIdx: 0, meta: { 型号: '示范电梯' } },
      { status: 'online', metrics: { 楼层: floor, 载荷: 0 }, ts: Date.now() / 1000 }, [{ label: '3F', run() {} }], () => window.__motionHud.hideDetail(), '模拟数据');
    return {
      text: [...document.querySelectorAll('.d-metric-row')].find(row => row.querySelector('dt')?.textContent === '楼层')?.querySelector('dd')?.textContent,
      animations: document.getAnimations().filter(a => a.id.startsWith('workbench:counter')).length,
      entries: window.__motionDetail.getAnimations().filter(a => a.id === 'workbench:detail').length
    };
  }, floor);
}

test('楼层与视角滑块对齐真实选中按钮，快速切换和窄屏后不漂移', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => window.__motionHud.setContext('floor', 'A', 0));
  const marker = page.locator('#floor-buttons .selection-indicator');
  await expect(marker).toBeVisible();
  await expect(marker).toHaveAttribute('aria-hidden', 'true');
  await page.locator('#floor-buttons button[data-f="2"]').click();
  await page.locator('#floor-buttons button[data-f="6"]').click();
  await expect(page.locator('#floor-buttons button[aria-current="true"]')).toHaveText('7F');
  await expect.poll(() => page.evaluate(() => {
    const a = document.querySelector('#floor-buttons button.active')!.getBoundingClientRect();
    const b = document.querySelector('#floor-buttons .selection-indicator')!.getBoundingClientRect();
    return Math.max(Math.abs(a.left - b.left), Math.abs(a.top - b.top), Math.abs(a.width - b.width), Math.abs(a.height - b.height));
  })).toBeLessThan(1);
  await page.locator('#btn-view-top').click();
  await expect.poll(() => page.evaluate(() => {
    const a = document.querySelector('#btn-view-top')!.getBoundingClientRect();
    const b = document.querySelector('.view-switch .selection-indicator')?.getBoundingClientRect();
    return b ? Math.abs(a.left - b.left) + Math.abs(a.width - b.width) : 999;
  })).toBeLessThan(1);
  await page.setViewportSize({ width: 390, height: 568 });
  await page.locator('#floor-buttons button[data-f="7"]').click();
  await expect.poll(() => page.evaluate(() => {
    const a = document.querySelector('#floor-buttons button.active')!.getBoundingClientRect();
    const b = document.querySelector('#floor-buttons .selection-indicator')!.getBoundingClientRect();
    return Math.abs(a.left - b.left);
  })).toBeLessThan(1);
  expect(await page.locator('#floor-buttons button').count()).toBe(8);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('新事件插入时保留原行并平滑让位，最多保留三条', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => ['第一条', '第二条', '第三条'].forEach(text => window.__motionHud.pushLog(text)));
  await page.waitForTimeout(250);
  const result = await page.evaluate(() => {
    const old = document.querySelector('#ticker .log-row')!;
    window.__motionHud.pushLog('第四条');
    return {
      retained: old === document.querySelectorAll('#ticker .log-row')[1],
      moving: old.getAnimations().some(a => a.id === 'workbench:list-shift'),
      count: document.querySelectorAll('#ticker .log-row').length
    };
  });
  expect(result).toEqual({ retained: true, moving: true, count: 3 });
  await expect(page.locator('#ticker .log-row').first()).toContainText('第四条');
});

test('详情只在打开和换设备时入场，遥测不重播且楼层数字立即准确', async ({ page }) => {
  await fixture(page);
  await showElevator(page);
  expect(await page.evaluate(() => window.__motionDetail.getAnimations().some(a => a.id === 'workbench:detail'))).toBe(true);
  await page.waitForTimeout(250);
  const changed = await updateElevator(page, 3);
  expect(changed.text).toBe('3F');
  expect(changed.entries).toBe(0);
  expect(changed.animations).toBeGreaterThan(0);
  await page.waitForTimeout(250);
  const repeated = await updateElevator(page, 3);
  expect(repeated).toEqual({ text: '3F', animations: 0, entries: 0 });
  await showElevator(page, 2);
  expect(await page.evaluate(() => window.__motionDetail.getAnimations().some(a => a.id === 'workbench:detail'))).toBe(true);
});

test('工具提示首次延迟、相邻立即显示，键盘和Escape保持焦点', async ({ page }) => {
  await fixture(page);
  await page.clock.install();
  const reset = page.locator('#btn-view-reset');
  const zoom = page.locator('#btn-zoom-in');
  const hint = page.locator('#tool-hint');
  await reset.hover();
  await page.clock.runFor(200);
  await expect(hint).toBeHidden();
  await page.clock.runFor(100);
  await expect(hint).toBeVisible();
  await expect(hint).toHaveText('重置视角');
  await expect(reset).toHaveAttribute('aria-describedby', 'tool-hint');
  await zoom.hover();
  await expect(hint).toHaveText('放大');
  await expect(zoom).toHaveAttribute('aria-describedby', 'tool-hint');
  await zoom.focus();
  await page.keyboard.press('Escape');
  await expect(hint).toBeHidden();
  await expect(zoom).toBeFocused();
  await reset.focus();
  await expect(hint).toBeVisible();
  await expect(hint).toHaveText('重置视角');
  await reset.blur();
  await expect(hint).toBeHidden();
});

test('工具提示支持已有描述并在滚动、切换上下文时清理', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => document.querySelector('#btn-view-reset')!.setAttribute('aria-describedby', 'existing-help'));
  await page.locator('#btn-view-reset').focus();
  await expect(page.locator('#btn-view-reset')).toHaveAttribute('aria-describedby', 'existing-help tool-hint');
  await page.evaluate(() => window.__motionHud.setContext('floor', 'A', 1));
  await expect(page.locator('#tool-hint')).toBeHidden();
  await expect(page.locator('#btn-view-reset')).toHaveAttribute('aria-describedby', 'existing-help');
  await page.locator('#btn-zoom-in').focus();
  await expect(page.locator('#tool-hint')).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('resize')));
  await expect(page.locator('#tool-hint')).toBeHidden();
});

test('手机触摸工具保持直接操作且不会遗留悬停提示', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await fixture(page);
  await page.locator('#btn-zoom-in').tap();
  await page.waitForTimeout(350);
  await expect(page.locator('#tool-hint')).toBeHidden();
  expect(await page.evaluate(() => window.__motionCalls)).toContain('zoom:0.8');
  await context.close();
});

test('楼栋四角定位框可由悬停与键盘触发，不替换指针也不拦截点击', async ({ page }) => {
  await fixture(page);
  const label = page.locator('.map-label[data-map-building="A"]');
  const frame = label.locator('.target-frame');
  await expect(frame).toHaveAttribute('aria-hidden', 'true');
  expect(await frame.evaluate(el => getComputedStyle(el).pointerEvents)).toBe('none');
  expect(await frame.locator('i').count()).toBe(4);
  await label.hover();
  await expect.poll(() => frame.evaluate(el => Number(getComputedStyle(el).opacity))).toBeGreaterThan(0.5);
  expect(await label.evaluate(el => getComputedStyle(el).cursor)).toBe('pointer');
  await label.focus();
  await label.press('Enter');
  await expect(label).toHaveAttribute('aria-pressed', 'true');
  await page.waitForTimeout(250);
  expect(await frame.evaluate(el => el.getAnimations({ subtree: true }).filter(a => a.playState === 'running').length)).toBe(0);
});

test('资产数字仅在真实变化时滚动，初始和相同值静止且DOM文本不重复', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const hud = window.__motionHud;
    hud.setStats([{ label: '照明', value: '1,042' }]);
    const value = document.querySelector('#asset-stats dd')!;
    const initial = value.getAnimations({ subtree: true }).length;
    hud.setStats([{ label: '照明', value: '1,043' }]);
    return {
      sameNode: value === document.querySelector('#asset-stats dd'),
      text: value.textContent,
      initial,
      rolling: value.getAnimations({ subtree: true }).some(a => a.id.startsWith('workbench:counter'))
    };
  });
  expect(result).toEqual({ sameNode: true, text: '1,043', initial: 0, rolling: true });
  await page.waitForTimeout(250);
  const stationary = await page.evaluate(() => {
    window.__motionHud.setStats([{ label: '照明', value: '1,043' }]);
    return document.querySelector('#asset-stats dd')!.getAnimations({ subtree: true }).length;
  });
  expect(stationary).toBe(0);
});

test('减少动态效果提供完整静态状态，并可中途取消正在运行的动效', async ({ page }) => {
  await fixture(page, 'reduce');
  await page.evaluate(() => window.__motionHud.setContext('floor', 'A', 0));
  await expect(page.locator('#floor-buttons .selection-indicator')).toBeVisible();
  await page.locator('#floor-buttons button[data-f="2"]').click();
  await showElevator(page);
  expect((await updateElevator(page, 3)).animations).toBe(0);
  expect(await page.evaluate(() => document.getAnimations().filter(a => a.playState === 'running').length)).toBe(0);
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  const active = await updateElevator(page, 4);
  expect(active.animations).toBeGreaterThan(0);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(() => page.evaluate(() => document.getAnimations().filter(a => a.playState === 'running').length)).toBe(0);
  await expect(page.locator('.d-metric-row').first().locator('dd')).toHaveText('4F');
});

test('滑块动画中返回楼栋再进入楼层时立即清除旧位移', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => window.__motionHud.setContext('floor', 'A', 0));
  await page.waitForTimeout(250);
  const error = await page.evaluate(() => {
    const hud = window.__motionHud;
    hud.setContext('floor', 'A', 7);
    const marker = document.querySelector<HTMLElement>('#floor-buttons .selection-indicator')!;
    const animation = marker.getAnimations().find(a => a.id === 'workbench:selection')!;
    animation.pause(); animation.currentTime = 60;
    hud.setContext('building', 'A');
    hud.setContext('floor', 'A', 0);
    return Math.abs(marker.getBoundingClientRect().left - document.querySelector('#floor-buttons button.active')!.getBoundingClientRect().left);
  });
  expect(error).toBeLessThan(1);
});

test('事件在前一次移动中再次插入时从当前可见位置继续', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => ['一', '二', '三'].forEach(text => window.__motionHud.pushLog(text)));
  await page.waitForTimeout(250);
  const jump = await page.evaluate(() => {
    window.__motionHud.pushLog('四');
    const row = document.querySelectorAll<HTMLElement>('#ticker .log-row')[1];
    const animation = row.getAnimations().find(a => a.id === 'workbench:list-shift')!;
    animation.pause(); animation.currentTime = 60;
    const before = row.getBoundingClientRect().top;
    window.__motionHud.pushLog('五');
    return Math.abs(row.getBoundingClientRect().top - before);
  });
  expect(jump).toBeLessThan(0.5);
});

test('鼠标离开旧按钮不会抹掉另一按钮的键盘提示', async ({ page }) => {
  await fixture(page);
  await page.locator('#btn-view-reset').hover();
  await page.waitForTimeout(300);
  await page.locator('#btn-zoom-in').focus();
  await page.mouse.move(280, 80);
  await expect(page.locator('#tool-hint')).toBeVisible();
  await expect(page.locator('#tool-hint')).toHaveText('放大');
  await expect(page.locator('#btn-zoom-in')).toHaveAttribute('aria-describedby', 'tool-hint');
});

test('长时间停留后切换相邻工具仍立即显示提示', async ({ page }) => {
  await fixture(page);
  await page.clock.install();
  await page.locator('#btn-view-reset').hover();
  await page.clock.runFor(1500);
  await expect(page.locator('#tool-hint')).toBeVisible();
  await page.locator('#btn-zoom-in').hover();
  expect(await page.locator('#tool-hint').evaluate(el => ({ hidden: (el as HTMLElement).hidden, text: el.textContent }))).toEqual({ hidden: false, text: '放大' });
});

test('手机长按工具释放后不留下由延迟焦点触发的提示', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const page = await context.newPage();
  await fixture(page);
  const rect = (await page.locator('#btn-view-reset').boundingBox())!;
  const cdp = await context.newCDPSession(page);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 }] });
  await page.waitForTimeout(220);
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  await page.waitForTimeout(150);
  await expect(page.locator('#tool-hint')).toBeHidden();
  expect(await page.evaluate(() => window.__motionCalls)).toContain('reset');
  await context.close();
});
