import { test, expect, type Page } from '@playwright/test';
import { createHash } from 'node:crypto';
import type * as ThreeTypes from 'three';

type GroundBounds = { x0: number; x1: number; z0: number; z1: number; y0: number; y1: number };
const epsilon = 0.00001;
const covers = (b: GroundBounds, x: number, z: number) => x >= b.x0 - epsilon && x <= b.x1 + epsilon && z >= b.z0 - epsilon && z <= b.z1 + epsilon;
const overlap = (a: GroundBounds, b: GroundBounds) => ({
  x: Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0),
  z: Math.min(a.z1, b.z1) - Math.max(a.z0, b.z0)
});
const joins = (a: GroundBounds, b: GroundBounds) => {
  const span = overlap(a, b);
  return span.x >= -epsilon && span.z >= -epsilon && Math.max(span.x, span.z) >= 4 - epsilon;
};

const blocksCorridor = (corridor: GroundBounds, obstacle: GroundBounds) => {
  const span = overlap(corridor, obstacle);
  // 允许前场顶面0.10m的浅踏步搭接，不省略短颈起始端的净空检查。
  return obstacle.y1 > 0.1 + epsilon && obstacle.y0 < 2.1 && span.x > epsilon && span.z > epsilon;
};

async function outdoorGeometry(page: Page, clearance = false) {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__twin?.engine));
  return page.evaluate(async clearance => {
    const moduleUrl = '/node_modules/three/build/three.module.js';
    const THREE = await import(moduleUrl) as typeof ThreeTypes;
    const t = window.__twin, campus = t.engine!.scene.getObjectByName('campus-landscape')!;
    t.engine!.scene.updateMatrixWorld(true);
    const serialize = (box: ThreeTypes.Box3): GroundBounds => ({ x0: box.min.x, x1: box.max.x, z0: box.min.z, z1: box.max.z, y0: box.min.y, y1: box.max.y });
    const bounds = (object: ThreeTypes.Object3D) => serialize(new THREE.Box3().setFromObject(object));
    const surfaces = campus.children.filter((o): o is ThreeTypes.Mesh<ThreeTypes.BoxGeometry, ThreeTypes.MeshStandardMaterial> =>
      (o as ThreeTypes.Mesh).isMesh && (o as ThreeTypes.Mesh).geometry.type === 'BoxGeometry' && Math.abs(((o as ThreeTypes.Mesh).geometry as ThreeTypes.BoxGeometry).parameters.height - 0.06) < 0.00001
    ).map(mesh => ({ ...bounds(mesh), name: mesh.name, paving: mesh.material.name === 'surface-paving',
      plazaStone: mesh.material === (campus.getObjectByName('landscape-plaza') as ThreeTypes.Mesh).material }));
    // GeoMerger's box batches contain 36 non-indexed vertices per solid; never use the whole batch AABB as an obstacle.
    const parts = (name: string) => {
      const mesh = campus.getObjectByName(name) as ThreeTypes.Mesh;
      const positions = mesh.geometry.getAttribute('position');
      if (positions.count % 36) throw new Error(`${name}: expected a box-only merged batch`);
      const boxes: GroundBounds[] = [], point = new THREE.Vector3();
      for (let start = 0; start < positions.count; start += 36) {
        const box = new THREE.Box3();
        for (let i = start; i < start + 36; i++) box.expandByPoint(point.fromBufferAttribute(positions, i).applyMatrix4(mesh.matrixWorld));
        boxes.push(serialize(box));
      }
      return boxes;
    };
    const instances = (mesh: ThreeTypes.InstancedMesh) => {
      mesh.geometry.computeBoundingBox();
      return Array.from({ length: mesh.count }, (_, i) => {
        const matrix = new THREE.Matrix4();
        mesh.getMatrixAt(i, matrix);
        return serialize(mesh.geometry.boundingBox!.clone().applyMatrix4(matrix.premultiply(mesh.matrixWorld)));
      });
    };
    const stops = parts('landscape-curb');
    const obstacles = clearance ? ['landscape-moss', 'landscape-graphite', 'landscape-ivory', 'landscape-timber', 'landscape-road-curbs']
      .flatMap(name => parts(name).map(box => ({ ...box, name }))) : [];
    if (clearance) {
      obstacles.push(...stops.map(box => ({ ...box, name: 'landscape-curb' })));
      for (const name of ['tree-trunks', 'landscape-shrubs']) {
        obstacles.push(...instances(campus.getObjectByName(name) as ThreeTypes.InstancedMesh).map(box => ({ ...box, name })));
      }
      for (const b of t.buildings!) b.group.getObjectByName(`facade-${b.cfg.id}`)!.traverse(o => {
        const mesh = o as ThreeTypes.InstancedMesh;
        if (mesh.isInstancedMesh && mesh.name.startsWith('facade-structure-')) obstacles.push(...instances(mesh).map(box => ({ ...box, name: mesh.name })));
      });
    }
    const parking = bounds(campus.getObjectByName('landscape-parking')!);
    const parkingMarkings = parts('landscape-marking').filter(b => b.x0 >= parking.x0 - 0.01 && b.x1 <= parking.x1 + 0.01 && b.z0 >= parking.z0 && b.z1 <= parking.z1 && b.x1 - b.x0 > 4);
    const road = campus.getObjectByName('landscape-roads')!;
    const crossing = [76.2, 79, 81.8].every(z => {
      const ray = new THREE.Raycaster(new THREE.Vector3(-7, 2, z), new THREE.Vector3(0, -1, 0));
      return ray.intersectObject(campus, true)[0]?.object === road;
    });
    return { surfaces, walks: surfaces.filter(b => b.paving && Math.abs(b.y1 - 0.075) < 0.00001),
      obstacles, parking, stops, parkingMarkings: parkingMarkings.length, crossing,
      access: (campus.getObjectByName('landscape-parking-access')!.children).map(bounds),
      buildings: t.buildings!.map(b => b.cfg) };
  }, clearance);
}

