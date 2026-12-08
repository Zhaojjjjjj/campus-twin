import { test, expect, type Page } from '@playwright/test';

const samples = [
  { building: 'A', floor: 2, kind: 'work', label: 'A3 研发办公' },
  { building: 'B', floor: 1, kind: 'rack', label: 'B2 机房' },
  { building: 'C', floor: 0, kind: 'workshop', label: 'C1 工坊' },
  { building: 'D', floor: 0, kind: 'auditorium', label: 'D1 报告厅' }
];
const viewports = [{ width: 1440, height: 960 }, { width: 390, height: 844 }, { width: 812, height: 375 }];

test.beforeEach(async ({ page }) => {
  await page.route('**/@vite/client', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
});

async function ready(page: Page, building = 'A', floor = 2) {
  await page.goto(`/#v1/floor/${building}/${floor + 1}?time=600`);
  await page.waitForFunction(() => Boolean(window.__twin?.engine));
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
}

// Observe the authored view, without fixing camera pose, aspect, controls or projection.
async function observe(page: Page, target: 'floor' | 'room' | 'asset') {
  return page.evaluate(async target => {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const { engine: e, buildings, context } = window.__twin;
    const b = buildings.find(b => b.cfg.id === context.buildingId)!;
    const f = b.floors[context.floorIdx];
    const room = f.group.userData.interiorPlan.rooms.find((r: { id: string }) => r.id === context.roomId);
    e!.scene.updateMatrixWorld(true);
    e!.camera.updateMatrixWorld(true);
    const rect = (r: DOMRect) => ({ left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height });
    const canvas = rect(e!.renderer.domElement.getBoundingClientRect());
    const overlays = ['.scene-top', '.scene-time', '#floor-dock', '#detail'].flatMap(selector => {
      const el = document.querySelector<HTMLElement>(selector)!;
      const r = el.getBoundingClientRect();
      return r.width && r.height && getComputedStyle(el).visibility !== 'hidden' ? [{ selector, ...rect(r) }] : [];
    });
    const marker = e!.scene.getObjectByName('asset-selection') as import('three').Box3Helper;
    const min = target === 'asset' ? marker.box.min.toArray() : target === 'room'
      ? [b.cfg.x + room.x0, context.floorIdx * b.cfg.floorH, b.cfg.z + room.z0]
      : [b.cfg.x - b.cfg.w / 2, context.floorIdx * b.cfg.floorH, b.cfg.z - b.cfg.d / 2];
    const max = target === 'asset' ? marker.box.max.toArray() : target === 'room'
      ? [b.cfg.x + room.x1, (context.floorIdx + 1) * b.cfg.floorH, b.cfg.z + room.z1]
      : [b.cfg.x + b.cfg.w / 2, (context.floorIdx + 1) * b.cfg.floorH, b.cfg.z + b.cfg.d / 2];
    const project = (xyz: number[]) => {
      const p = e!.controls.target.clone().set(xyz[0], xyz[1], xyz[2]).project(e!.camera);
      return { x: canvas.left + (p.x + 1) * canvas.width / 2, y: canvas.top + (1 - p.y) * canvas.height / 2, z: p.z };
    };
    const points = [];
    for (const x of [min[0], max[0]]) for (const y of [min[1], max[1]]) for (const z of [min[2], max[2]]) points.push(project([x, y, z]));
    const bounds = { left: Math.min(...points.map(p => p.x)), top: Math.min(...points.map(p => p.y)),
      right: Math.max(...points.map(p => p.x)), bottom: Math.max(...points.map(p => p.y)) };
    const projectedTarget = project(e!.controls.target.toArray());
    return { canvas, overlays, points, bounds, projectedTarget, target: e!.controls.target.toArray(),
      expectedRoom: room ? [b.cfg.x + (room.x0 + room.x1) / 2, context.floorIdx * b.cfg.floorH + 1, b.cfg.z + (room.z0 + room.z1) / 2] : null,
      distance: e!.camera.position.distanceTo(e!.controls.target), minDistance: e!.controls.minDistance, maxDistance: e!.controls.maxDistance,
      offset: e!.camera.view ? { ...e!.camera.view } : null,
      overflow: document.documentElement.scrollWidth > innerWidth };
  }, target);
}

type Observation = Awaited<ReturnType<typeof observe>>;
function expectVisible(sample: Observation) {
  expect(sample.overflow).toBe(false);
  for (const point of sample.points) {
    expect(Number.isFinite(point.x) && Number.isFinite(point.y) && Number.isFinite(point.z)).toBe(true);
    expect(point.z).toBeGreaterThan(-1);
    expect(point.z).toBeLessThan(1);
    expect(point.x).toBeGreaterThanOrEqual(sample.canvas.left + 7);
    expect(point.x).toBeLessThanOrEqual(sample.canvas.right - 7);
    expect(point.y).toBeGreaterThanOrEqual(sample.canvas.top + 7);
    expect(point.y).toBeLessThanOrEqual(sample.canvas.bottom - 7);
  }
  for (const overlay of sample.overlays) {
    const gap = Math.max(overlay.left - sample.bounds.right, sample.bounds.left - overlay.right,
      overlay.top - sample.bounds.bottom, sample.bounds.top - overlay.bottom);
    expect(gap, `${overlay.selector} intersects model bounds: ${JSON.stringify(sample)}`).toBeGreaterThanOrEqual(7);
  }
  expect(sample.distance).toBeGreaterThanOrEqual(sample.minDistance);
  expect(sample.distance).toBeLessThan(sample.maxDistance);
  expect(sample.offset?.enabled).toBe(true);
  expect(sample.offset!.fullWidth).toBeCloseTo(sample.canvas.width, 1);
  expect(sample.offset!.fullHeight).toBeCloseTo(sample.canvas.height, 1);
  expect(sample.projectedTarget.x).toBeCloseTo(sample.canvas.left + sample.canvas.width / 2 - sample.offset!.offsetX, 1);
  expect(sample.projectedTarget.y).toBeCloseTo(sample.canvas.top + sample.canvas.height / 2 - sample.offset!.offsetY, 1);
}

for (const viewport of viewports) {
  for (const sample of samples) {
    test(`[interior-viewport] ${viewport.width}×${viewport.height} ${sample.label}总览、房间与定位设备避开真实HUD`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await ready(page, sample.building, sample.floor);
      expectVisible(await observe(page, 'floor'));
      const room = await page.evaluate(({ building, floor, kind }) => {
        const f = window.__twin.buildings.find(b => b.cfg.id === building)!.floors[floor];
        const room = f.group.userData.interiorPlan.rooms.find((r: { kind: string }) => r.kind === kind);
        if (!room) throw new Error(`Missing representative ${kind} room in ${building}/${floor + 1}`);
        const asset = f.assets.find(a => a.info.roomId === room.id && a.info.type === 'light');
        if (!asset) throw new Error(`Missing representative light in ${room.id}`);
        return { id: room.id, asset: asset.info.id };
      }, sample);
      await page.locator('#room-select').selectOption(room.id);
      await expect(page.getByRole('button', { name: '返回楼层总览', exact: true })).toBeVisible();
      const focused = await observe(page, 'room');
      expectVisible(focused);
      focused.target.forEach((value, i) => expect(value).toBeCloseTo(focused.expectedRoom![i], 4));
      await page.evaluate(id => window.__twin.showAssetDetail(id), room.asset);
      await expect(page.locator('#detail')).toBeVisible();
      expectVisible(await observe(page, 'asset'));
      await page.locator('.d-close').click();
      await expect(page.locator('#room-select')).toHaveValue(room.id);
      expectVisible(await observe(page, 'room'));
    });
  }
}

