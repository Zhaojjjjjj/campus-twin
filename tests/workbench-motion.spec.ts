import { test, expect, type Page } from '@playwright/test';
import type { Hud } from '../src/ui/hud';

declare global {
  interface Window {
    __motionHud: Hud;
    __motionCalls: string[];
    __motionDetail: HTMLElement;
    __polishFloor: HTMLButtonElement;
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
      onRoom() {},
      onHome() { hud.setContext('campus'); }, onBuildingLevel() { hud.setContext('building', building); },
      onAlarm() {}, onExplode() {}, onTime(hour) { window.__motionCalls.push(`time:${hour}`); },
      onView(view) { window.__motionCalls.push(`view:${view}`); },
      onReset() { window.__motionCalls.push('reset'); }, onZoom(factor) { window.__motionCalls.push(`zoom:${factor}`); }
    });
    window.__motionHud = hud;
    hud.setBuildings([
      { id: 'A', name: 'A座 · 研发中心', desc: '研发办公', floors: 8 },
      { id: 'B', name: 'B座 · 数据中心', desc: '数据机房', floors: 4 }
    ]);
    hud.positionBuildingLabels([{ id: 'A', x: 700, y: 470, visible: true }], { left: 254, top: 70, right: innerWidth, bottom: innerHeight - 32, width: innerWidth - 254, height: innerHeight - 102 });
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

async function crowdedLabels(page: Page, compact = false) {
  await fixture(page, 'reduce');
  await page.evaluate(compact => {
    const hud = window.__motionHud;
    hud.setBuildings(['A', 'B', 'C', 'D'].map(id => ({ id, name: `${id}座 · 综合办公中心`, desc: '办公', floors: 8 })));
    if (compact) {
      const root = document.querySelector<HTMLElement>('#ui')!;
      root.style.width = '170px';
      root.style.height = '180px';
      for (const el of root.querySelectorAll<HTMLElement>('.scene-top,.scene-time,.topbar,.statusbar,.space-nav')) el.hidden = true;
    }
    const canvas = compact ? { left: 0, top: 0, right: 170, bottom: 180, width: 170, height: 180 } : { left: 254, top: 70, right: innerWidth, bottom: innerHeight - 32, width: innerWidth - 254, height: innerHeight - 102 };
    hud.positionBuildingLabels(['A', 'B', 'C', 'D'].map(id => ({ id, x: compact ? 85 : 700, y: compact ? 110 : 470, visible: true })), canvas);
  }, compact);
}

async function labelProblems(page: Page) {
  return page.evaluate(() => {
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('[data-map-building]')];
    const boxes = buttons.map(el => ({ id: el.dataset.mapBuilding!, box: el.getBoundingClientRect(), el }));
    const problems: string[] = [];
    if (buttons.map(button => button.dataset.mapBuilding).join(',') !== 'A,B,C,D') problems.push('missing A/B/C/D native buttons');
    for (const { id, box, el } of boxes) {
      if (el.hidden || box.width < 44 || box.height < 44) problems.push(`${id}: target ${box.width}×${box.height}`);
      if (document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest('[data-map-building]') !== el) problems.push(`${id}: center blocked`);
    }
    for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
      const a = boxes[i].box, b = boxes[j].box;
      const gap = Math.max(b.left - a.right, a.left - b.right, b.top - a.bottom, a.top - b.bottom);
      if (gap < 30) problems.push(`${boxes[i].id}/${boxes[j].id}: gap ${gap}`);
    }
    return problems;
  });
}

test('[campus-layout] 复核 有效的HUD中间条带不应误判为代号溢出', async ({ page }) => {
  await fixture(page, 'reduce');
  const result = await page.evaluate(async () => {
    const { layoutBuildingLabels } = await import('/src/ui/label-layout.ts');
    return layoutBuildingLabels([{ id: 'A', x: 200, y: 230, width: 100, height: 44, visible: true }],
      { left: 0, top: 0, right: 400, bottom: 400 },
      [{ left: 0, top: 0, right: 400, bottom: 100 }, { left: 0, top: 200, right: 400, bottom: 400 }]);
  });
  expect(result.codes).toBe(false);
  expect(result.overflow).toBe(false);
  expect(result.placements).toHaveLength(1);
  expect(result.placements[0].top).toBeGreaterThanOrEqual(114);
  expect(result.placements[0].top + 44).toBeLessThanOrEqual(186);
});

