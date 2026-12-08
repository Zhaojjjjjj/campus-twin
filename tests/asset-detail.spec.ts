import { test, expect, type Page } from '@playwright/test';
import type { AssetState } from '../src/data/types';

type WritableStore = Window['__twin']['store'] & { setState(id: string, patch: Partial<AssetState>): void };

test.beforeEach(async ({ page }) => {
  await page.route('**/@vite/client', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
});

async function ready(page: Page) {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__twin?.store));
}

async function clickLight(page: Page) {
  const point = await page.evaluate(() => {
    const t = window.__twin;
    t.engine!.scene.updateMatrixWorld(true);
    t.engine!.camera.updateMatrixWorld(true);
    const floor = t.buildings!.find(b => b.cfg.id === 'A')!.floors[2];
    const pick = floor.instPicks.find(p => p.resolve(0) === 'A-F3-L1')!;
    const matrix = pick.mesh.matrix.clone();
    const mesh = pick.mesh as typeof pick.mesh & { getMatrixAt(i: number, matrix: typeof matrix): void };
    mesh.getMatrixAt(0, matrix);
    const v = mesh.position.clone().setFromMatrixPosition(matrix).applyMatrix4(mesh.matrixWorld).project(t.engine!.camera);
    const r = t.engine!.renderer.domElement.getBoundingClientRect();
    const x = r.left + (v.x + 1) * r.width / 2, y = r.top + (1 - v.y) * r.height / 2;
    return { x, y, canvas: document.elementFromPoint(x, y)?.id === 'scene' };
  });
  expect(point.canvas).toBe(true);
  await page.mouse.click(point.x, point.y);
}

test('实际点击灯具后可阅读长档案，同时操作和关闭始终可达', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => {
    window.__twin.enterBuilding('A');
    window.__twin.enterFloor(2);
    Object.assign(window.__twin.store.assets.get('A-F3-L1')!.meta,
      Object.fromEntries(Array.from({ length: 18 }, (_, i) => [`扩展档案${i}`, `档案字段${i}`])));
  });
  await clickLight(page);
  const panel = page.locator('#detail');
  await expect(panel).toContainText('A-F3-L1');
  await expect(panel.locator('.d-source')).toContainText('模拟数据');
  await expect(panel.locator('.d-updated')).toContainText('更新于');
  await panel.locator('.d-meta-details summary').click();
  await panel.locator('.d-scroll').evaluate(el => { el.scrollTop = el.scrollHeight; });
  const visible = await panel.evaluate(el => {
    const inside = (selector: string) => {
      const button = el.querySelector<HTMLElement>(selector)!;
      const r = button.getBoundingClientRect(), p = el.getBoundingClientRect();
      return r.top >= p.top && r.bottom <= p.bottom && button.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
    };
    return { close: inside('.d-close'), action: inside('.d-actions .btn') };
  });
  expect(visible).toEqual({ close: true, action: true });
  const before = await page.evaluate(() => window.__twin.store.getState('A-F3-L1')?.on);
  await panel.locator('.d-actions .btn').click();
  await expect.poll(() => page.evaluate(() => window.__twin.store.getState('A-F3-L1')?.on)).toBe(!before);
  await expect(panel.locator('.d-action-feedback')).toContainText('已调用');
  await expect(panel.locator('.d-action-feedback')).toHaveAttribute('role', 'status');
  await expect(panel.locator('.d-action-feedback')).toHaveAttribute('aria-live', 'polite');
});
test('环境指标有单位，来源和更新时间与实际状态一致', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => window.__twin.showAssetDetail('A-F3-SE-1'));
  await expect(page.locator('.d-metric-row', { hasText: '温度' })).toContainText('°C');
  await expect(page.locator('.d-metric-row', { hasText: '湿度' })).toContainText('%');
  await expect(page.locator('.d-metric-row', { hasText: 'CO2' })).toContainText('ppm');
  await expect(page.locator('.d-source')).toHaveText('模拟数据');
  const timestamp = await page.locator('.d-updated time').getAttribute('datetime');
  expect(timestamp).toBeTruthy();
  expect(Date.parse(timestamp!)).toBeGreaterThan(Date.now() - 30000);
});

