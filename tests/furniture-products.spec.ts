import { test, expect } from '@playwright/test';
import * as THREE from 'three';
import { curvedBackGeometry } from '../src/world/furniture-geometry';
import { GeoMerger, MAT, makeHydrant } from '../src/world/props';

test('弧形椅背是闭合实体，两面可拾取且能进入共享材质批次', () => {
  const g = curvedBackGeometry();
  expect(g.boundingBox!.getSize(new THREE.Vector3()).x).toBeCloseTo(.48, 5);
  const mesh = new THREE.Mesh(g, MAT.fabric);
  mesh.updateMatrixWorld(true);
  for (const x of [-.19, 0, .19]) {
    const front = new THREE.Raycaster(new THREE.Vector3(x, .17, -.3), new THREE.Vector3(0, 0, 1)).intersectObject(mesh);
    const rear = new THREE.Raycaster(new THREE.Vector3(x, .17, .3), new THREE.Vector3(0, 0, -1)).intersectObject(mesh);
    expect(front.length).toBeGreaterThan(0);
    expect(rear.length).toBeGreaterThan(0);
    expect(rear[0].point.z - front[0].point.z).toBeCloseTo(.035, 5);
    if (x) expect(front[0].point.z).toBeLessThan(-.04);
  }
  const bottom = new THREE.Raycaster(new THREE.Vector3(0, -.1, 0), new THREE.Vector3(0, 1, 0)).intersectObject(mesh);
  const top = new THREE.Raycaster(new THREE.Vector3(0, .5, 0), new THREE.Vector3(0, -1, 0)).intersectObject(mesh);
  expect(bottom.length).toBeGreaterThan(0);
  expect(top.length).toBeGreaterThan(0);
  const merger = new GeoMerger();
  merger.add(new THREE.BoxGeometry(.1,.1,.1), new THREE.Matrix4(), 'fabric');
  merger.add(g, new THREE.Matrix4(), 'fabric');
  const batches = merger.build(() => MAT.fabric);
  expect(batches).toHaveLength(1);
  expect(batches[0].geometry.getAttribute('position').count).toBe(g.getAttribute('position').count + 36);
  expect(batches[0].geometry.getAttribute('uv').count).toBe(batches[0].geometry.getAttribute('position').count);
});

test('消火栓开门后露出箱内水带，箱体正面不再被实心块遮住', () => {
  const handle = makeHydrant(new THREE.Vector3());
  const hit = (x: number) => {
    handle.object.updateMatrixWorld(true);
    return new THREE.Raycaster(new THREE.Vector3(x, .85, 1), new THREE.Vector3(0, 0, -1)).intersectObject(handle.object, true);
  };
  expect(hit(.05)[0].point.z).toBeGreaterThan(.09);
  handle.applyState({ open: true } as Parameters<typeof handle.applyState>[0]);
  for (let i = 0; i < 160; i++) handle.tick?.(.016, i * .016, { alarm: false, night: 0 });
  expect(hit(.05)[0].point.z).toBeLessThan(-.07);
  const hose = hit(.23).find(h => h.object.name === 'hydrant-hose');
  expect(hose).toBeDefined();
  expect(hose!.point.z).toBeGreaterThan(-.05);
});
