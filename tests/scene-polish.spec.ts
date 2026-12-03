import { test, expect } from '@playwright/test';
import type * as ThreeTypes from 'three';

test('水面收在实体池壁内，车道连通停车区且树冠避开车道', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__twin?.engine));
  const result = await page.evaluate(async () => {
    const moduleUrl = '/node_modules/three/build/three.module.js';
    const THREE = await import(moduleUrl);
    const campus = window.__twin.engine!.scene.getObjectByName('campus-landscape')!;
    const pond = campus.getObjectByName('landscape-water')!;
    const basin = campus.getObjectByName('landscape-water-basin');
    const driveway = campus.getObjectByName('landscape-parking-access');
    const parking = campus.getObjectByName('landscape-parking');
    const crowns = campus.getObjectByName('tree-crowns') as ThreeTypes.InstancedMesh;
    let intrusion = 0;
    const m = crowns.matrix.clone();
    const position = crowns.position.clone(), scale = crowns.scale.clone(), rotation = crowns.quaternion.clone();
    for (let i = 0; i < crowns.count; i++) {
      crowns.getMatrixAt(i, m); m.decompose(position, rotation, scale);
      if (Math.abs(position.x) + scale.x > 106 || Math.abs(position.z) + scale.z > 76) intrusion++;
    }
    campus.updateMatrixWorld(true);
    const waterBounds = new THREE.Box3().setFromObject(pond);
    const basinBounds = basin ? new THREE.Box3().setFromObject(basin) : null;
    const drivewayBounds = driveway ? new THREE.Box3().setFromObject(driveway) : null;
    const parkingBounds = parking ? new THREE.Box3().setFromObject(parking) : null;
    return {
      basinContainsWater: Boolean(basinBounds && basinBounds.min.x < waterBounds.min.x && basinBounds.max.x > waterBounds.max.x && basinBounds.min.z < waterBounds.min.z && basinBounds.max.z > waterBounds.max.z),
      waterBelowRim: Boolean(basinBounds && waterBounds.max.y < basinBounds.max.y),
      parkingAccess: Boolean(drivewayBounds && parkingBounds && drivewayBounds.intersectsBox(parkingBounds) && drivewayBounds.max.x >= 109),
      intrusion,
      registeredAssetsMatch: window.__twin.store.assets.size === window.__twin.buildings!.reduce((sum, b) => sum + b.elevatorIds.length + b.floors.reduce((n, f) => n + f.assets.length, 0), 0)
    };
  });
  expect(result).toEqual({ basinContainsWater: true, waterBelowRim: true, parkingAccess: true, intrusion: 0, registeredAssetsMatch: true });
});

test('地面细节批量绘制，楼层铺装和剖面收边可见且仍可拾取设备', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__twin?.engine));
  const result = await page.evaluate(() => {
    const t = window.__twin;
    const campus = t.engine!.scene.getObjectByName('campus-landscape')!;
    const shrubs = campus.getObjectByName('landscape-shrubs') as ThreeTypes.InstancedMesh | undefined;
    const curbs = campus.getObjectByName('landscape-road-curbs') as ThreeTypes.Mesh | undefined;
    t.enterBuilding('A'); t.enterFloor(2);
    const floor = t.buildings!.find(b => b.cfg.id === 'A')!.floors[2];
    const finish = floor.interior.getObjectByName('floor-finish') as ThreeTypes.Mesh | undefined;
    const material = finish?.material as ThreeTypes.MeshStandardMaterial | undefined;
    return {
      shrubs: Boolean(shrubs?.isInstancedMesh && shrubs.count >= 40),
      continuousCurbs: Boolean(curbs?.isMesh),
      texturedFloor: Boolean(material?.map && material.bumpMap),
      edgeTrim: Boolean(floor.interior.getObjectByName('floor-edge-trim')),
      pickableLights: floor.instPicks.some(p => p.resolve(0) === 'A-F3-L1'),
      active: floor.interior.visible
    };
  });
  expect(result).toEqual({ shrubs: true, continuousCurbs: true, texturedFloor: true, edgeTrim: true, pickableLights: true, active: true });
});

test('远景保留厘米级表面深度，避免道路和窗框出现三角闪斑', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__twin?.engine));
  const depth = await page.evaluate(async () => {
    await new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    const { camera, controls } = window.__twin.engine!;
    const distance = camera.position.distanceTo(controls.target);
    // 24位深度缓冲下，园区远端相隔2厘米的表面仍须有不同深度值。
    const quantize = (z: number) => Math.round((camera.far / (camera.far - camera.near) - camera.far * camera.near / ((camera.far - camera.near) * z)) * (2 ** 24 - 1));
    return { difference: Math.abs(quantize(distance + 150) - quantize(distance + 150 - 0.02)), near: camera.near, distance };
  });
  expect(depth.difference).toBeGreaterThanOrEqual(2);
  expect(depth.near).toBeLessThan(depth.distance * 0.1);
});