test('电梯楼层操作在面板内可见，档案不展示内部建模参数', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => window.__twin.showAssetDetail('A-EL1'));
  await expect(page.locator('.d-action-note')).toContainText('选择目标楼层');
  await expect(page.locator('.elevator-actions .btn')).toHaveCount(8);
  await page.locator('.d-meta-details summary').click();
  await expect(page.locator('.d-scroll')).not.toContainText('floorH');
  await expect(page.locator('.d-scroll')).not.toContainText('floors');
  await expect(page.locator('.d-scroll')).toContainText('FastLift');
  const a = await page.locator('.d-action-section').boundingBox();
  const p = await page.locator('#detail').boundingBox();
  expect(a!.y + a!.height).toBeLessThanOrEqual(p!.y + p!.height + 1);
});

test('遥测更新保留档案展开、阅读位置及键盘焦点，切换设备重置阅读', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => {
    Object.assign(window.__twin.store.assets.get('A-F3-SE-1')!.meta,
      Object.fromEntries(Array.from({ length: 18 }, (_, i) => [`扩展档案${i}`, `档案字段${i}`])));
    window.__twin.showAssetDetail('A-F3-SE-1');
  });
  await page.locator('.d-meta-details summary').click();
  const before = await page.evaluate(() => {
    const summary = document.querySelector<HTMLElement>('.d-meta-details summary')!;
    summary.focus({ preventScroll: true });
    const body = document.querySelector<HTMLElement>('.d-scroll')!;
    body.scrollTop = 96;
    const position = body.scrollTop;
    (window.__twin.store as WritableStore).setState('A-F3-SE-1', { metrics: { 温度: 25, 湿度: 55, CO2: 510 } });
    return position;
  });
  expect(before).toBeGreaterThan(0);
  await expect(page.locator('.d-meta-details')).toHaveAttribute('open', '');
  await expect(page.locator('.d-meta-details summary')).toBeFocused();
  expect(await page.locator('.d-scroll').evaluate(el => el.scrollTop)).toBe(before);
  await page.evaluate(() => window.__twin.showAssetDetail('A-F3-L1'));
  await expect(page.locator('#detail')).toContainText('A-F3-L1');
  await expect(page.locator('.d-meta-details')).not.toHaveAttribute('open', '');
  expect(await page.locator('.d-scroll').evaluate(el => el.scrollTop)).toBe(0);
});

test('未同步和离线不伪造开关状态，长文本可安全阅读', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => {
    const store = window.__twin.store as WritableStore & { states: Map<string, AssetState> };
    store.states.delete('A-F3-L1');
    store.assets.get('A-F3-L1')!.name = '<img src=x onerror="window.detailInjection=true">' + '未同步照明设备'.repeat(8);
    window.__twin.showAssetDetail('A-F3-L1');
  });
  await expect(page.locator('.d-status')).toContainText('状态待同步');
  await expect(page.locator('.d-state-note')).toContainText('尚未收到');
  await expect(page.locator('.d-updated')).toContainText('暂无更新时间');
  await expect(page.locator('.d-action-note')).toHaveText('等待设备状态同步');
  await expect(page.locator('.d-heading img')).toHaveCount(0);
  await page.evaluate(() => (window.__twin.store as WritableStore).setState('A-F3-L1', { status: 'offline', on: false }));
  await expect(page.locator('.d-actions .btn')).toBeDisabled();
  await expect(page.locator('.d-action-note')).toHaveText('设备离线，操作已停用');

  await expect(page.locator('.d-status')).toContainText('离线');
});

test('详情收到无效设备时间戳时使用安全提示而不抛出异常', async ({ page }) => {
  await ready(page);
  const result = await page.evaluate(async () => {
    const { renderDetail } = await import('/src/ui/detail.ts');
    const info = window.__twin.store.assets.get('A-F3-L1')!;
    const el = document.createElement('div');
    renderDetail(el, info, { status: 'online', ts: Number.POSITIVE_INFINITY }, [], () => {}, '模拟数据');
    return { updated: el.querySelector('.d-updated')?.textContent, time: el.querySelector('time')?.getAttribute('datetime') };
  });
  expect(result).toEqual({ updated: '更新时间不可用', time: undefined });
});

