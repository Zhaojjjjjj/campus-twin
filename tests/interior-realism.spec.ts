import { test, expect, type Page } from '@playwright/test';

async function ready(page: Page) {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__twin?.buildings));
}

test('20层按房间用途区分地毯橡木环氧和防静电地板，并保留独立PBR贴图', async ({ page }) => {
  await ready(page);
  const floors = await page.evaluate(() => window.__twin.buildings.flatMap(b => b.floors.map(f => {
    const plan = f.group.userData.interiorPlan;
    return plan.rooms.map((room: { id: string; kind: string }) => {
      const mesh = f.group.getObjectByName(`room-floor-${room.id}`) as any;
      const material = mesh.material;
      return { id: room.id, kind: room.kind, material: material.name, colorMap: Boolean(material.map), bump: Boolean(material.bumpMap), roughness: Boolean(material.roughnessMap), colorSpace: material.map?.colorSpace, bumpSpace: material.bumpMap?.colorSpace };
    });
  })).flat());
  expect(floors).toHaveLength(98);
  for (const room of floors) {
    const expected = room.kind === 'rack' ? 'raised' : ['lab', 'workshop', 'utility'].includes(room.kind) ? 'epoxy' : ['work', 'meeting', 'seminar', 'executive', 'library', 'noc', 'training', 'auditorium'].includes(room.kind) ? 'carpet' : 'oak';
    expect(room.material, room.id).toBe(`interior-finish-${expected}`);
    expect(room.colorMap && room.bump && room.roughness, room.id).toBe(true);
    expect(room.colorSpace).toBe('srgb');
    expect(room.bumpSpace).toBe('');
  }
});

test('办公桌和软包有真实纹理，显示器具备屏幕内容而非纯色面', async ({ page }) => {
  await ready(page);
  const result = await page.evaluate(() => {
    const floor = window.__twin.buildings[0].floors[2];
    const material = (name: string) => (floor.group.getObjectByName(name) as any)?.material;
    const wood = material('interior-workstations'), fabric = material('interior-task-chair-upholstery'), screen = material('interior-workstation-screens');
    return { wood: Boolean(wood?.map && wood?.bumpMap), fabric: Boolean(fabric?.map && fabric?.bumpMap), screen: Boolean(screen?.map), woodRoughness: wood?.roughness, fabricRoughness: fabric?.roughness };
  });
  expect(result.wood && result.fabric && result.screen).toBe(true);
  expect(result.woodRoughness).toBeLessThan(0.75);
  expect(result.fabricRoughness).toBeGreaterThan(0.85);
});

test('剖切保留后侧完整墙高，窗框与墙体不再通过整体纵向缩放压扁', async ({ page }) => {
  await ready(page);
  const result = await page.evaluate(async () => {
    const THREE = await import('/node_modules/three/build/three.module.js');
    const b = window.__twin.buildings[0];
    window.__twin.enterBuilding('A'); window.__twin.enterFloor(2);
    window.__twin.engine!.scene.updateMatrixWorld(true);
    const floor = b.floors[2], walls: any[] = [];
    floor.interior.traverse((object: any) => { if (object.isMesh && object.visible && object.name.startsWith('interior-wall-')) walls.push(object); });
    const origin = floor.group.getWorldPosition(new THREE.Vector3()).y;
    return { walls: walls.length, highest: Math.max(...walls.map(w => new THREE.Box3().setFromObject(w).max.y - origin)), distorted: walls.filter(w => Math.abs(w.scale.y - 1) > 0.0001).length, floorH: b.cfg.floorH };
  });
  expect(result.walls).toBeGreaterThan(0);
  expect(result.highest).toBeGreaterThan(result.floorH - 0.7);
  expect(result.distorted).toBe(0);
});

test('各层家具接触阴影合批绘制且不遮挡设备拾取', async ({ page }) => {
  await ready(page);
  const result = await page.evaluate(async () => {
    const THREE = await import('/node_modules/three/build/three.module.js');
    return window.__twin.buildings.flatMap(b => b.floors.map(f => {
      const shadows = f.interior.getObjectByName('interior-contact-shadows') as any;
      if (!shadows) return { present: false, count: 0, hits: -1, source: '' };
      f.group.updateMatrixWorld(true);
      const ray = new THREE.Raycaster(new THREE.Vector3(b.cfg.x, f.group.position.y + 20, b.cfg.z), new THREE.Vector3(0, -1, 0));
      return { present: true, count: shadows.count, hits: ray.intersectObject(shadows).length, source: shadows.material.map.source.uuid };
    }));
  });
  expect(result).toHaveLength(20);
  for (const floor of result) { expect(floor.present).toBe(true); expect(floor.count).toBeGreaterThan(0); expect(floor.hits).toBe(0); }
  expect(new Set(result.map(f => f.source)).size).toBe(1);
});

