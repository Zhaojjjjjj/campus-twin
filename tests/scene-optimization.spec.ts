import { test, expect, type Page } from '@playwright/test';

async function ready(page: Page) {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__twin?.buildings));
}

for (const exit of ['floor', 'building', 'campus', 'other-building'] as const) {
  test(`房间近景经${exit}退出后恢复旧层标签`, async ({ page }) => {
    await ready(page);
    await page.evaluate(() => { window.__twin.enterBuilding('A'); window.__twin.enterFloor(2); });
    await page.locator('#room-select').selectOption('A-F3-R1');
    const hidden = () => page.evaluate(() => {
      const labels: boolean[] = [];
      window.__twin.buildings[0].floors[2].interior.traverse(object => {
        if (object.name.startsWith('room-label-')) labels.push(object.visible);
      });
      return labels;
    });
    expect((await hidden()).every(value => !value)).toBe(true);
    if (exit === 'floor') await page.evaluate(() => window.__twin.enterFloor(3));
    else if (exit === 'building') {
      await page.keyboard.press('Escape');
      expect(await page.evaluate(() => window.__twin.context.mode)).toBe('floor');
      expect(await page.evaluate(() => window.__twin.context.roomId)).toBe('');
      expect((await hidden()).every(Boolean)).toBe(true);
      await page.keyboard.press('Escape');
      expect(await page.evaluate(() => window.__twin.context.mode)).toBe('building');
    }
    else if (exit === 'campus') await page.evaluate(() => window.__twin.goCampus());
    else await page.evaluate(() => window.__twin.enterBuilding('B'));
    expect((await hidden()).every(Boolean)).toBe(true);
  });
}

test('家具阴影使用局部尺寸旋转，世界轴占地不被二次旋转', async ({ page }) => {
  await ready(page);
  const sizes = await page.evaluate(async () => {
    const THREE = await import('/node_modules/three/build/three.module.js');
    const { buildContactShadows } = await import('/src/world/interior-details.ts');
    return [0, Math.PI / 2, Math.PI / 4].map(rotY => {
      const localW = 1.55, localD = .55, c = Math.abs(Math.cos(rotY)), s = Math.abs(Math.sin(rotY));
      const w = localW * c + localD * s, d = localW * s + localD * c;
      const mesh = buildContactShadows([{ kind: 'bench', roomId: 'test', x: 0, z: 0, w, d, localW, localD, rotY }]);
      const matrix = new THREE.Matrix4(); mesh.getMatrixAt(0, matrix);
      const box = new THREE.Box3().setFromBufferAttribute(mesh.geometry.attributes.position as any).applyMatrix4(matrix);
      return { w: box.max.x - box.min.x, d: box.max.z - box.min.z, expectedW: w * 1.08, expectedD: d * 1.08 };
    });
  });
  for (const size of sizes) {
    expect(size.w).toBeCloseTo(size.expectedW, 5);
    expect(size.d).toBeCloseTo(size.expectedD, 5);
  }
  const placements = await page.evaluate(() => window.__twin.buildings.flatMap(b => b.floors.flatMap(f => f.group.userData.furniturePlacements)));
  expect(placements.length).toBeGreaterThan(100);
  for (const p of placements) {
    expect(p.localW, p.kind).toBeGreaterThan(0);
    expect(p.localD, p.kind).toBeGreaterThan(0);
    const c = Math.abs(Math.cos(p.rotY ?? 0)), s = Math.abs(Math.sin(p.rotY ?? 0));
    expect(p.w).toBeCloseTo(p.localW * c + p.localD * s, 5);
    expect(p.d).toBeCloseTo(p.localW * s + p.localD * c, 5);
  }
});