test('[campus-layout] 复核 304×100安全条带允许四个44px代号单行排列', async ({ page }) => {
  await fixture(page, 'reduce');
  const result = await page.evaluate(async () => {
    const { layoutBuildingLabels } = await import('/src/ui/label-layout.ts');
    return layoutBuildingLabels(['A', 'B', 'C', 'D'].map(id => ({ id, x: 152, y: 50, width: 110, height: 44, visible: true })),
      { left: 0, top: 0, right: 304, bottom: 100 }, []);
  });
  expect(result.codes).toBe(true);
  expect(result.overflow).toBe(false);
  expect(result.placements.map(p => p.id)).toEqual(['A', 'B', 'C', 'D']);
  for (const p of result.placements) {
    expect(p.left).toBeGreaterThanOrEqual(14);
    expect(p.left + p.width).toBeLessThanOrEqual(290);
    expect(p.top).toBeGreaterThanOrEqual(14);
    expect(p.top + p.height).toBeLessThanOrEqual(86);
  }
});

test('[campus-layout] 重合屋顶锚点的四个原生标签仍可直接命中并保持节点', async ({ page }) => {
  await crowdedLabels(page);
  await expect.poll(() => labelProblems(page)).toEqual([]);
  const sameNodes = await page.evaluate(() => {
    const buttons = [...document.querySelectorAll('[data-map-building]')];
    window.__motionHud.positionBuildingLabels(['A', 'B', 'C', 'D'].map(id => ({ id, x: 702, y: 472, visible: true })), { left: 254, top: 70, right: innerWidth, bottom: innerHeight - 32, width: innerWidth - 254, height: innerHeight - 102 });
    return buttons.every((button, i) => button === document.querySelectorAll('[data-map-building]')[i]);
  });
  expect(sameNodes).toBe(true);
  await expect.poll(() => labelProblems(page)).toEqual([]);
});

