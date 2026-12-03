import { test, expect, type Page } from '@playwright/test';
import type { ElevatorTelemetry } from '../src/data/types';

async function ready(page: Page) {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__twin?.buildings));
}

for (const [buildingId, count] of [['A', 8], ['B', 4], ['C', 6], ['D', 2]] as const) {
  test(`${buildingId}座全部${count}层可实际拾取灯具、开关照明和房门`, async ({ page }) => {
    await ready(page);
    await page.evaluate(id => window.__twin.enterBuilding(id), buildingId);
    for (let f = 0; f < count; f++) {
      const sample = await page.evaluate(({ buildingId, f }) => {
        const t = window.__twin;
        t.enterFloor(f);
        const b = t.buildings!.find(b => b.cfg.id === buildingId)!;
        const floor = b.floors[f], engine = t.engine!;
        engine.scene.updateMatrixWorld(true);
        engine.camera.updateMatrixWorld(true);
        const id = `${buildingId}-F${f + 1}-L1`;
        const pick = floor.instPicks.find(p => p.resolve(0) === id)!;
        const mesh = pick.mesh as import('three').InstancedMesh;
        const matrix = mesh.matrix.clone(); mesh.getMatrixAt(0, matrix);
        const center = mesh.position.clone().setFromMatrixPosition(matrix).applyMatrix4(mesh.matrixWorld).project(engine.camera);
        const rect = engine.renderer.domElement.getBoundingClientRect();
        const door = floor.assets.find(a => a.info.type === 'door' && a.info.roomId)!;
        const finish = floor.group.getObjectByName('floor-finish')!;
        return {
          id, doorId: door.info.id, on: t.store.getState(id)?.on,
          color: Array.from(mesh.instanceColor!.array).slice(0, 3),
          x: rect.left + (center.x + 1) * rect.width / 2,
          y: rect.top + (1 - center.y) * rect.height / 2,
          visibleFloors: b.floors.filter(floor => floor.group.visible).length,
          visible: floor.interior.visible && finish.visible,
          title: floor.group.userData.program
        };
      }, { buildingId, f });
      expect(sample.visibleFloors).toBe(1);
      expect(sample.visible).toBe(true);
      await expect(page.locator('#scene-title')).toContainText(sample.title);
      await page.mouse.click(sample.x, sample.y);
      await expect(page.locator('#detail')).toContainText(sample.id);
      await page.locator('#detail .d-actions .btn').first().click();
      const after = await page.evaluate(({ buildingId, f, id }) => {
        const t = window.__twin;
        const floor = t.buildings!.find(b => b.cfg.id === buildingId)!.floors[f];
        const mesh = floor.instPicks.find(p => p.resolve(0) === id)!.mesh as import('three').InstancedMesh;
        return { on: t.store.getState(id)?.on, color: Array.from(mesh.instanceColor!.array).slice(0, 3) };
      }, { buildingId, f, id: sample.id });
      expect(after.on, sample.id).toBe(!sample.on);
      expect(after.color, sample.id).not.toEqual(sample.color);
      await page.evaluate(id => window.__twin.showAssetDetail(id), sample.doorId);
      const open = await page.evaluate(id => Boolean(window.__twin.store.getState(id)?.open), sample.doorId);
      await page.locator('#detail .d-actions .btn').first().click();
      await expect.poll(() => page.evaluate(({ buildingId, f, doorId, open }) => {
        const t = window.__twin;
        const door = t.buildings!.find(b => b.cfg.id === buildingId)!.floors[f].assets.find(a => a.info.id === doorId)!;
        const angle = door.handle!.object.children.find(c => c.type === 'Group')!.rotation.y;
        return t.store.getState(doorId)?.open === !open && (open ? angle < .25 : angle > 1.3);
      }, { buildingId, f, doorId: sample.doorId, open }), { timeout: 5000, message: sample.doorId }).toBe(true);
    }
  });
}

test('所有已注册设备都有实体或实例，且全园区ID不重复', async ({ page }) => {
  await ready(page);
  const result = await page.evaluate(() => {
    const t = window.__twin, ids: string[] = [], missing: string[] = [];
    for (const b of t.buildings!) {
      ids.push(...b.elevatorIds);
      for (const floor of b.floors) {
        const instances = new Set<string>();
        for (const pick of floor.instPicks) {
          for (let i = 0; i < (pick.mesh as import('three').InstancedMesh).count; i++) instances.add(pick.resolve(i));
        }
        for (const asset of floor.assets) {
          ids.push(asset.info.id);
          if (!asset.handle && !instances.has(asset.info.id)) missing.push(asset.info.id);
        }
      }
    }
    return { registered: t.store.assets.size, modeled: ids.length, unique: new Set(ids).size, missing };
  });
  expect(result.unique).toBe(result.modeled);
  expect(result.registered).toBe(result.modeled);
  expect(result.missing).toEqual([]);
});