test('命令异常保持可读，后续状态刷新不会抹掉错误或移走焦点', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => {
    window.__twin.showAssetDetail('A-F3-L1');
    const store = window.__twin.store as WritableStore & { command: () => void };
    store.command = () => { throw new Error('连接已断开'); };
  });
  await page.locator('.d-actions .btn').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('.d-action-feedback')).toContainText('连接已断开');
  await page.evaluate(() => (window.__twin.store as WritableStore).setState('A-F3-L1', { on: false }));
  await expect(page.locator('.d-action-feedback')).toContainText('连接已断开');
  await expect(page.locator('.d-actions .btn')).toBeFocused();
  await expect(page.locator('.d-action-feedback')).toHaveAttribute('role', 'alert');
  await expect(page.locator('.d-action-feedback')).toHaveAttribute('aria-live', 'assertive');
  await expect(page.locator('.d-action-feedback')).toHaveClass(/is-error/);
});

test('手机触摸设备后操作可见，保留楼层导航，关闭恢复场景时间', async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, reducedMotion: 'reduce' });
  const page = await context.newPage();
  try {
    await page.goto('http://127.0.0.1:5185/');
    await page.waitForFunction(() => Boolean(window.__twin?.store));
    await page.evaluate(() => { window.__twin.enterBuilding('A'); window.__twin.enterFloor(2); });
    const point = await page.evaluate(() => {
      const t = window.__twin, e = t.engine!;
      e.scene.updateMatrixWorld(true); e.camera.updateMatrixWorld(true);
      const p = t.buildings!.find(b => b.cfg.id === 'A')!.floors[2].instPicks.find(p => p.resolve(0) === 'A-F3-L1')!;
      const m = p.mesh.matrix.clone();
      const mesh = p.mesh as typeof p.mesh & { getMatrixAt(i: number, matrix: typeof m): void };
      mesh.getMatrixAt(0, m);
      const v = mesh.position.clone().setFromMatrixPosition(m).applyMatrix4(mesh.matrixWorld).project(e.camera);
      const r = e.renderer.domElement.getBoundingClientRect();
      return { x: r.left + (v.x + 1) * r.width / 2, y: r.top + (1 - v.y) * r.height / 2 };
    });
    await page.touchscreen.tap(point.x, point.y);
    await expect(page.locator('#detail')).toContainText('A-F3-L1');
    await expect(page.locator('.scene-time')).toBeHidden();
    const p = await page.locator('#detail').boundingBox(), f = await page.locator('#floor-dock').boundingBox();
    expect(p!.y + p!.height).toBeLessThanOrEqual(f!.y + 1);
    for (const selector of ['.d-close', '.d-actions .btn']) {
      const b = await page.locator(selector).boundingBox();
      expect(b!.height).toBeGreaterThanOrEqual(44);
      expect(b!.width).toBeGreaterThanOrEqual(44);
      expect(await page.locator(selector).evaluate(el => {
        const r = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2));
      })).toBe(true);
    }
    await page.locator('.d-actions .btn').tap();
    await page.locator('.d-close').tap();
    await expect(page.locator('#detail')).toBeHidden();
    await expect(page.locator('.scene-time')).toBeVisible();
    await page.evaluate(() => window.__twin.showAssetDetail('A-F3-L1'));
    await page.locator('#floor-buttons [data-f="3"]').tap();
    await expect(page.locator('#detail')).toBeHidden();
    await expect(page.locator('#crumb')).toContainText('4F');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  } finally { await context.close(); }
});
for (const viewport of [{ width: 390, height: 844 }, { width: 812, height: 375 }]) {
  test(`手机摘要 ${viewport.width}×${viewport.height}保留来源与操作，展开不改变镜头或历史`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await ready(page);
    await page.evaluate(() => {
      window.__twin.enterBuilding('A'); window.__twin.enterFloor(2);
      window.__twin.showAssetDetail('A-F3-L1');
    });
    const toggle = page.locator('.d-summary-toggle');
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(page.locator('.d-scroll')).toBeHidden();
    await expect(page.locator('.d-source')).toBeVisible();
    await expect(page.locator('.d-health')).toContainText('本地模拟');
    await expect(page.locator('.d-health')).toBeVisible();
    await expect(page.locator('.d-primary-state')).toBeVisible();
    await expect(page.locator('.d-actions .btn')).toBeVisible();
    const compact = await page.locator('#detail').boundingBox();
    const before = await page.evaluate(() => {
      const e = window.__twin.engine!;
      const fly = e.flyTo;
      (window as any).__summaryFlights = 0;
      e.flyTo = (...args) => { (window as any).__summaryFlights++; return fly(...args); };
      return { position: e.camera.position.toArray(), target: e.controls.target.toArray(), offset: { ...e.camera.view }, url: location.href, length: history.length };
    });
    for (const selector of ['.d-summary-toggle', '.d-close', '.d-actions .btn', '.d-share']) {
      const button = page.locator(selector);
      const box = await button.boundingBox();
      expect(box!.width, selector).toBeGreaterThanOrEqual(44);
      expect(box!.height, selector).toBeGreaterThanOrEqual(44);
      expect(await button.evaluate(el => {
        const r = el.getBoundingClientRect(), hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
        return Boolean(hit && (hit === el || el.contains(hit)));
      }), selector).toBe(true);
    }
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(page.locator('.d-scroll')).toBeVisible();
    if (viewport.height > 460) expect((await page.locator('#detail').boundingBox())!.height).toBeGreaterThan(compact!.height + 40);
    else expect(compact!.width).toBeLessThanOrEqual(viewport.width * .45);
    await toggle.click();
    await expect(page.locator('.d-scroll')).toBeHidden();
    const after = await page.evaluate(() => {
      const e = window.__twin.engine!;
      return { position: e.camera.position.toArray(), target: e.controls.target.toArray(), offset: { ...e.camera.view }, url: location.href, length: history.length, flights: (window as any).__summaryFlights };
    });
    expect(after).toEqual({ ...before, flights: 0 });
  });
}