test('非交互顶面和饰面不进行三角形射线求交', async ({ page }) => {
  await ready(page);
  const result = await page.evaluate(async () => {
    // Use the same Vite dependency instance as the authored meshes, not a second Three copy.
    const THREE = await import('/node_modules/.vite/deps/three.js');
    const floor = window.__twin.buildings.find(b => b.cfg.id === 'D')!.floors[1];
    const services = floor.interior.getObjectByName('interior-architectural-details')!;
    services.updateWorldMatrix(true, true);
    const ray = new THREE.Raycaster();
    let triangles = 0, hits = 0;
    const intersect = THREE.Ray.prototype.intersectTriangle;
    THREE.Ray.prototype.intersectTriangle = function (...args: any[]) { triangles++; return intersect.apply(this, args as Parameters<typeof intersect>); };
    try {
      for (const room of floor.group.userData.interiorPlan.rooms) {
        ray.ray.origin.set((room.x0 + room.x1) / 2, 30, (room.z0 + room.z1) / 2).applyMatrix4(services.matrixWorld);
        ray.ray.direction.set(0, -1, 0);
        hits += ray.intersectObject(services, true).length;
      }
      return { triangles, hits };
    } finally { THREE.Ray.prototype.intersectTriangle = intersect; }
  });
  expect(result).toEqual({ triangles: 0, hits: 0 });
});

test('吊杆直接采用传入灯位，包括非规则位置和走廊灯', async ({ page }) => {
  await ready(page);
  const result = await page.evaluate(async () => {
    const { buildInteriorServices } = await import('/src/world/interior-details.ts');
    const b = window.__twin.buildings[0];
    const plan = b.floors[2].group.userData.interiorPlan;
    const room = plan.rooms[0];
    const fixtures = [
      { x: room.x0 + .917, z: room.z0 + 1.237, room },
      { x: 1.137, z: plan.spine + .213 }
    ];
    const group = buildInteriorServices(b.cfg, plan, fixtures);
    const mesh = group.getObjectByName('interior-ceiling-metal') as any;
    const positions = mesh.geometry.attributes.position;
    const targetY = b.cfg.floorH - .27;
    const distances = fixtures.map(fixture => {
      const targets = [-1, 1].map(side => ({ x: fixture.x + side * .22 + .0035, z: fixture.z + .0035 }));
      return targets.map(target => {
        let nearest = Infinity;
        for (let i = 0; i < positions.count; i++) {
          if (Math.abs(Math.abs(positions.getY(i) - targetY) - .095) > .0001) continue;
          nearest = Math.min(nearest, Math.hypot(positions.getX(i) - target.x, positions.getZ(i) - target.z));
        }
        return nearest;
      });
    });
    return distances.flat();
  });
  for (const distance of result) expect(distance).toBeLessThan(.0001);
});

test('展开视图不逐层启用点光源，单层补光与返回照明保持正确', async ({ page }) => {
  await ready(page);
  const lights = () => page.evaluate(() => {
    let count = 0;
    window.__twin.engine!.scene.traverseVisible((object: any) => { if (object.isPointLight && object.name === 'interior-light-pool') count++; });
    return count;
  });
  expect(await lights()).toBe(0);
  await page.evaluate(() => { window.__twin.enterBuilding('A'); window.__twin.enterFloor(2); });
  expect(await lights()).toBe(3);
  await page.keyboard.press('Escape');
  await page.keyboard.press('e');
  await expect.poll(() => page.evaluate(() => window.__twin.buildings[0].floors.filter(f => f.interior.visible && f.group.visible).length)).toBe(8);
  expect(await lights()).toBe(0);
  await page.evaluate(() => window.__twin.enterFloor(0));
  expect(await lights()).toBe(3);
  await page.evaluate(() => window.__twin.goCampus());
  expect(await lights()).toBe(0);
});

test('重复灯态和激活不重新扫描状态、不上传颜色或写补光强度', async ({ page }) => {
  await ready(page);
  const result = await page.evaluate(() => {
    const floor = window.__twin.buildings[0].floors[2];
    const lamps = floor.interior.getObjectByName('interior-light-panels') as any;
    const ids = floor.assets.filter(a => a.info.type === 'light').map(a => a.info.id);
    floor.setActive(true);
    for (const id of ids) floor.applyState(id, { status: 'online', on: false });
    const pools: any[] = [];
    floor.interior.traverse((o: any) => { if (o.isPointLight) pools.push(o); });
    let writes = 0, scans = 0;
    const originalFilter = Array.prototype.filter;
    Array.prototype.filter = function (...args: any[]) {
      if (this.length === ids.length && this.every(value => typeof value === 'boolean')) scans++;
      return originalFilter.apply(this, args as any);
    };
    for (const pool of pools) {
      let value = pool.intensity;
      Object.defineProperty(pool, 'intensity', { configurable: true, get: () => value, set(next) { writes++; value = next; } });
    }
    const before = lamps.instanceColor.version;
    try {
      for (let n = 0; n < 20; n++) {
        floor.applyState(ids[0], { status: 'online', on: false });
        floor.setActive(true);
      }
      return { versionDelta: lamps.instanceColor.version - before, writes, scans, brightness: pools.reduce((sum, light) => sum + light.intensity, 0) };
    } finally { Array.prototype.filter = originalFilter; }
  });
  expect(result).toEqual({ versionDelta: 0, writes: 0, scans: 0, brightness: 0 });
});