test('新增铺装只避让受影响树木，不重采样其余树冠和灌木', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__twin?.engine));
  const planting = await page.evaluate(async () => {
    const moduleUrl = '/node_modules/three/build/three.module.js';
    const THREE = await import(moduleUrl) as typeof ThreeTypes;
    const campus = window.__twin.engine!.scene.getObjectByName('campus-landscape')!;
    campus.updateMatrixWorld(true);
    return Object.fromEntries(['tree-trunks', 'tree-crowns', 'landscape-shrubs'].map(name => {
      const mesh = campus.getObjectByName(name) as ThreeTypes.InstancedMesh;
      const matrix = new THREE.Matrix4();
      const matrices = Array.from({ length: mesh.count }, (_, i) => {
        mesh.getMatrixAt(i, matrix);
        return matrix.premultiply(mesh.matrixWorld).toArray();
      });
      return [name, matrices];
    }));
  });
  const signatures = Object.fromEntries(Object.entries(planting).map(([name, matrices]) => {
    const normalized = matrices.map(m => m.map(v => Number(v.toFixed(6))))
      .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b), 'en'));
    return [name, { count: matrices.length, hash: createHash('sha256').update(JSON.stringify(normalized)).digest('hex') }];
  }));
  // 来自7f37c06实测世界矩阵，仅扣除新铺装2m避让范围内的5棵树；不是用当前生成器自证。
  expect(signatures).toEqual({
    'tree-trunks': { count: 117, hash: 'a5af45cf1d27882da290d5b391da33f3d79cad68a05ff9bf52ff94bac37dff08' },
    'tree-crowns': { count: 468, hash: '82d659c8cfd23d37bb99e7bcf1213d4016ce5b17f48f024817a48769397a80ad' },
    'landscape-shrubs': { count: 128, hash: '25def65b9e47b1521eccdd83ba69fcb2dea56c37673816490cdf9dd586396006' }
  });
});

for (const id of ['C', 'D']) {
  test(`${id}楼前场通过无共面重叠的L形铺装接入中央步道`, async ({ page }) => {
    const scene = await outdoorGeometry(page, true);
    const b = scene.buildings.find(b => b.id === id)!;
    const front = b.z + b.d / 2 + 4;
    const axis = scene.walks.find(p => covers(p, -7, -65))!;
    const reached = new Set([axis]), queue = [axis];
    for (let i = 0; i < queue.length; i++) for (const path of scene.walks) {
      if (!reached.has(path) && joins(queue[i], path)) { reached.add(path); queue.push(path); }
    }
    expect(scene.walks.some(p => covers(p, b.x, front + 0.1) && reached.has(p)), `${id}前场实际铺装须接入中央人行网`).toBe(true);
    const neck = scene.walks.find(p => covers(p, b.x, front - 0.7))!;
    const crossbar = scene.walks.find(p => covers(p, (b.x - 7) / 2, front + 3.1))!;
    expect(neck, '入口短颈').toBeDefined();
    expect(crossbar, '绿篱外侧横接').toBeDefined();
    expect(neck.x1 - neck.x0).toBeCloseTo(5.2, 5);
    expect(neck.z0).toBeCloseTo(front - 2.2, 5);
    expect(neck.z1).toBeCloseTo(front + 0.5, 5);
    expect(crossbar.z0).toBeCloseTo(neck.z1, 5);
    expect(crossbar.z1).toBeCloseTo(front + 5.7, 5);
    expect(joins(neck, crossbar)).toBe(true);
    expect(joins(crossbar, axis)).toBe(true);
    expect(Math.min(overlap(neck, crossbar).x, overlap(neck, crossbar).z)).toBeCloseTo(0, 5);
    expect(Math.min(overlap(crossbar, axis).x, overlap(crossbar, axis).z)).toBeCloseTo(0, 5);
    expect(scene.walks.some(p => covers(p, b.x, front + 10)), '旧南向长支路应已替换').toBe(false);
    const corridors = [crossbar, { ...neck, x0: b.x - 2, x1: b.x + 2 }];
    const blocked = corridors.flatMap(p => scene.obstacles.filter(o => blocksCorridor(p, o)));
    expect(blocked, '实际树干、灌木、绿篱和低矮实体不得侵入通行带').toEqual([]);
    for (const p of [neck, crossbar]) {
      expect(p.x0).toBeGreaterThanOrEqual(-120); expect(p.x1).toBeLessThanOrEqual(120);
      expect(p.z0).toBeGreaterThanOrEqual(-90); expect(p.z1).toBeLessThanOrEqual(90);
      for (const other of scene.walks.filter(o => o !== p)) {
        const span = overlap(p, other);
        expect(span.x > epsilon && span.z > epsilon, '新增同标高铺装不得正面积相压').toBe(false);
      }
    }
  });
}