for (const viewport of [{ width: 812, height: 375 }, { width: 568, height: 320 }]) {
  test(`[interior-viewport] ${viewport.width}×${viewport.height}楼层控制列释放连续模型区域且控件可命中`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await ready(page);
    await page.locator('#room-select').scrollIntoViewIfNeeded();
    const layout = await page.evaluate(() => {
      const rect = (selector: string) => {
        const r = document.querySelector(selector)!.getBoundingClientRect();
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width };
      };
      const canvas = rect('#scene');
      const overlays = ['.scene-top', '#floor-dock', '.scene-time'].map(rect);
      const hits = ['#room-select', '#btn-view-reset', '#floor-buttons .active', '#time-slider', '#btn-night'].map(selector => {
        const el = document.querySelector<HTMLElement>(selector)!;
        const r = el.getBoundingClientRect();
        const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
        return { selector, width: r.width, height: r.height, hit: Boolean(hit && (hit === el || el.contains(hit))) };
      });
      return { canvas, overlays, hits };
    });
    for (const overlay of layout.overlays) {
      expect(overlay.left).toBeCloseTo(16, 1);
      expect(overlay.width).toBeLessThanOrEqual(280);
      expect(overlay.right).toBeLessThanOrEqual(layout.canvas.left + layout.canvas.width / 2 - 8);
    }
    expect(layout.overlays[0].bottom).toBeLessThanOrEqual(layout.overlays[1].top - 4);
    expect(layout.overlays[1].bottom).toBeLessThanOrEqual(layout.overlays[2].top - 4);
    for (const control of layout.hits) {
      expect(control.hit, control.selector).toBe(true);
      expect(control.width, control.selector).toBeGreaterThanOrEqual(44);
      expect(control.height, control.selector).toBeGreaterThanOrEqual(44);
    }
    expectVisible(await observe(page, 'floor'));
  });
}