test('手机电梯详情的楼层按钮完整位于详情面板内', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page);
  await page.evaluate(() => window.__twin.showAssetDetail('A-EL1'));
  const bounds = await page.evaluate(() => {
    const panel = document.querySelector<HTMLElement>('#detail')!.getBoundingClientRect();
    const actions = document.querySelector<HTMLElement>('.d-action-section')!.getBoundingClientRect();
    const buttons = [...document.querySelectorAll<HTMLElement>('.elevator-actions .btn')].map(button => {
      const rect = button.getBoundingClientRect();
      return { top: rect.top, bottom: rect.bottom, height: rect.height };
    });
    return { panel, actions, buttons };
  });
  expect(bounds.actions.bottom).toBeLessThanOrEqual(bounds.panel.bottom + 1);
  expect(bounds.buttons).toHaveLength(8);
  bounds.buttons.forEach(button => expect(button.height).toBeGreaterThanOrEqual(40));
  expect(Math.min(...bounds.buttons.map(button => button.top))).toBeGreaterThanOrEqual(bounds.actions.top);
  expect(Math.max(...bounds.buttons.map(button => button.bottom))).toBeLessThanOrEqual(bounds.actions.bottom);
});

test('手机矮屏详情避开顶栏，压缩楼层栏后电梯操作仍完整可见', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 568 });
  await ready(page);
  await page.evaluate(() => { window.__twin.enterBuilding('A'); window.__twin.enterFloor(2); window.__twin.showAssetDetail('A-EL1'); });
  const bounds = await page.evaluate(() => {
    const rect = (selector: string) => document.querySelector<HTMLElement>(selector)!.getBoundingClientRect();
    return { panel: rect('#detail'), bar: rect('.topbar'), dock: rect('#floor-dock'), actions: rect('.d-action-section'), buttons: [...document.querySelectorAll<HTMLElement>('.elevator-actions .btn')].map(el => el.getBoundingClientRect()) };
  });
  expect(bounds.panel.top).toBeGreaterThanOrEqual(bounds.bar.bottom);
  expect(bounds.panel.bottom).toBeLessThanOrEqual(bounds.dock.top);
  expect(bounds.actions.bottom).toBeLessThanOrEqual(bounds.panel.bottom + 1);
  expect(bounds.buttons).toHaveLength(8);
  expect(Math.max(...bounds.buttons.map(button => button.bottom))).toBeLessThanOrEqual(bounds.actions.bottom);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('超矮屏电梯目标横向可浏览，固定操作区不被屏幕裁切', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 400 });
  await ready(page);
  await page.evaluate(() => window.__twin.showAssetDetail('A-EL1'));
  const result = await page.evaluate(() => {
    const panel = document.querySelector<HTMLElement>('#detail')!.getBoundingClientRect();
    const bar = document.querySelector<HTMLElement>('.topbar')!.getBoundingClientRect();
    const actions = document.querySelector<HTMLElement>('.d-action-section')!;
    const buttons = [...actions.querySelectorAll<HTMLElement>('.btn')];
    const row = actions.querySelector<HTMLElement>('.elevator-actions')!;
    return { panel: { top: panel.top, bottom: panel.bottom }, barBottom: bar.bottom, actionsBottom: actions.getBoundingClientRect().bottom, client: row.clientWidth, scroll: row.scrollWidth, heights: buttons.map(button => button.getBoundingClientRect().height), buttonCount: buttons.length };
  });
  expect(result.panel.top).toBeGreaterThanOrEqual(result.barBottom);
  expect(result.panel.bottom).toBeLessThanOrEqual(356);
  expect(result.actionsBottom).toBeLessThanOrEqual(result.panel.bottom + 1);
  expect(result.buttonCount).toBe(8);
  expect(result.heights.every(height => height >= 44)).toBe(true);
  expect(result.scroll).toBeGreaterThan(result.client);
  await page.locator('.elevator-actions').evaluate(el => { el.scrollLeft = el.scrollWidth; });
  expect(await page.locator('.elevator-actions .btn').nth(7).evaluate(el => {
    const r = el.getBoundingClientRect(), p = document.querySelector('#detail')!.getBoundingClientRect();
    return r.left >= p.left && r.right <= p.right;
  })).toBe(true);
});