test('停车南端有完整共边的人行短接，不占用原车行支路', async ({ page }) => {
  const scene = await outdoorGeometry(page, true);
  const axis = scene.walks.find(p => covers(p, 90, 3.5))!;
  const centerX = (scene.parking.x0 + scene.parking.x1) / 2;
  const connector = scene.walks.find(p => covers(p, centerX, (scene.parking.z1 + axis.z0) / 2));
  expect(Boolean(connector), '停车与横轴之间的草地缺口须有实际铺装覆盖').toBe(true);
  expect(connector!.x1 - connector!.x0).toBeCloseTo(4.2, 5);
  expect((connector!.x1 + connector!.x0) / 2).toBeCloseTo(centerX, 5);
  expect(connector!.z0).toBeCloseTo(scene.parking.z1, 5);
  expect(connector!.z1).toBeCloseTo(axis.z0, 5);
  expect(joins(connector!, axis)).toBe(true);
  expect(joins(connector!, scene.parking)).toBe(true);
  expect(scene.parking.y1).toBeCloseTo(0.055, 5);
  expect(connector!.y1).toBeCloseTo(axis.y1, 5);
  expect(connector!.y1 - scene.parking.y1).toBeCloseTo(0.02, 5);
  const blocked = scene.obstacles.filter(o => blocksCorridor(connector!, o));
  expect(blocked).toEqual([]);
  expect(scene.access.some(p => joins(p, scene.parking))).toBe(true);
  expect(scene.access.some(p => p.x1 >= 109)).toBe(true);
});

test('停车挡块全部收于停车面，14条分隔线只对应13排挡块', async ({ page }) => {
  const scene = await outdoorGeometry(page);
  const outside = scene.stops.filter(b => b.x0 < scene.parking.x0 - epsilon || b.x1 > scene.parking.x1 + epsilon || b.z0 < scene.parking.z0 - epsilon || b.z1 > scene.parking.z1 + epsilon);
  expect(outside, '实际合批顶点的挡块不得伸出停车面').toEqual([]);
  expect(scene.stops).toHaveLength(26);
  expect(scene.parkingMarkings).toBe(28);
});

test('主入口两侧有边界内浅石到达面，中央铺装与过街保持分层', async ({ page }) => {
  const scene = await outdoorGeometry(page);
  const samples = [-13.1, -0.9].flatMap(x => [82.1, 86, 89.9].map(z => ({ x, z })));
  const arrival = scene.surfaces.find(p => samples.every(s => covers(p, s.x, s.z)) && p.plazaStone);
  expect(Boolean(arrival), '门架两侧须有真实浅石到达面，不能仍是草坪').toBe(true);
  expect(arrival!.x0).toBeCloseTo(-13.2, 5); expect(arrival!.x1).toBeCloseTo(-0.8, 5);
  expect(arrival!.z0).toBeCloseTo(82, 5); expect(arrival!.z1).toBeCloseTo(90, 5);
  expect(arrival!.y1).toBeCloseTo(0.03, 5);
  const center = scene.walks.find(p => covers(p, -7, 86))!;
  expect(center.x1 - center.x0).toBeCloseTo(4.8, 5);
  expect(center.z0).toBeCloseTo(82, 5); expect(center.z1).toBeCloseTo(90, 5);
  expect(center.y1 - arrival!.y1).toBeCloseTo(0.045, 5);
  expect(scene.crossing, '入口过街沥青须在最上层，不能被铺装盖住').toBe(true);
  expect(scene.walks.some(p => covers(p, -7, 75))).toBe(true);
});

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