test('[interior-viewport] 390×400极短竖屏仍保留有效楼层与房间构图区', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 400 });
  await ready(page);
  expectVisible(await observe(page, 'floor'));
  await page.locator('#room-select').selectOption('A-F3-R1');
  expectVisible(await observe(page, 'room'));
  await expect(page.getByRole('button', { name: '返回楼层总览', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: '重置视角', exact: true })).toBeVisible();
  const controls = await page.evaluate(() => ['#room-select', '#btn-view-reset', '#btn-room-back'].map(selector => {
    const el = document.querySelector<HTMLElement>(selector)!;
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint((r.left + r.right) / 2, (r.top + r.bottom) / 2);
    return { selector, width: r.width, height: r.height, hit: Boolean(hit && (hit === el || el.contains(hit))) };
  }));
  for (const control of controls) {
    expect(control.hit, control.selector).toBe(true);
    expect(control.width, control.selector).toBeGreaterThanOrEqual(44);
    expect(control.height, control.selector).toBeGreaterThanOrEqual(44);
  }
});

test('[interior-viewport] 房间时间展示更新不重建导航或反复失效布局', async ({ page }) => {
  await ready(page);
  await page.locator('#room-select').selectOption('A-F3-R1');
  const result = await page.evaluate(() => {
    const crumb = document.querySelector('#crumb')!;
    const home = crumb.querySelector('button');
    const observer = new MutationObserver(() => {});
    observer.observe(crumb, { childList: true, subtree: true });
    const slider = document.querySelector<HTMLInputElement>('#time-slider')!;
    slider.value = '13';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
    const changes = observer.takeRecords().length;
    observer.disconnect();
    return { changes, sameNavigation: crumb.querySelector('button') === home, room: window.__twin.context.roomId,
      selectedRoom: (document.querySelector('#room-select') as HTMLSelectElement).value, hash: location.hash };
  });
  expect(result.changes).toBe(0);
  expect(result.room).toBe('A-F3-R1');
  expect(result.selectedRoom).toBe('A-F3-R1');
  expect(result.hash).toContain('room=A-F3-R1');
});