test('首次关闭初始化室内与补光，灯态在关闭期间改变后重进仍准确', async ({ page }) => {
  await ready(page);
  const result = await page.evaluate(async () => {
    const { buildFloor } = await import('/src/world/floor.ts');
    const floor = buildFloor(window.__twin.buildings[0].cfg, 2);
    const pools: any[] = [];
    floor.interior.traverse((o: any) => { if (o.isPointLight) pools.push(o); });
    const snapshot = () => ({ interior: floor.interior.visible, visible: pools.filter(p => p.visible).length, brightness: pools.reduce((sum, p) => sum + p.intensity, 0) });
    floor.setActive(false);
    const initial = snapshot();
    const ids = floor.assets.filter(a => a.info.type === 'light').map(a => a.info.id);
    for (const id of ids) floor.applyState(id, { status: 'online', on: false });
    floor.setActive(true);
    const off = snapshot();
    floor.applyState(ids[0], { status: 'online', on: true });
    const one = snapshot();
    floor.setActive(true, false);
    const expanded = snapshot();
    floor.setActive(false);
    floor.setActive(true);
    return { initial, off, one, expanded, restored: snapshot(), expected: 69 / ids.length };
  });
  expect(result.initial).toEqual({ interior: false, visible: 0, brightness: 0 });
  expect(result.off).toEqual({ interior: true, visible: 3, brightness: 0 });
  expect(result.one.brightness).toBeCloseTo(result.expected, 6);
  expect(result.expanded).toEqual({ interior: true, visible: 0, brightness: 0 });
  expect(result.restored).toEqual(result.one);
});

test('展开动画逐帧只更新位置，呈现模式越过阈值才应用激活状态', async ({ page }) => {
  await ready(page);
  const result = await page.evaluate(() => {
    const b = window.__twin.buildings[0];
    b.setMode('building');
    let activations = 0;
    const original = b.floors.map(f => f.setActive);
    b.floors.forEach((f, i) => { f.setActive = (...args) => { activations++; original[i](...args); }; });
    try {
      b.setExplodeTarget(1);
      for (let i = 0; i < 60; i++) b.update(1 / 60, 0, { alarm: false, night: 0 });
      return { activations, expected: b.floors.length, topY: b.floors[7].group.position.y, normalY: b.cfg.floorH * 7 };
    } finally { b.floors.forEach((f, i) => { f.setActive = original[i]; }); }
  });
  expect(result.activations).toBe(result.expected);
  expect(result.topY).toBeGreaterThan(result.normalY * 1.9);
});

test('展开视图隐藏房间标签仅保留楼层标签，收起并单层显示后恢复房间标签', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => window.__twin.enterBuilding('A'));
  await page.keyboard.press('e');
  await expect.poll(() => page.evaluate(() =>
    window.__twin.buildings[0].floors.filter(f => f.interior.visible && f.group.visible).length
  )).toBe(8);
  const roomLabelVisibility = () => page.evaluate(() => {
    const labels: boolean[] = [];
    for (const floor of window.__twin.buildings[0].floors) {
      floor.interior.traverse(object => { if (object.name.startsWith('room-label-')) labels.push(object.visible); });
    }
    return labels;
  });
  const floorLabelsVisibleCount = () => page.evaluate(() =>
    window.__twin.buildings[0].group.children.filter((c: any) => c.isSprite && c.visible).length
  );
  const expandedRoomLabels = await roomLabelVisibility();
  expect(expandedRoomLabels.length).toBeGreaterThan(0);
  expect(expandedRoomLabels.every(value => value === false)).toBe(true);
  expect(await floorLabelsVisibleCount()).toBe(8);

  await page.keyboard.press('e');
  await expect.poll(() => page.evaluate(() =>
    window.__twin.buildings[0].floors.filter(f => f.interior.visible && f.group.visible).length
  )).toBe(0);
  await page.evaluate(() => window.__twin.enterFloor(0));
  const singleFloorLabels = await page.evaluate(() => {
    const labels: boolean[] = [];
    window.__twin.buildings[0].floors[0].interior.traverse(object => { if (object.name.startsWith('room-label-')) labels.push(object.visible); });
    return labels;
  });
  expect(singleFloorLabels.length).toBeGreaterThan(0);
  expect(singleFloorLabels.every(Boolean)).toBe(true);
  expect(await floorLabelsVisibleCount()).toBe(0);
});