test('房间近景使用实际房间坐标，缩短观察距离并可回到同一楼层总览', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => { window.__twin.enterBuilding('A'); window.__twin.enterFloor(2); window.__twin.resetView(0); });
  const room = await page.evaluate(() => window.__twin.buildings[0].floors[2].group.userData.interiorPlan.rooms.find((r: {kind: string}) => r.kind === 'work'));
  const overview = await page.evaluate(() => window.__twin.engine!.camera.position.distanceTo(window.__twin.engine!.controls.target));
  await expect(page.locator('#room-select')).toBeVisible();
  await page.locator('#room-select').selectOption(room.id);
  const result = await page.evaluate(room => {
    const t = window.__twin, e = t.engine!, b = t.buildings[0].cfg;
    return { distance: e.camera.position.distanceTo(e.controls.target), targetX: e.controls.target.x, targetZ: e.controls.target.z, expectedX: b.x + (room.x0 + room.x1) / 2, expectedZ: b.z + (room.z0 + room.z1) / 2, mode: t.context.mode };
  }, room);
  expect(result.mode).toBe('floor');
  expect(result.distance).toBeLessThan(overview * 0.75);
  expect(result.targetX).toBeCloseTo(result.expectedX, 3); expect(result.targetZ).toBeCloseTo(result.expectedZ, 3);
  await page.locator('#btn-view-reset').click();
  await expect(page.locator('#room-select')).toHaveValue('');
  expect(await page.evaluate(() => window.__twin.context.floorIdx)).toBe(2);
});

test('实际顶面设施有出风口灯槽和吊杆，并为灯具和门洞保留空间', async ({ page }) => {
  await ready(page);
  const result = await page.evaluate(() => window.__twin.buildings.flatMap(b => b.floors.map(f => {
    const services = f.interior.getObjectByName('interior-ceiling-services');
    return { present: Boolean(services), kinds: services?.userData.detailKinds ?? [], rooms: f.group.userData.interiorPlan.rooms.length };
  })));
  for (const floor of result) {
    expect(floor.present).toBe(true);
    expect(floor.kinds).toEqual(expect.arrayContaining(['linear-diffuser', 'ceiling-cove', 'suspension-rods']));
  }
});

test('室内补光随真实灯具状态变化，返回园区恢复原环境亮度', async ({ page }) => {
  await ready(page);
  const result = await page.evaluate(() => {
    const t = window.__twin, scene = t.engine!.scene;
    const baseline = scene.environmentIntensity;
    t.enterBuilding('A'); t.enterFloor(2);
    const floor = t.buildings[0].floors[2];
    const pools: any[] = [];
    floor.interior.traverse((o: any) => { if (o.isPointLight && o.name === 'interior-light-pool') pools.push(o); });
    const brightness = () => pools.reduce((sum, light) => sum + light.intensity, 0);
    const initial = brightness();
    const ids = floor.assets.filter(a => a.info.type === 'light').map(a => a.info.id);
    for (const id of ids) (t.store as any).setState(id, { on: false });
    const off = brightness();
    (t.store as any).setState(ids[0], { on: true });
    const one = brightness();
    t.goCampus();
    return { count: pools.length, initial, off, one, restored: scene.environmentIntensity, baseline };
  });
  expect(result.count).toBe(3);
  expect(result.initial).toBeGreaterThan(10);
  expect(result.off).toBe(0);
  expect(result.one).toBeGreaterThan(0);
  expect(result.one).toBeLessThan(result.initial);
  expect(result.restored).toBeCloseTo(result.baseline, 6);
});

test.describe('极短手机屏幕', () => {
  test.use({ viewport: { width: 390, height: 400 }, hasTouch: true, isMobile: true });
  test('房间近景的重置工具不被楼层栏遮挡且可实际触摸', async ({ page }) => {
    await ready(page);
    await page.evaluate(() => { window.__twin.enterBuilding('A'); window.__twin.enterFloor(2); });
    await page.locator('#room-select').selectOption('A-F3-R1');
    const reset = page.locator('#btn-view-reset');
    await expect.poll(() => reset.evaluate(element => {
      const box = element.getBoundingClientRect();
      return document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2)?.closest('#btn-view-reset') === element;
    })).toBe(true);
    await reset.tap();
    await expect(page.locator('#room-select')).toHaveValue('');
    expect(await page.evaluate(() => window.__twin.context.floorIdx)).toBe(2);
  });
});