test('[campus-layout] 极窄安全区域用同一批44px代号按钮降级而不删除入口', async ({ page }) => {
  await crowdedLabels(page, true);
  await expect.poll(() => labelProblems(page)).toEqual([]);
  for (const id of ['A', 'B', 'C', 'D']) {
    const label = page.locator(`[data-map-building="${id}"]`);
    await expect(label).toHaveAccessibleName(`进入 ${id}座 · 综合办公中心`);
    expect((await label.innerText()).trim()).toBe(id);
    const box = (await label.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(170);
    expect(box.y + box.height).toBeLessThanOrEqual(180);
  }
});

test('[campus-layout] 不足两行的极限区域保留可滚动的同批原生入口', async ({ page }) => {
  await crowdedLabels(page, true);
  await page.evaluate(() => {
    document.querySelector<HTMLElement>('#ui')!.style.height = '100px';
    window.__motionHud.positionBuildingLabels(['A', 'B', 'C', 'D'].map(id => ({ id, x: 85, y: 50, visible: true })),
      { left: 0, top: 0, right: 170, bottom: 100, width: 170, height: 100 });
  });
  await expect(page.locator('[data-map-building]')).toHaveCount(4);
  for (const id of ['A', 'B', 'C', 'D']) {
    await page.keyboard.press('Tab');
    const label = page.locator(`[data-map-building="${id}"]`);
    await expect(label).toBeFocused();
    expect(await label.evaluate(el => {
      const r = el.getBoundingClientRect();
      return r.width >= 44 && r.height >= 44 && r.top >= 0 && r.bottom <= 100 &&
        document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('[data-map-building]') === el;
    })).toBe(true);
  }
});

test('[campus-layout] 标签避让后非交互连接点仍停在真实屋顶投影', async ({ page }) => {
  await crowdedLabels(page);
  const overlay = page.locator('.map-connectors');
  await expect(overlay).toHaveAttribute('aria-hidden', 'true');
  expect(await overlay.evaluate(el => getComputedStyle(el).pointerEvents)).toBe('none');
  await expect(overlay.locator('circle')).toHaveCount(4);
  const points = await overlay.locator('circle').evaluateAll(nodes => nodes.map(node => [Number(node.getAttribute('cx')), Number(node.getAttribute('cy'))]));
  expect(points).toEqual([[700, 470], [700, 470], [700, 470], [700, 470]]);
  await expect(overlay.locator('line')).toHaveCount(4);
  const lines = await overlay.locator('line').evaluateAll(nodes => nodes.map(node => ['x1', 'y1', 'x2', 'y2'].map(key => Number(node.getAttribute(key)))));
  for (const line of lines) {
    expect(line.every(Number.isFinite)).toBe(true);
    expect(line.slice(2)).toEqual([700, 470]);
  }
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

async function selectedFloorGeometry(page: Page) {
  return page.evaluate(() => {
    const list = document.querySelector<HTMLElement>('#floor-buttons')!;
    const button = list.querySelector<HTMLButtonElement>('button.active')!;
    const marker = list.querySelector<HTMLElement>('.selection-indicator')!;
    const container = list.getBoundingClientRect(), selected = button.getBoundingClientRect(), indicator = marker.getBoundingClientRect();
    const left = container.left + list.clientLeft;
    return {
      visible: list.clientWidth > 0 && selected.left >= left - 1 && selected.right <= left + list.clientWidth + 1,
      error: Math.max(Math.abs(selected.left - indicator.left), Math.abs(selected.width - indicator.width)),
      scroll: list.scrollLeft
    };
  });
}

for (const motion of ['reduce', 'no-preference'] as const) {
  test(`精修：窄屏程序化切层自动露出选中项且不抢焦点（${motion}）`, async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await fixture(page, motion);
    await page.evaluate(() => window.__motionHud.setContext('floor', 'A', 0));
    await page.locator('#btn-alarm').focus();
    await page.evaluate(() => {
      window.__polishFloor = document.querySelector<HTMLButtonElement>('#floor-buttons button[data-f="7"]')!;
      window.__motionHud.setContext('floor', 'A', 7);
    });
    await expect.poll(async () => (await selectedFloorGeometry(page)).visible).toBe(true);
    await expect.poll(async () => (await selectedFloorGeometry(page)).error).toBeLessThan(1);
    await expect(page.locator('#btn-alarm')).toBeFocused();
    expect(await page.evaluate(() => window.__polishFloor === document.querySelector('#floor-buttons button.active'))).toBe(true);
    for (const floor of [0, 7, 0, 7]) await page.evaluate(floor => window.__motionHud.setContext('floor', 'A', floor), floor);
    await expect.poll(async () => (await selectedFloorGeometry(page)).visible).toBe(true);
    await expect.poll(async () => (await selectedFloorGeometry(page)).error).toBeLessThan(1);
    await expect(page.locator('#btn-alarm')).toBeFocused();
  });
}

test('精修：缩窄窗口和详情开关后选中楼层仍完整可见', async ({ page }) => {
  await fixture(page, 'reduce');
  await page.evaluate(() => window.__motionHud.setContext('floor', 'A', 7));
  expect((await selectedFloorGeometry(page)).visible).toBe(true);
  await page.setViewportSize({ width: 375, height: 812 });
  await expect.poll(async () => (await selectedFloorGeometry(page)).visible).toBe(true);
  await showElevator(page);
  await expect.poll(async () => (await selectedFloorGeometry(page)).visible).toBe(true);
  await expect.poll(async () => (await selectedFloorGeometry(page)).error).toBeLessThan(1);
  await page.evaluate(() => window.__motionHud.hideDetail());
  await expect.poll(async () => (await selectedFloorGeometry(page)).visible).toBe(true);
  await expect.poll(async () => (await selectedFloorGeometry(page)).error).toBeLessThan(1);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('精修：手动横滚不会被选中标记持续拉回', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await fixture(page, 'reduce');
  await page.evaluate(() => window.__motionHud.setContext('floor', 'A', 7));
  await expect.poll(async () => (await selectedFloorGeometry(page)).visible).toBe(true);
  await page.locator('#floor-buttons').evaluate(el => { el.scrollLeft = 0; });
  await page.waitForTimeout(250);
  const geometry = await selectedFloorGeometry(page);
  expect(geometry.scroll).toBe(0);
  expect(geometry.visible).toBe(false);
  expect(geometry.error).toBeLessThan(1);
});

test('精修：时间进度与初始值、端点、预设及键盘操作同步', async ({ page }) => {
  await fixture(page, 'reduce');
  const slider = page.locator('#time-slider');
  const progress = () => slider.evaluate(el => Number.parseFloat(getComputedStyle(el).getPropertyValue('--time-progress')));
  expect(await progress()).toBeCloseTo(10 / 24, 6);
  for (const [text, hour] of [['00:00', 0], ['24:00', 24], ['12:00', 12]] as const) {
    await page.evaluate(text => window.__motionHud.setClock(text), text);
    await expect(slider).toHaveValue(String(hour));
    await expect(slider).toHaveAttribute('aria-valuetext', text);
    await expect(page.locator('#time-val')).toHaveText(text);
    expect(await progress()).toBeCloseTo(hour / 24, 6);
  }
  await page.locator('#btn-night').click();
  expect(await progress()).toBeCloseTo(21 / 24, 6);
  await expect(page.locator('#btn-night')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#btn-day').click();
  expect(await progress()).toBeCloseTo(10 / 24, 6);
  await slider.press('Home');
  await slider.press('ArrowRight');
  await expect(slider).toHaveValue('0.1');
  await expect(slider).toHaveAttribute('aria-valuetext', '00:06');
  await expect(page.locator('#time-val')).toHaveText('00:06');
  expect(await progress()).toBeCloseTo(.1 / 24, 6);
  await expect(page.locator('#btn-day')).toHaveAttribute('aria-pressed', 'false');
  await expect(page.locator('#btn-night')).toHaveAttribute('aria-pressed', 'false');
  expect(await page.evaluate(() => window.__motionCalls)).toEqual(['time:21', 'time:10', 'time:0', 'time:0.1']);
});

test('精修：真实页面时间端点不被场景回调拉回起点', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__twin?.engine));
  const slider = page.locator('#time-slider');
  for (const [key, value, text, progress] of [
    ['End', '24', '24:00', 1], ['ArrowLeft', '23.9', '23:54', 23.9 / 24],
    ['Home', '0', '00:00', 0]
  ] as const) {
    await slider.press(key);
    await expect(slider).toHaveValue(value);
    await expect(slider).toHaveAttribute('aria-valuetext', text);
    await expect(page.locator('#time-val')).toHaveText(text);
    expect(await slider.evaluate(el => Number.parseFloat(getComputedStyle(el).getPropertyValue('--time-progress')))).toBeCloseTo(progress, 6);
    expect(await page.evaluate(() => window.__twin.engine!.hour)).toBeCloseTo(Number(value) % 24, 6);
  }
  await page.locator('#btn-day').click();
  await expect(slider).toHaveValue('10');
  await expect(page.locator('#time-val')).toHaveText('10:00');
});

test('精修：房间选择与档案摘要拥有统一可辨的键盘焦点', async ({ page }) => {
  await fixture(page, 'reduce');
  await page.evaluate(() => window.__motionHud.setContext('floor', 'A', 2));
  await page.keyboard.press('Tab');
  const outline = (selector: string) => page.locator(selector).evaluate(el => {
    const style = getComputedStyle(el);
    return { visible: el.matches(':focus-visible'), width: style.outlineWidth, style: style.outlineStyle, color: style.outlineColor };
  });
  await page.locator('#btn-view-reset').focus();
  const expected = await outline('#btn-view-reset');
  expect(expected.visible).toBe(true);
  expect(expected.width).toBe('2px');
  await page.locator('#room-select').focus();
  expect(await outline('#room-select')).toEqual(expected);
  await showElevator(page);
  await page.locator('.d-meta-summary').focus();
  expect(await outline('.d-meta-summary')).toEqual(expected);
  const clippedOutline = await page.locator('.d-meta-summary').evaluate(el => {
    const scroll = el.closest<HTMLElement>('.d-scroll')!;
    const bounds = scroll.getBoundingClientRect(), summary = el.getBoundingClientRect();
    const style = getComputedStyle(el);
    const outset = Number.parseFloat(style.outlineOffset) + Number.parseFloat(style.outlineWidth);
    const left = bounds.left + scroll.clientLeft;
    return Math.max(left - (summary.left - outset), summary.right + outset - left - scroll.clientWidth, 0);
  });
  expect(clippedOutline).toBeLessThanOrEqual(1);
  await page.locator('.d-meta-summary').press('Enter');
  await expect(page.locator('.d-meta-details')).toHaveAttribute('open', '');
  await expect(page.locator('.d-meta-summary')).toBeFocused();
});