test('[interior-viewport] 楼层退出构图中途手动接管仍清除楼层投影偏移', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await ready(page);
  expect(await page.evaluate(() => window.__twin.engine!.camera.view?.enabled)).toBe(true);
  await page.keyboard.press('Escape');
  await expect.poll(() => page.evaluate(() => window.__twin.context.mode)).toBe('building');
  await page.waitForTimeout(120);
  const transitioning = await page.evaluate(() => ({ enabled: window.__twin.engine!.camera.view?.enabled, offsetY: window.__twin.engine!.camera.view?.offsetY }));
  expect(transitioning.enabled).toBe(true);
  expect(transitioning.offsetY).not.toBe(0);
  await page.evaluate(() => window.__twin.engine!.controls.dispatchEvent({ type: 'start' }));
  await page.waitForTimeout(800);
  expect(await page.evaluate(() => window.__twin.engine!.camera.view?.enabled)).not.toBe(true);
});

test('[interior-viewport] 手动接管后resize不夺回镜头，显式重置才重新构图', async ({ page }) => {
  await ready(page);
  await page.locator('#room-select').selectOption('A-F3-R1');
  const before = await page.evaluate(() => {
    const e = window.__twin.engine!;
    e.controls.dispatchEvent({ type: 'start' });
    const fly = e.flyTo;
    (window as any).__interiorFlights = 0;
    e.flyTo = (...args) => { (window as any).__interiorFlights++; return fly(...args); };
    return { position: e.camera.position.toArray(), target: e.controls.target.toArray(), url: location.href, history: history.length };
  });
  await page.setViewportSize({ width: 1120, height: 800 });
  await expect.poll(() => page.evaluate(() => window.__twin.engine!.camera.aspect)).toBeCloseTo((1120 - 254) / (800 - 70 - 32), 5);
  const after = await page.evaluate(() => ({ position: window.__twin.engine!.camera.position.toArray(),
    target: window.__twin.engine!.controls.target.toArray(), url: location.href, history: history.length, flights: (window as any).__interiorFlights }));
  expect(after).toEqual({ ...before, flights: 0 });
  await page.getByRole('button', { name: '重置视角', exact: true }).click();
  expectVisible(await observe(page, 'floor'));
  expect(await page.evaluate(() => window.__twin.context.roomId)).toBe('');
  expect(await page.evaluate(() => (window as any).__interiorFlights)).toBe(1);
});

test('[interior-viewport] 预热后重复房间、设备和摘要切换保持WebGL资源平台', async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page);
  const rooms = await page.evaluate(() => {
    const f = window.__twin.buildings[0].floors[2];
    return f.group.userData.interiorPlan.rooms.flatMap((room: { id: string }) => {
      const asset = f.assets.find(a => a.info.roomId === room.id && a.info.type === 'light');
      return asset ? [{ id: room.id, asset: asset.info.id }] : [];
    }).slice(0, 2);
  });
  expect(rooms).toHaveLength(2);
  const cycle = async () => {
    for (const room of rooms) {
      await page.locator('#room-select').selectOption(room.id);
      await page.evaluate(id => window.__twin.showAssetDetail(id), room.asset);
      await page.locator('.d-summary-toggle').click();
      await page.locator('.d-summary-toggle').click();
      await page.locator('.d-close').click();
    }
    await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  };
  const snapshot = () => page.evaluate(() => ({ ...window.__twin.engine!.renderer.info.memory }));
  await cycle();
  await cycle();
  const baseline = await snapshot();
  expect(baseline.geometries).toBeGreaterThan(0);
  expect(baseline.textures).toBeGreaterThan(0);
  const samples = [];
  for (let i = 0; i < 4; i++) {
    await cycle();
    samples.push(await snapshot());
    expect(samples[i]).toEqual(baseline);
  }
  await testInfo.attach('interior-ui-resource-platform.json', { body: JSON.stringify({ baseline, samples }, null, 2), contentType: 'application/json' });
});
