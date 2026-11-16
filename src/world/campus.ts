/**
 * 园区环境：草地、地坪、道路、停车场与车辆、行道树、路灯、围栏与大门。
 */
import * as THREE from 'three';
import { MAT, boxGeo, cylGeo, m4 } from './props';
import { Rng } from '../core/rng';
import { CAMPUS, type BuildingCfg } from '../config/campus';

export interface CampusBuild {
  group: THREE.Group;
  update(_dt: number, _t: number, env: { night: number }): void;
}

interface Rect {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}

const hit = (r: Rect, x: number, z: number, m = 2): boolean =>
  x > r.x0 - m && x < r.x1 + m && z > r.z0 - m && z < r.z1 + m;

export function buildCampus(): CampusBuild {
  const rng = new Rng(20260731);
  const group = new THREE.Group();
  const W = CAMPUS.width;
  const D = CAMPUS.depth;

  // ---- 草地（程序纹理） ----
  const gc = document.createElement('canvas');
  gc.width = gc.height = 256;
  const g2 = gc.getContext('2d')!;
  g2.fillStyle = '#5f8451';
  g2.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 900; i++) {
    const shade = 40 + Math.floor(rng.next() * 50);
    g2.fillStyle = `rgba(${shade + 40},${shade + 70},${shade + 30},0.25)`;
    const r = 2 + rng.next() * 10;
    g2.beginPath();
    g2.arc(rng.next() * 256, rng.next() * 256, r, 0, Math.PI * 2);
    g2.fill();
  }
  const grassTex = new THREE.CanvasTexture(gc);
  grassTex.colorSpace = THREE.SRGBColorSpace;
  grassTex.wrapS = grassTex.wrapT = THREE.RepeatWrapping;
  grassTex.repeat.set(30, 24);
  const grass = new THREE.Mesh(
    new THREE.PlaneGeometry(1100, 1100),
    new THREE.MeshStandardMaterial({ map: grassTex, roughness: 1 })
  );
  grass.rotation.x = -Math.PI / 2;
  grass.position.y = -0.05;
  grass.receiveShadow = true;
  group.add(grass);

  // ---- 园区地坪 ----
  const pad = new THREE.Mesh(boxGeo(W, 0.12, D), new THREE.MeshStandardMaterial({ color: 0xb9bdc4, roughness: 0.95 }));
  pad.position.y = 0.06;
  pad.receiveShadow = true;
  group.add(pad);

  // ---- 道路 ----
  const roadMat = new THREE.MeshStandardMaterial({ color: 0x353b44, roughness: 0.9 });
  const roadH = 0.15;
  const roads: Rect[] = [];
  const addRoad = (w: number, l: number, x: number, z: number) => {
    const m = new THREE.Mesh(boxGeo(w, 0.04, l), roadMat);
    m.position.set(x, roadH, z);
    m.receiveShadow = true;
    group.add(m);
    roads.push({ x0: x - w / 2, x1: x + w / 2, z0: z - l / 2, z1: z + l / 2 });
  };
  addRoad(W - 24, 6, 0, -(D / 2 - 18));
  addRoad(W - 24, 6, 0, D / 2 - 18);
  addRoad(6, D - 36, -(W / 2 - 18), 0);
  addRoad(6, D - 36, W / 2 - 18, 0);
  addRoad(W - 48, 5, 0, -10);
  addRoad(5, D - 48, -12, 0);
  // 道路中线
  const lineMat = new THREE.MeshBasicMaterial({ color: 0xd8d8d8 });
  for (const [w, l, x, z] of [
    [W - 24, 0.3, 0, -(D / 2 - 18)],
    [W - 24, 0.3, 0, D / 2 - 18],
    [0.3, D - 36, -(W / 2 - 18), 0],
    [0.3, D - 36, W / 2 - 18, 0]
  ] as [number, number, number, number][]) {
    const line = new THREE.Mesh(boxGeo(w === 0.3 ? 0.3 : w * 0.9, 0.012, l === 0.3 ? 0.3 : l * 0.9), lineMat);
    line.position.set(x, roadH + 0.03, z);
    group.add(line);
  }

  // ---- 停车场 + 车辆 ----
  const parkRect: Rect = { x0: -(W / 2 - 10), x1: -(W / 2 - 34), z0: -40, z1: -14 };
  const park = new THREE.Mesh(
    boxGeo(parkRect.x1 - parkRect.x0, 0.05, parkRect.z1 - parkRect.z0),
    new THREE.MeshStandardMaterial({ color: 0x2e343c, roughness: 0.9 })
  );
  park.position.set((parkRect.x0 + parkRect.x1) / 2, roadH + 0.01, (parkRect.z0 + parkRect.z1) / 2);
  park.receiveShadow = true;
  group.add(park);
  for (let i = 0; i < 7; i++) {
    const line = new THREE.Mesh(boxGeo(0.15, 0.012, parkRect.z1 - parkRect.z0 - 2), lineMat);
    line.position.set(parkRect.x0 + 3 + i * 3.6, roadH + 0.04, (parkRect.z0 + parkRect.z1) / 2);
    group.add(line);
  }
  const carColors = [0xc23b2e, 0x3a6ea5, 0xd8d8dc, 0x2b2f36, 0x5a7d4a, 0xc8a03c];
  for (let i = 0; i < 10; i++) {
    const car = new THREE.Group();
    const body = new THREE.Mesh(
      boxGeo(1.75, 0.55, 4.1),
      new THREE.MeshStandardMaterial({ color: carColors[i % carColors.length], roughness: 0.4, metalness: 0.4 })
    );
    body.position.y = 0.55;
    body.castShadow = true;
    const top = new THREE.Mesh(
      boxGeo(1.55, 0.45, 2.0),
      new THREE.MeshStandardMaterial({ color: 0x22303e, roughness: 0.2, metalness: 0.5 })
    );
    top.position.y = 1.0;
    car.add(body, top);
    car.position.set(
      parkRect.x0 + 4.5 + (i % 5) * 3.6,
      0,
      parkRect.z0 + 4 + Math.floor(i / 5) * 12
    );
    car.rotation.y = Math.PI / 2;
    group.add(car);
  }

  // ---- 行道树 ----
  const buildingRects: Rect[] = CAMPUS.buildings.map((b: BuildingCfg) => ({
    x0: b.x - b.w / 2,
    x1: b.x + b.w / 2,
    z0: b.z - b.d / 2,
    z1: b.z + b.d / 2
  }));
  const treePos: THREE.Vector3[] = [];
  let guard = 0;
  while (treePos.length < 110 && guard++ < 3000) {
    const x = rng.range(-W / 2 + 6, W / 2 - 6);
    const z = rng.range(-D / 2 + 6, D / 2 - 6);
    if (roads.some((r) => hit(r, x, z, 4))) continue;
    if (buildingRects.some((r) => hit(r, x, z, 5))) continue;
    if (hit(parkRect, x, z, 3)) continue;
    treePos.push(new THREE.Vector3(x, 0, z));
  }
  const trunkGeo = cylGeo(0.12, 0.2, 2.4, 8);
  trunkGeo.translate(0, 1.2, 0);
  const trunkMesh = new THREE.InstancedMesh(trunkGeo, new THREE.MeshStandardMaterial({ color: 0x6b4f36, roughness: 0.95 }), treePos.length);
  const foliageGeo = new THREE.SphereGeometry(1.15, 10, 8);
  foliageGeo.translate(0, 3.1, 0);
  const foliageMesh = new THREE.InstancedMesh(
    foliageGeo,
    new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.95 }),
    treePos.length
  );
  const dummy = new THREE.Object3D();
  const col = new THREE.Color();
  treePos.forEach((p, i) => {
    const s = rng.range(0.8, 1.5);
    dummy.position.copy(p);
    dummy.scale.setScalar(s);
    dummy.rotation.set(0, rng.next() * Math.PI * 2, 0);
    dummy.updateMatrix();
    trunkMesh.setMatrixAt(i, dummy.matrix);
    foliageMesh.setMatrixAt(i, dummy.matrix);
    foliageMesh.setColorAt(i, col.setHSL(0.29 + rng.range(-0.04, 0.04), 0.5, rng.range(0.28, 0.42)));
  });
  trunkMesh.castShadow = true;
  foliageMesh.castShadow = true;
  group.add(trunkMesh, foliageMesh);

  // ---- 路灯 ----
  const lampMat = new THREE.MeshStandardMaterial({
    color: 0x30353d,
    roughness: 0.6,
    metalness: 0.4,
    emissive: new THREE.Color(0xffd9a0),
    emissiveIntensity: 0.05
  });
  const lampMeshes: THREE.Mesh[] = [];
  const lampSpots: [number, number][] = [];
  for (let i = 0; i < 16; i++) {
    const t = i / 16;
    if (i % 4 === 0) lampSpots.push([-(W / 2 - 18) + 4, -D / 2 + 26 + t * (D - 52)]);
    else if (i % 4 === 1) lampSpots.push([W / 2 - 18 - 4, -D / 2 + 26 + t * (D - 52)]);
    else if (i % 4 === 2) lampSpots.push([-W / 2 + 26 + t * (W - 52), -(D / 2 - 18) + 4]);
    else lampSpots.push([-W / 2 + 26 + t * (W - 52), D / 2 - 18 - 4]);
  }
  for (const [x, z] of lampSpots) {
    const pole = new THREE.Mesh(cylGeo(0.07, 0.1, 5.2, 8), lampMat);
    pole.position.set(x, 2.6, z);
    pole.castShadow = true;
    const head = new THREE.Mesh(boxGeo(0.9, 0.18, 0.35), lampMat);
    head.position.set(x, 5.3, z);
    group.add(pole, head);
    lampMeshes.push(head);
  }

  // ---- 围栏与大门（南侧开口） ----
  const fenceMat = new THREE.MeshStandardMaterial({ color: 0x7e858d, roughness: 0.8 });
  const fenceH = 1.3;
  const addFence = (w: number, l: number, x: number, z: number) => {
    const m = new THREE.Mesh(boxGeo(w, fenceH, l), fenceMat);
    m.position.set(x, fenceH / 2, z);
    m.castShadow = true;
    group.add(m);
  };
  addFence(W + 4, 0.3, 0, -(D / 2 + 2));
  addFence(0.3, D + 4, -(W / 2 + 2), 0);
  addFence(0.3, D + 4, W / 2 + 2, 0);
  addFence(W * 0.32, 0.3, -(W * 0.34), D / 2 + 2);
  addFence(W * 0.32, 0.3, W * 0.34, D / 2 + 2);
  // 门卫房
  const guardRoom = new THREE.Mesh(boxGeo(4, 3, 3), new THREE.MeshStandardMaterial({ color: 0xdde3ea, roughness: 0.8 }));
  guardRoom.position.set(-10, 1.5, D / 2 + 1);
  guardRoom.castShadow = true;
  group.add(guardRoom);
  const gateRoof = new THREE.Mesh(boxGeo(5, 0.25, 3.6), MAT.dark);
  gateRoof.position.set(-10, 3.2, D / 2 + 1);
  group.add(gateRoof);

  // ---- 更新（路灯夜间发光） ----
  return {
    group,
    update(_dt, _t, env) {
      lampMat.emissiveIntensity = 0.05 + env.night * 2.2;
    }
  };
}