test('房间聚焦后退出恢复标签，再展开仍按展开规则隐藏房间标签', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => { window.__twin.enterBuilding('A'); window.__twin.enterFloor(1); });
  await page.locator('#room-select').selectOption('A-F2-R1');
  const roomLabelsFor = (floorIdx: number) => page.evaluate(idx => {
    const labels: boolean[] = [];
    window.__twin.buildings[0].floors[idx].interior.traverse(object => { if (object.name.startsWith('room-label-')) labels.push(object.visible); });
    return labels;
  }, floorIdx);
  const focused = await roomLabelsFor(1);
  expect(focused.length).toBeGreaterThan(0);
  expect(focused.every(value => value === false)).toBe(true);

  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => window.__twin.context.mode)).toBe('floor');
  expect(await page.evaluate(() => window.__twin.context.roomId)).toBe('');
  const afterLeave = await roomLabelsFor(1);
  expect(afterLeave.length).toBeGreaterThan(0);
  expect(afterLeave.every(Boolean)).toBe(true);

  await page.keyboard.press('Escape');
  expect(await page.evaluate(() => window.__twin.context.mode)).toBe('building');

  await page.keyboard.press('e');
  await expect.poll(() => page.evaluate(() =>
    window.__twin.buildings[0].floors.filter(f => f.interior.visible && f.group.visible).length
  )).toBe(8);
  const expanded = await roomLabelsFor(1);
  expect(expanded.length).toBeGreaterThan(0);
  expect(expanded.every(value => value === false)).toBe(true);
  expect(await page.evaluate(() =>
    window.__twin.buildings[0].group.children.filter((c: any) => c.isSprite && c.visible).length
  )).toBe(8);
  await page.evaluate(() => window.__twin.enterBuilding('B'));
  expect((await roomLabelsFor(1)).every(Boolean)).toBe(true);
  await page.evaluate(() => { window.__twin.enterBuilding('A'); window.__twin.enterFloor(1); });
  expect((await roomLabelsFor(1)).every(Boolean)).toBe(true);
});

test('楼层房间标签可见性方法缓存引用，重复调用不重新遍历场景树', async ({ page }) => {
  await ready(page);
  const result = await page.evaluate(() => {
    const floor = window.__twin.buildings[0].floors[0];
    let traverseCalls = 0;
    const originalTraverse = floor.interior.traverse.bind(floor.interior);
    (floor.interior as any).traverse = function (...args: any[]) { traverseCalls++; return (originalTraverse as any)(...args); };
    try {
      (floor as any).setRoomLabelsVisible(false);
      const afterFirst = traverseCalls;
      let hiddenCount = 0;
      originalTraverse((object: any) => { if (object.name.startsWith('room-label-') && object.visible === false) hiddenCount++; });
      (floor as any).setRoomLabelsVisible(true);
      (floor as any).setRoomLabelsVisible(false);
      (floor as any).setRoomLabelsVisible(true);
      const afterRepeat = traverseCalls;
      let visibleCount = 0;
      originalTraverse((object: any) => { if (object.name.startsWith('room-label-') && object.visible === true) visibleCount++; });
      return { afterFirst, afterRepeat, hiddenCount, visibleCount };
    } finally { (floor.interior as any).traverse = originalTraverse; }
  });
  expect(result.afterFirst).toBe(0);
  expect(result.afterRepeat).toBe(0);
  expect(result.hiddenCount).toBeGreaterThan(0);
  expect(result.visibleCount).toBe(result.hiddenCount);
});