test('四栋楼展开后每层保留实际楼板、内装与独立层高', async ({ page }) => {
  await ready(page);
  for (const id of ['A', 'B', 'C', 'D']) {
    await page.evaluate(id => window.__twin.enterBuilding(id), id);
    await page.locator('#btn-explode').click();
    await expect.poll(() => page.evaluate(id => {
      const b = window.__twin.buildings!.find(b => b.cfg.id === id)!;
      return b.floors.every((floor, i) => floor.group.visible && floor.interior.visible &&
        Boolean(floor.group.getObjectByName('floor-finish')?.visible) &&
        (i === 0 || floor.group.position.y > i * b.cfg.floorH * 1.95));
    }, id), { timeout: 5000 }).toBe(true);
    await page.evaluate(() => window.__twin.goCampus());
  }
});

test('四栋楼电梯召唤会移动轿厢并打开对应层厅门', async ({ page }) => {
  test.setTimeout(90000);
  await ready(page);
  for (const buildingId of ['A', 'B', 'C', 'D']) {
    const id = `${buildingId}-EL1`;
    await page.evaluate(({ buildingId, id }) => {
      window.__twin.enterBuilding(buildingId);
      window.__twin.showAssetDetail(id);
    }, { buildingId, id });
    await expect.poll(() => page.evaluate(id => {
      const store = window.__twin.store as typeof window.__twin.store & { elevatorTel: Map<string, ElevatorTelemetry> };
      return store.elevatorTel.get(id)?.status;
    }, id), { timeout: 15000 }).toBe('idle');
    const target = await page.evaluate(id => {
      const store = window.__twin.store as typeof window.__twin.store & { elevatorTel: Map<string, ElevatorTelemetry> };
      return store.elevatorTel.get(id)?.floor === 1 ? 2 : 1;
    }, id);
    await page.locator('#detail').getByRole('button', { name: `${target}F`, exact: true }).click();
    await expect.poll(() => page.evaluate(({ buildingId, id, target }) => {
      const t = window.__twin;
      const store = t.store as typeof t.store & { elevatorTel: Map<string, ElevatorTelemetry> };
      const tel = store.elevatorTel.get(id);
      const b = t.buildings!.find(b => b.cfg.id === buildingId)!;
      const cab = b.group.getObjectByName(`elevator-cab-${id}`)!;
      let open = false;
      b.floors[target - 1].group.traverse(o => {
        if (o.userData.pick?.id === id && o.children.length === 3) open = o.children[1].position.x < -.48;
      });
      return tel?.floor === target && tel.door > .85 && Math.abs(cab.position.y - (.3 + (target - 1) * b.cfg.floorH)) < .18 && open;
    }, { buildingId, id, target }), { timeout: 15000 }).toBe(true);
  }
});

test('窄屏下20层均完整入镜且楼层导航不横向溢出', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page);
  const issues = await page.evaluate(() => {
    const t = window.__twin as typeof window.__twin & { resetView(duration: number): void };
    const issues: string[] = [];
    for (const b of t.buildings!) {
      t.enterBuilding(b.cfg.id);
      for (let f = 0; f < b.floors.length; f++) {
        t.enterFloor(f); t.resetView(0);
        const engine = t.engine!;
        engine.camera.updateMatrixWorld(true);
        for (const x of [-b.cfg.w / 2, b.cfg.w / 2]) for (const z of [-b.cfg.d / 2, b.cfg.d / 2]) for (const dy of [0, b.cfg.floorH]) {
          const p = engine.controls.target.clone().set(b.cfg.x + x, f * b.cfg.floorH + dy, b.cfg.z + z).project(engine.camera);
          if (Math.abs(p.x) > 1 || Math.abs(p.y) > 1) issues.push(`${b.cfg.id}${f + 1}:画面裁切`);
        }
        if (document.documentElement.scrollWidth > innerWidth) issues.push(`${b.cfg.id}${f + 1}:界面溢出`);
      }
    }
    return issues;
  });
  expect(issues).toEqual([]);
});
