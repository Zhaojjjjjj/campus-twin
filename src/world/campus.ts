/** 建筑沙盘景观：环形车道、石材前场、步道、林冠、水景与模型基座。 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { Rng } from '../core/rng';
import { CAMPUS } from '../config/campus';
import { GeoMerger, m4 } from './props';
import { surfaceMaterial, waterBump } from './surfaces';

export interface CampusBuild {
  group: THREE.Group;
  update(dt: number, time: number, env: { night: number }): void;
}
interface Rect { x: number; z: number; w: number; d: number }
const within = (r: Rect, x: number, z: number, margin = 0) =>
  Math.abs(x - r.x) < r.w / 2 + margin && Math.abs(z - r.z) < r.d / 2 + margin;
const mat = (color: number, roughness = 0.9, metalness = 0) =>
  new THREE.MeshStandardMaterial({ color, roughness, metalness });

function roundedRect(w: number, d: number, r: number): THREE.Shape {
  const s = new THREE.Shape();
  const x = -w / 2, y = -d / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + d - r);
  s.quadraticCurveTo(x + w, y + d, x + w - r, y + d);
  s.lineTo(x + r, y + d);
  s.quadraticCurveTo(x, y + d, x, y + d - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

export function buildCampus(): CampusBuild {
  const rng = new Rng(20261118);
  const group = new THREE.Group();
  group.name = 'campus-landscape';
  const W = CAMPUS.width, D = CAMPUS.depth;
  const promenadeX = -7;
  const promenade: Rect = { x: promenadeX, z: 0, w: 4.8, d: D - 32 };
  const crossPath: Rect = { x: 0, z: 3.5, w: W - 44, d: 4.2 };
  const parking: Rect = { x: W / 2 - 30, z: -23, w: 16, d: 44 };
  const entrance: Rect = { x: promenadeX, z: D / 2 - 4, w: 11.8, d: 8 };
  const ivory = mat(0xece8da);
  const stone = mat(0xded8c6);
  const paving = mat(0xe5e0d2);
  const curb = mat(0xe5e6dc);
  const asphalt = surfaceMaterial('asphalt', 1, 1);
  const graphite = mat(0x52615a, 0.66, 0.3);
  const timber = mat(0xb89b70);
  const moss = mat(0x789361);
  const accent = mat(0x668977);
  const marking = new THREE.MeshBasicMaterial({ color: 0xe9ebdd });
  const excluded: Rect[] = [];
  const landscaping = new GeoMerger();
  const decorMats: Record<string, THREE.Material> = { ivory, stone, paving, curb, asphalt, graphite, timber, moss, accent, marking };

  function box(w: number, h: number, d: number, x: number, y: number, z: number, key: string, rotation = 0) {
    landscaping.add(new THREE.BoxGeometry(w, h, d), m4(x, y, z, rotation), key);
  }
  function surface(w: number, d: number, x: number, z: number, material: THREE.Material, height = 0.025) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, 0.06, d), material === paving ? surfaceMaterial('paving', w, d) : material);
    mesh.position.set(x, height - 0.03, z);
    mesh.receiveShadow = true;
    group.add(mesh);
    return mesh;
  }

  // 低矮的实体模型基座，场景边界干净、没有无穷草地和蓝色地平线。
  const plinth = new THREE.Mesh(new RoundedBoxGeometry(W + 3, 1.25, D + 3, 3, 0.55), ivory);
  plinth.name = 'campus-plinth';
  plinth.position.y = -0.67;
  plinth.receiveShadow = true;
  plinth.castShadow = true;
  group.add(plinth);

  // 细颗粒草坪纹理，尺度稳定，不出现明显重复的斑点。
  const grassCanvas = document.createElement('canvas');
  grassCanvas.width = grassCanvas.height = 128;
  const gctx = grassCanvas.getContext('2d')!;
  gctx.fillStyle = '#b3c49a';
  gctx.fillRect(0, 0, 128, 128);
  for (let i = 0; i < 4000; i++) {
    gctx.fillStyle = rng.chance(0.5) ? 'rgba(55,85,41,.09)' : 'rgba(235,240,204,.14)';
    gctx.fillRect(rng.int(0, 127), rng.int(0, 127), 1, 1);
  }
  const grassTexture = new THREE.CanvasTexture(grassCanvas);
  grassTexture.colorSpace = THREE.SRGBColorSpace;
  grassTexture.wrapS = grassTexture.wrapT = THREE.RepeatWrapping;
  grassTexture.repeat.set(W / 9, D / 9);
  const lawn = new THREE.Mesh(new THREE.BoxGeometry(W - 4, 0.04, D - 4), new THREE.MeshStandardMaterial({ map: grassTexture, roughness: 1 }));
  lawn.name = 'landscape-lawn';
  lawn.position.y = -0.015;
  lawn.receiveShadow = true;
  group.add(lawn);

  // 外环机动车道保留消防通行空间，中央空间留给行人和绿地。
  const roadW = W - 16, roadD = D - 16;
  const ring = roundedRect(roadW, roadD, 9);
  ring.holes.push(new THREE.Path(roundedRect(roadW - 12, roadD - 12, 4).getPoints(12)));
  const road = new THREE.Mesh(new THREE.ShapeGeometry(ring, 14), asphalt);
  road.name = 'landscape-roads';
  road.rotation.x = -Math.PI / 2;
  road.position.y = 0.055;
  road.receiveShadow = true;
  group.add(road);
  // 路缘沿圆角完整收口，并为人行入口和停车支路留出真实开口。
  const curbParts = new GeoMerger();
  for (const inner of [false, true]) {
    const points = roundedRect(inner ? roadW - 12 : roadW, inner ? roadD - 12 : roadD, inner ? 4 : 9).getSpacedPoints(360);
    for (let i = 0; i < points.length - 1; i++) {
      const a = points[i], b = points[i + 1];
      const x = (a.x + b.x) / 2, z = -(a.y + b.y) / 2;
      if (z > 74 && Math.abs(x + 7) < 3.0) continue;
      if (inner && x > 104 && Math.abs(z + 48) < 3.4) continue;
      curbParts.add(new THREE.BoxGeometry(a.distanceTo(b) + 0.025, 0.18, 0.24), m4(x, 0.09, z, Math.atan2(b.y - a.y, b.x - a.x)), 'curb');
    }
  }
  for (const mesh of curbParts.build(() => curb)) {
    mesh.name = 'landscape-road-curbs'; mesh.receiveShadow = true; group.add(mesh);
  }
  for (const sx of [-1, 1]) for (let z = -roadD / 2 + 12; z < roadD / 2 - 8; z += 6) {
    if (sx > 0 && Math.abs(z + 48) < 6) continue;
    box(0.13, 0.008, 2.7, sx * (roadW / 2 - 3), 0.061, z, 'marking');
  }
  for (const sz of [-1, 1]) for (let x = -roadW / 2 + 12; x < roadW / 2 - 8; x += 6) {
    if (sz > 0 && Math.abs(x + 7) < 6) continue;
    box(2.7, 0.008, 0.13, x, 0.061, sz * (roadD / 2 - 3), 'marking');
  }
  // 主入口的过街条纹位于沥青上，步道不再覆盖整条车道。
  for (let i = 0; i < 6; i++) box(0.44, 0.008, 5.4, -9.25 + i * 0.9, 0.063, 79, 'marking');
  const arrival: Rect = { ...entrance, w: entrance.w + 0.3 * 2 };
  surface(arrival.w, arrival.d, arrival.x, arrival.z, stone, 0.03).name = 'landscape-entry-arrival';
  excluded.push(arrival);
  surface(promenade.w, entrance.d, entrance.x, entrance.z, paving, 0.075).name = 'landscape-entry-walk';
  surface(promenade.w, 2.2, promenadeX, 75, paving, 0.075).name = 'landscape-entry-inner';

  // 建筑前场与通道。所有构件都避开楼栋实际占地。
  const buildingPads: Rect[] = CAMPUS.buildings.map(b => ({ x: b.x, z: b.z, w: b.w + 8, d: b.d + 8 }));
  buildingPads.forEach(p => { surface(p.w, p.d, p.x, p.z, paving, 0.03); excluded.push(p); });
  const paths: (Rect & { name: string })[] = [
    { ...promenade, name: 'landscape-promenade' },
    { ...crossPath, name: 'landscape-cross-path' }
  ];
  for (const b of CAMPUS.buildings) {
    const front = b.z + b.d / 2 + 4;
    const width = Math.min(5.2, b.w * 0.2);
    if (b.z < 0) {
      const end = crossPath.z;
      paths.push({ x: b.x, z: (front + end) / 2, w: width, d: Math.max(1, end - front), name: `landscape-path-${b.id}` });
    } else {
      // 短颈穿过入口桩间，横接绕到绿篱外侧；同高铺装完整共边、不相压。
      const neckStart = front - 2.2, turnStart = front + 0.5;
      const side = Math.sign(b.x - promenadeX);
      const axisEdge = promenadeX + side * promenade.w / 2;
      const outerEdge = b.x + side * width / 2;
      paths.push(
        { x: b.x, z: (neckStart + turnStart) / 2, w: width, d: turnStart - neckStart, name: `landscape-path-${b.id}-neck` },
        { x: (axisEdge + outerEdge) / 2, z: turnStart + width / 2, w: Math.abs(outerEdge - axisEdge), d: width, name: `landscape-path-${b.id}-cross` }
      );
    }
  }
  const parkingEnd = parking.z + parking.d / 2;
  const crossEdge = crossPath.z - crossPath.d / 2;
  paths.push({ x: parking.x, z: (parkingEnd + crossEdge) / 2, w: crossPath.d, d: crossEdge - parkingEnd, name: 'landscape-parking-walk' });
  for (const p of paths) {
    surface(p.w, p.d, p.x, p.z, paving, 0.075).name = p.name;
    excluded.push(p);
    // 近地接缝贴住铺装表面，避免原来悬在表面上方的细线产生条纹阴影。
    const long = p.d > p.w;
    const count = Math.floor((long ? p.d : p.w) / 3.2);
    for (let i = 1; i < count; i++) {
      const offset = -((long ? p.d : p.w) / 2) + i * 3.2;
      box(long ? p.w : 0.025, 0.004, long ? 0.025 : p.d, p.x + (long ? 0 : offset), 0.077, p.z + (long ? offset : 0), 'stone');
    }
  }

  // 中央石材广场和细边界线。
  const plazaCenter = new THREE.Vector2(-7, 2);
  const plaza = new THREE.Mesh(new THREE.CylinderGeometry(13, 13, 0.08, 64), stone);
  plaza.name = 'landscape-plaza';
  plaza.position.set(plazaCenter.x, 0.08, plazaCenter.y);
  plaza.receiveShadow = true;
  group.add(plaza);
  for (const radius of [9.4, 12.5]) {
    const line = new THREE.Mesh(new THREE.RingGeometry(radius, radius + 0.06, 64), paving);
    line.rotation.x = -Math.PI / 2;
    line.position.set(plazaCenter.x, 0.127, plazaCenter.y);
    group.add(line);
  }

  // 实体池底、独立池壁和下沉水面，水不会与草坪或石边共面闪烁。
  const basin = new THREE.Group(); basin.name = 'landscape-water-basin';
  const bed = new THREE.Mesh(new THREE.CylinderGeometry(6.85, 6.85, 0.2, 64), stone);
  bed.position.set(11, 0.06, -11); bed.scale.z = 0.75; bed.receiveShadow = true; basin.add(bed);
  const rimShape = new THREE.Shape(); rimShape.absarc(0, 0, 6.85, 0, Math.PI * 2, false);
  const rimHole = new THREE.Path(); rimHole.absarc(0, 0, 6.3, 0, Math.PI * 2, true); rimShape.holes.push(rimHole);
  const pondEdge = new THREE.Mesh(new THREE.ExtrudeGeometry(rimShape, { depth: 0.28, bevelEnabled: false, curveSegments: 48 }), ivory);
  pondEdge.rotation.x = -Math.PI / 2; pondEdge.scale.y = 0.75; pondEdge.position.set(11, 0.06, -11);
  pondEdge.castShadow = true; pondEdge.receiveShadow = true; basin.add(pondEdge); group.add(basin);
  const ripple = waterBump();
  const waterMat = new THREE.MeshPhysicalMaterial({ color: 0x6a9a91, roughness: 0.22, metalness: 0.22, clearcoat: 0.85, envMapIntensity: 0.85, bumpMap: ripple, bumpScale: 0.065 });
  const pond = new THREE.Mesh(new THREE.CircleGeometry(6.28, 64), waterMat);
  pond.name = 'landscape-water'; pond.rotation.x = -Math.PI / 2; pond.scale.y = 0.75;
  pond.position.set(11, 0.185, -11); pond.receiveShadow = true; group.add(pond);
  // 石材接缝顺着椭圆池沿走，不以浮在水面的装饰线代替池壁。
  for (let i = 0; i < 32; i++) {
    const a = i * Math.PI / 16;
    box(0.025, 0.006, 0.48, 11 + Math.sin(a) * 6.57, 0.343, -11 + Math.cos(a) * 6.57 * 0.75, 'stone', a);
  }

  // 广场座椅和轻型凉棚。
  function bench(x: number, z: number, ry: number) {
    const transform = m4(x, 0, z, ry);
    for (let i = 0; i < 4; i++) landscaping.add(new THREE.BoxGeometry(2.4, 0.075, 0.115), transform.clone().multiply(m4(0, 0.52, -0.2 + i * 0.135)), 'timber');
    for (let i = 0; i < 3; i++) landscaping.add(new THREE.BoxGeometry(2.4, 0.085, 0.065), transform.clone().multiply(m4(0, 0.69 + i * 0.12, -0.24)), 'timber');
    for (const [w, h, d, bx, by, bz, key] of [
      [0.1, 0.5, 0.45, -0.9, 0.25, 0, 'graphite'],
      [0.1, 0.5, 0.45, 0.9, 0.25, 0, 'graphite']
    ] as [number, number, number, number, number, number, string][]) {
      landscaping.add(new THREE.BoxGeometry(w, h, d), transform.clone().multiply(m4(bx, by, bz)), key);
    }
  }
  for (const a of [0.15, 0.85, 1.5, 2.6, 3.4, 4.7]) {
    const x = plazaCenter.x + Math.cos(a) * 10.8;
    const z = plazaCenter.y + Math.sin(a) * 10.8;
    bench(x, z, Math.PI / 2 - a);
  }
  const pergola = { x: -7, z: 20 };
  surface(9.4, 5.5, pergola.x, pergola.z, stone, 0.08);
  excluded.push({ ...pergola, w: 11, d: 7 });
  for (const sx of [-1, 1]) for (const sz of [-1, 1]) box(0.13, 3.0, 0.13, pergola.x + sx * 4, 1.55, pergola.z + sz * 2, 'graphite');
  for (let i = 0; i < 14; i++) box(0.2, 0.12, 4.8, pergola.x - 4.2 + i * 0.65, 3.12, pergola.z, 'timber');
  bench(-9, 20, Math.PI);
  bench(-5, 20, Math.PI);

  // 双列车位与中间通道，北端支路真正接到东侧环路。
  const parkingSurface = surface(parking.w, parking.d, parking.x, parking.z, surfaceMaterial('asphalt', parking.w, parking.d), 0.055);
  parkingSurface.name = 'landscape-parking'; excluded.push(parking);
  const access = new THREE.Group(); access.name = 'landscape-parking-access';
  const accessRect: Rect = { x: 100.0, z: -48, w: 24, d: 6.4 };
  const accessRoad = surface(accessRect.w, accessRect.d, accessRect.x, accessRect.z, surfaceMaterial('asphalt', accessRect.w, accessRect.d), 0.056);
  const accessLane = surface(6, 7, parking.x, -44, surfaceMaterial('asphalt', 6, 7), 0.057);
  access.add(accessRoad, accessLane); group.add(access); excluded.push(accessRect, { x: parking.x, z: -44, w: 6, d: 7 });
  for (let i = 0; i <= 13; i++) {
    const z = parking.z - 20.8 + i * 3.2;
    for (const sign of [-1, 1]) {
      box(4.8, 0.008, 0.075, parking.x + sign * 5.6, 0.063, z, 'marking');
      if (i < 13) box(0.14, 0.09, 1.55, parking.x + sign * 7.25, 0.10, z + 1.6, 'curb');
    }
  }
  const carPalette = [0xe5e1d6, 0x71857e, 0x9b775e, 0x52666b];
  const carBodyGeo = new RoundedBoxGeometry(1.65, 0.53, 3.65, 2, 0.13);
  const carTopGeo = new RoundedBoxGeometry(1.44, 0.46, 1.9, 2, 0.14);
  const vehicleParts = new GeoMerger();
  carPalette.forEach((color, i) => { decorMats[`car-${i}`] = mat(color, 0.32, 0.32); });
  decorMats.tyre = mat(0x35413d, 0.97); decorMats.carGlass = mat(0x526f70, 0.2, 0.38);
  decorMats.headlamp = mat(0xf1e8c9, 0.24); decorMats.taillamp = mat(0x9b5042, 0.38);
  for (let i = 0; i < 10; i++) {
    const sign = i % 2 ? 1 : -1;
    const car = m4(parking.x + sign * 5.55, 0.03, parking.z - 19.2 + (Math.floor(i / 2) * 2 + i % 2) * 3.2, sign * Math.PI / 2);
    const add = (geometry: THREE.BufferGeometry, x: number, y: number, z: number, key: string) => vehicleParts.add(geometry, car.clone().multiply(m4(x, y, z)), key);
    add(carBodyGeo, 0, 0.58, 0, `car-${i % carPalette.length}`); add(carTopGeo, 0, 1.0, -0.12, 'carGlass');
    add(new THREE.BoxGeometry(1.42, 0.075, 1.14), 0, 1.24, -0.16, `car-${i % carPalette.length}`);
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const wheel = new THREE.CylinderGeometry(0.26, 0.26, 0.14, 12); wheel.rotateZ(Math.PI / 2);
        add(wheel, sx * 0.82, 0.31, sz * 1.16, 'tyre');
        const hub = new THREE.CylinderGeometry(0.13, 0.13, 0.15, 10); hub.rotateZ(Math.PI / 2);
        add(hub, sx * 0.84, 0.31, sz * 1.16, 'metal');
      }
      add(new THREE.BoxGeometry(0.38, 0.12, 0.055), sx * 0.52, 0.65, 1.81, 'headlamp');
      add(new THREE.BoxGeometry(0.4, 0.10, 0.055), sx * 0.52, 0.65, -1.81, 'taillamp');
    }
  }
  decorMats.metal = mat(0xa9b5ac, 0.42, 0.5);
  for (const mesh of vehicleParts.build(key => decorMats[key])) { mesh.name = 'landscape-vehicles-' + mesh.name; mesh.castShadow = true; mesh.receiveShadow = true; group.add(mesh); }

  // 沿原通道占地采样，再裁掉新铺装影响的树；避免避让改变后续树群和灌木的随机序列。
  const samplingExcluded = excluded.filter(p => p !== arrival && !paths.some(path => path === p));
  samplingExcluded.push(promenade, crossPath);
  for (const b of CAMPUS.buildings) {
    const front = b.z + b.d / 2 + 4;
    const end = b.z < 0 ? crossPath.z : roadD / 2 - 6.15;
    samplingExcluded.push({ x: b.x, z: (front + end) / 2, w: Math.min(5.2, b.w * 0.2), d: Math.max(1, end - front) });
  }
  // 林冠树木：沿道路和步道有序布置，局部组成树群。
  const trees: { x: number; z: number; scale: number }[] = [];
  const treeAllowed = (x: number, z: number) => {
    if (Math.abs(x) > roadW / 2 - 9 || Math.abs(z) > roadD / 2 - 9) return false;
    if (samplingExcluded.some(p => within(p, x, z, 2.0))) return false;
    if (Math.hypot(x - plazaCenter.x, z - plazaCenter.y) < 15) return false;
    if (Math.hypot(x - 11, (z + 11) / 0.75) < 8) return false;
    return !trees.some(t => Math.hypot(t.x - x, t.z - z) < 3.0);
  };
  const plantTree = (x: number, z: number) => {
    if (treeAllowed(x, z)) trees.push({ x, z, scale: rng.range(0.78, 1.18) });
  };
  for (let x = -94; x <= 94; x += 8.5) { plantTree(x, -68); plantTree(x, 68); }
  for (let z = -61; z <= 61; z += 8.5) { plantTree(-98, z); plantTree(98, z); }
  for (let z = -63; z <= 65; z += 8) { plantTree(promenadeX - 6, z); plantTree(promenadeX + 6, z); }
  for (const [cx, cz] of [[-83, 6], [65, 36], [69, -58], [-30, -58], [57, -3], [-28, 13]]) {
    for (let i = 0; i < 10; i++) plantTree(cx + rng.range(-8, 8), cz + rng.range(-7, 7));
  }
  const retained = trees.map(t => !excluded.some(p => within(p, t.x, t.z, 2.0)));
  const treeCount = retained.filter(Boolean).length;
  const trunkGeo = new THREE.CylinderGeometry(0.13, 0.22, 2.55, 9);
  trunkGeo.translate(0, 1.275, 0);
  const trunk = new THREE.InstancedMesh(trunkGeo, mat(0x8b795c), treeCount);
  const leafGeo = new THREE.IcosahedronGeometry(1, 2);
  const leaves = new THREE.InstancedMesh(leafGeo, mat(0xf3f3e8), treeCount * 4);
  trunk.name = 'tree-trunks';
  leaves.name = 'tree-crowns';
  const treeDummy = new THREE.Object3D();
  const foliagePalette = [0x688251, 0x81996a, 0x94aa75, 0x56744e, 0xa5b78b];
  let treeIndex = 0;
  trees.forEach((t, i) => {
    treeDummy.position.set(t.x, 0.04, t.z);
    treeDummy.scale.setScalar(t.scale);
    treeDummy.rotation.set(0, 0, 0);
    treeDummy.updateMatrix();
    if (retained[i]) trunk.setMatrixAt(treeIndex, treeDummy.matrix);
    for (let c = 0; c < 4; c++) {
      const a = c * Math.PI * 2 / 3;
      treeDummy.position.set(t.x + Math.cos(a) * (c === 3 ? 0 : 0.62) * t.scale,
        (2.9 + (c === 3 ? 1.0 : rng.range(-0.15, 0.45))) * t.scale,
        t.z + Math.sin(a) * (c === 3 ? 0 : 0.62) * t.scale);
      treeDummy.scale.set((c === 3 ? 1.25 : 1.5) * t.scale, (c === 3 ? 1.35 : 1.25) * t.scale, 1.4 * t.scale);
      treeDummy.rotation.set(rng.range(-0.15, 0.15), rng.next() * Math.PI, 0);
      treeDummy.updateMatrix();
      const color = rng.pick(foliagePalette);
      if (retained[i]) {
        leaves.setMatrixAt(treeIndex * 4 + c, treeDummy.matrix);
        leaves.setColorAt(treeIndex * 4 + c, new THREE.Color(color));
      }
    }
    if (retained[i]) treeIndex++;
  });
  trunk.castShadow = true;
  leaves.castShadow = true;
  leaves.receiveShadow = true;
  group.add(trunk, leaves);

  // 低矮绿篱强调建筑前场的边界。
  for (const b of CAMPUS.buildings) {
    const z = b.z + b.d / 2 + 3.6;
    for (const sx of [-1, 1]) {
      box(b.w * 0.24, 0.42, 0.75, b.x + sx * b.w * 0.37, 0.23, z, 'moss');
    }
  }

  // 低矮种植层将孤立的树球组织成小花园，不侵占步道和楼栋。
  const shrubData: { x: number; z: number; size: number }[] = [];
  for (const [cx, cz, w, d] of [[-84, 12, 11, 7], [63, 34, 10, 9], [73, -59, 12, 6], [-30, -57, 10, 5]]) {
    for (let i = 0; i < 32; i++) {
      const x = cx + rng.range(-w / 2, w / 2), z = cz + rng.range(-d / 2, d / 2);
      if (excluded.some(r => within(r, x, z, 0.65))) continue;
      shrubData.push({ x, z, size: rng.range(0.38, 0.72) });
    }
  }
  const shrubs = new THREE.InstancedMesh(new THREE.IcosahedronGeometry(1, 1), mat(0xf1f1e2), shrubData.length);
  shrubs.name = 'landscape-shrubs';
  shrubData.forEach((s, i) => {
    treeDummy.position.set(s.x, 0.25 + s.size * 0.25, s.z); treeDummy.scale.set(s.size, s.size * 0.62, s.size * 0.85);
    treeDummy.rotation.set(0, rng.range(0, Math.PI), 0); treeDummy.updateMatrix(); shrubs.setMatrixAt(i, treeDummy.matrix);
    shrubs.setColorAt(i, new THREE.Color(rng.pick([0x56744f, 0x718b5d, 0x91a377, 0x9da67c])));
  });
  shrubs.castShadow = true; shrubs.receiveShadow = true; group.add(shrubs);
  // 前场增加排水篦子与阻车桩；靠地细节不投影，避免自阴影条纹。
  for (const b of CAMPUS.buildings) {
    const front = b.z + b.d / 2 + 3.3;
    for (const sign of [-1, 1]) {
      box(0.12, 0.72, 0.12, b.x + sign * 2.1, 0.42, front, 'graphite');
      for (let i = 0; i < 11; i++) box(0.045, 0.008, 0.32, b.x + sign * 3.2 - 0.5 + i * 0.1, 0.065, front, 'graphite');
    }
  }
  // 灯头和灯杆使用不同材质，只让灯头发光。
  const lampMat = new THREE.MeshStandardMaterial({ color: 0xece5cd, roughness: 0.5, emissive: 0xffd8a0, emissiveIntensity: 0.05 });
  decorMats.bollardLamp = lampMat;
  for (const z of [-55, -30, 32, 56]) for (const x of [-10.6, -3.4]) {
    box(0.18, 0.66, 0.18, x, 0.37, z, 'graphite');
    box(0.15, 0.055, 0.15, x, 0.73, z, 'bollardLamp');
    box(0.22, 0.06, 0.22, x, 0.79, z, 'graphite');
  }
  const lampPositions: [number, number][] = [];
  for (let x = -84; x <= 86; x += 28) { lampPositions.push([x, -73], [x, 73]); }
  for (let z = -50; z <= 50; z += 25) { lampPositions.push([-103, z], [103, z]); }
  const lightPools: THREE.PointLight[] = [];
  lampPositions.forEach(([x, z], i) => {
    box(0.08, 4.1, 0.08, x, 2.1, z, 'graphite');
    box(0.9, 0.08, 0.12, x + 0.4, 4.12, z, 'graphite');
    const head = new THREE.Mesh(new THREE.BoxGeometry(0.55, 0.05, 0.23), lampMat);
    head.position.set(x + 0.5, 4.06, z);
    group.add(head);
    if (i % 4 === 0) {
      const light = new THREE.PointLight(0xf4cb85, 0, 24, 1.4);
      light.position.set(x + 0.5, 3.5, z);
      group.add(light);
      lightPools.push(light);
    }
  });

  // 主入口与低矮边界，保留完整的沙盘轮廓。
  for (const sx of [-1, 1]) {
    box(0.16, 0.58, D - 8, sx * (W / 2 - 1), 0.29, 0, 'ivory');
    box(W / 2 - 14, 0.58, 0.16, sx * (W / 4 + 7), 0.29, D / 2 - 1, 'ivory');
  }
  box(W - 5, 0.58, 0.16, 0, 0.29, -D / 2 + 1, 'ivory');
  for (const sx of [-1, 1]) box(0.45, 2.2, 0.65, entrance.x + sx * 5.5, 1.1, entrance.z, 'ivory');
  box(entrance.w, 0.28, 1.8, entrance.x, 2.35, entrance.z, 'timber');
  box(3.4, 2.0, 3.0, promenadeX - 8.5, 1.0, D / 2 - 5, 'ivory');
  box(3.65, 0.14, 3.25, promenadeX - 8.5, 2.08, D / 2 - 5, 'graphite');

  for (const mesh of landscaping.build(key => decorMats[key] ?? paving)) {
    mesh.name = `landscape-${mesh.name || 'details'}`;
    mesh.castShadow = !['marking', 'stone', 'graphite'].includes(mesh.name.replace('landscape-', ''));
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  return {
    group,
    update(_dt, time, env) {
      ripple.offset.set((time * 0.006) % 1, (time * 0.003) % 1);
      lampMat.emissiveIntensity = 0.05 + env.night * 2.0;
      lightPools.forEach(light => { light.intensity = env.night * 11; });
    }
  };
}