test('手机电梯调用后仍有可读参数区，回执和操作不越界', async ({ page }) => {
  for (const height of [844, 568]) {
    await page.setViewportSize({ width: 390, height });
    await ready(page);
    await page.evaluate(() => { window.__twin.enterBuilding('A'); window.__twin.enterFloor(2); window.__twin.showAssetDetail('A-EL1'); });
    await page.locator('.d-summary-toggle').click();
    await page.locator('.elevator-actions .btn').nth(2).click();
    await expect(page.locator('.d-action-feedback')).toContainText('已调用：3F');
    const bounds = await page.evaluate(() => {
      const rect = (selector: string) => document.querySelector<HTMLElement>(selector)!.getBoundingClientRect();
      return { body: rect('.d-scroll'), actions: rect('.d-action-section'), panel: rect('#detail'), floor: rect('#floor-dock') };
    });
    expect(bounds.body.height).toBeGreaterThanOrEqual(height === 844 ? 96 : 80);
    expect(bounds.actions.bottom).toBeLessThanOrEqual(bounds.panel.bottom);
    expect(bounds.panel.bottom).toBeLessThanOrEqual(bounds.floor.top);
  }
});

test('手机超长名称不挤掉操作，完整名称可在档案中查看', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 568 });
  await ready(page);
  const name = '研发团队照明分区设备'.repeat(10);
  await page.evaluate(name => {
    window.__twin.enterBuilding('A'); window.__twin.enterFloor(2);
    window.__twin.store.assets.get('A-F3-L1')!.name = name;
    window.__twin.showAssetDetail('A-F3-L1');
  }, name);
  await page.locator('.d-summary-toggle').click();
  const bounds = await page.evaluate(() => {
    const rect = (selector: string) => document.querySelector<HTMLElement>(selector)!.getBoundingClientRect();
    return { head: rect('.d-head'), body: rect('.d-scroll'), actions: rect('.d-action-section'), panel: rect('#detail') };
  });
  expect(bounds.head.height).toBeLessThanOrEqual(68);
  expect(bounds.body.height).toBeGreaterThanOrEqual(80);
  expect(bounds.actions.bottom).toBeLessThanOrEqual(bounds.panel.bottom);
  await page.locator('.d-meta-summary').click();
  await expect(page.locator('.d-meta-details .kv', { hasText: '设备名称' }).locator('dd')).toHaveText(name);
});
