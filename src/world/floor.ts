/**
 * 楼层生成器：楼板、玻璃幕墙、核心筒（电梯/楼梯/卫生间）、
 * 走廊与房间、工位/家具、灯具、烟感、消防设备、摄像头、传感器。
 * 全部按米制真实尺寸布置，随种子稳定生成。
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { Rng, hashSeed } from '../core/rng';
import type { BuildingCfg } from '../config/campus';
import type { AssetInfo, AssetState } from '../data/types';
import {
  MAT,
  GeoMerger,
  m4,
  boxGeo,
  cylGeo,
  makeDoor,
  makeFireExtinguisher,
  makeHydrant,
  makeAlarmPoint,
  makeExitSign,
  makeCCTV,
  makeSensor,
  makeShaftDoor,
  type PropHandle,
  type PropEnv
} from './props';
import { makeLabel } from './labels';

const FLOOR_TOP = 0.3; // 面层完成面（组内局部）
const SLAB_T = 0.25;

export interface InstPick {
  mesh: THREE.Object3D;
  resolve: (i: number) => string;
}

export interface FloorBuild {
  group: THREE.Group;
  /** 内部内容（幕墙、房间、家具、设备），floor 模式才显示 */
  interior: THREE.Group;
  assets: { info: AssetInfo; handle?: PropHandle }[];
  instPicks: InstPick[];
  shaftDoors: { setOpening(k: number): void; pickId: string }[];
  /** 轿厢停靠位（本层组内局部坐标） */
  shaftStops: { x: number; z: number }[];
  setActive(on: boolean): void;
  applyState(id: string, s: AssetState): void;
  update(dt: number, t: number, env: PropEnv): void;
}

interface RoomRect {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
  side: 1 | -1; // 1=南侧(z>0)
}

interface DeskInst {
  id: string;
  x: number;
  z: number;
  rotY: number;
  occupied: boolean;
}

const MATS: Record<string, THREE.Material> = {
  stair: MAT.slabSide,
  white: MAT.white,
  fabric: MAT.fabric,
  fabricDark: MAT.fabricDark,
  wood: MAT.wood,
  woodLight: MAT.woodLight,
  dark: MAT.dark,
  metal: MAT.metal,
  plant: MAT.plant,
  planter: MAT.dark,
  screen: new THREE.MeshBasicMaterial({ color: 0x7fd4ff }),
  carpet: MAT.floorTileDark,
  wall: MAT.wall,
  roomWall: MAT.wall
};

function mergeGeos(geos: THREE.BufferGeometry[]): THREE.BufferGeometry {
  if (geos.length === 1) return geos[0];
  return mergeGeometries(geos) ?? geos[0];
}

function makeInstanced(
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  matrices: THREE.Matrix4[]
): THREE.InstancedMesh {
  const m = new THREE.InstancedMesh(geo, mat, Math.max(1, matrices.length));
  matrices.forEach((mm, i) => m.setMatrixAt(i, mm));
  m.instanceMatrix.needsUpdate = true;
  return m;
}

export function buildFloor(b: BuildingCfg, floorIdx: number): FloorBuild {
  const rng = new Rng(hashSeed(b.id, 'floor', floorIdx));
  const fid = floorIdx + 1;
  const fl = `${fid}F`;
  const group = new THREE.Group();
  const interior = new THREE.Group();
  group.add(interior);

  // ---- 状态注册表（先声明，函数体内到处使用） ----
  const assets: { info: AssetInfo; handle?: PropHandle }[] = [];
  const instPicks: InstPick[] = [];
  const handleById = new Map<string, PropHandle>();
  let roomSeq = 1;
  let extSeq = 1;
  let exSeq = 1;
  let hydSeq = 1;
  let apSeq = 1;
  let ccSeq = 1;
  const deskIdxById = new Map<string, number>();
  const lightById = new Map<string, number>();
  const smokeIdxById = new Map<string, number>();
  const rackData: { x: number; z: number; rotY: number }[] = [];
  const ledData: { x: number; z: number; y: number; rotY: number; c: number }[] = [];
  let ledMesh: THREE.InstancedMesh | null = null;
  const shaftDoors: { setOpening(k: number): void; pickId: string }[] = [];
  const shaftStops: { x: number; z: number }[] = [];

  function makeInfo(
    type: AssetInfo['type'],
    id: string,
    name: string,
    roomName: string | undefined,
    meta: Record<string, string | number>
  ): AssetInfo {
    return { id, type, name, buildingId: b.id, buildingName: b.name, floorIdx, roomName, meta };
  }

  function registerAsset(
    handle: PropHandle,
    type: AssetInfo['type'],
    localId: string,
    name: string,
    roomName: string | undefined,
    meta: Record<string, string | number>
  ): void {
    const id = `${b.id}-F${fid}-${localId}`;
    handleById.set(id, handle);
    (handle.object as THREE.Object3D).userData.pick = { kind: 'asset', id };
    assets.push({ info: makeInfo(type, id, name, roomName, meta), handle });
  }

  const ceilY = b.floorH - SLAB_T; // 吊顶底
  const wallH = b.floorH - 0.55;

  // ---------- 楼板 ----------
  const slab = new THREE.Mesh(boxGeo(b.w, SLAB_T, b.d), MAT.slab);
  slab.position.y = SLAB_T / 2;
  slab.receiveShadow = true;
  group.add(slab);

  const finishMat = b.kind === 'datacenter' ? MAT.floorTileDark : MAT.floorTile;
  const finish = new THREE.Mesh(boxGeo(b.w - 0.7, 0.02, b.d - 0.7), finishMat);
  finish.position.y = FLOOR_TOP - 0.01;
  finish.receiveShadow = true;
  interior.add(finish);

  const ceiling = new THREE.Mesh(boxGeo(b.w - 0.7, 0.04, b.d - 0.7), MAT.ceiling);
  ceiling.position.y = ceilY - 0.02;
  interior.add(ceiling);

  // ---------- 幕墙（内层视角）+ 竖梃 ----------
  const inX = b.w / 2 - 0.3;
  const inZ = b.d / 2 - 0.3;
  const gH = wallH;
  const glassGeos: THREE.BufferGeometry[] = [];
  const addGlass = (w: number, d: number, x: number, z: number) => {
    const g = new THREE.BoxGeometry(w, gH, d);
    g.translate(x, FLOOR_TOP + gH / 2, z);
    glassGeos.push(g);
  };
  addGlass(b.w - 0.6, 0.05, 0, -inZ);
  addGlass(b.w - 0.6, 0.05, 0, inZ);
  addGlass(0.05, b.d - 0.6, -inX, 0);
  addGlass(0.05, b.d - 0.6, inX, 0);
  interior.add(new THREE.Mesh(mergeGeos(glassGeos), MAT.glass));

  const mullions: THREE.Matrix4[] = [];
  const step = 1.6;
  for (let x = -inX + step / 2; x < inX; x += step) {
    mullions.push(m4(x, FLOOR_TOP + gH / 2, -inZ, 0, 0.08, gH, 0.1));
    mullions.push(m4(x, FLOOR_TOP + gH / 2, inZ, 0, 0.08, gH, 0.1));
  }
  for (let z = -inZ + step / 2; z < inZ; z += step) {
    mullions.push(m4(-inX, FLOOR_TOP + gH / 2, z, 0, 0.1, gH, 0.08));
    mullions.push(m4(inX, FLOOR_TOP + gH / 2, z, 0, 0.1, gH, 0.08));
  }
  interior.add(makeInstanced(boxGeo(1, 1, 1), MAT.mullion, mullions));

  // ---------- 核心筒 ----------
  const coreX0 = inX - 6.5;
  const shaftZA = b.d * 0.16;
  const shaftZB = shaftZA + 2.7;
  const stairZ = -b.d * 0.2;
  const coreMerger = new GeoMerger();

  const wallX = (x0: number, x1: number, z: number, key = 'wall') => {
    const len = Math.abs(x1 - x0);
    if (len > 0.05)
      coreMerger.add(boxGeo(len, wallH, 0.12), m4((x0 + x1) / 2, FLOOR_TOP + wallH / 2, z), key);
  };
  const wallZ = (z0: number, z1: number, x: number, key = 'wall') => {
    const len = Math.abs(z1 - z0);
    if (len > 0.05)
      coreMerger.add(boxGeo(0.12, wallH, len), m4(x, FLOOR_TOP + wallH / 2, (z0 + z1) / 2), key);
  };

  wallZ(-inZ, -1.2, coreX0);
  wallZ(1.2, inZ, coreX0);
  wallX(coreX0, inX, -inZ + 0.1);
  wallX(coreX0, inX, inZ - 0.1);

  // 楼梯（双跑，简模）
  const stairStep = 12;
  for (let i = 0; i < stairStep; i++) {
    const h0 = (i / stairStep) * (ceilY - FLOOR_TOP);
    coreMerger.add(boxGeo(2.6, 0.16, 0.26), m4(coreX0 + 1.6, FLOOR_TOP + h0, stairZ - 1.2 + i * 0.27), 'stair');
    const h1 = ((i + 0.5) / stairStep) * (ceilY - FLOOR_TOP);
    coreMerger.add(boxGeo(2.6, 0.16, 0.26), m4(coreX0 + 4.4, FLOOR_TOP + h1, stairZ + 1.6 - i * 0.27), 'stair');
  }
  coreMerger.add(boxGeo(3.4, wallH, 0.12), m4(coreX0 + 3, FLOOR_TOP + wallH / 2, stairZ - 2.5), 'wall');
  wallZ(stairZ - 2.5, -1.2, coreX0 + 6.2);

  const stairDoor = makeDoor(new THREE.Vector3(coreX0 - 0.25, FLOOR_TOP, -1.2), 0);
  registerAsset(stairDoor, 'door', 'DR-S', `${fl}-楼梯间门`, undefined, {
    宽度: '0.95m',
    类型: '乙级防火门'
  });
  interior.add(stairDoor.object);

  // 卫生间
  const wcZ = stairZ - 4.6;
  if (wcZ > -inZ + 1.5) {
    wallX(coreX0 + 0.6, coreX0 + 3.4, wcZ + 1.5);
    wallZ(wcZ + 1.5, -1.2, coreX0 + 0.6);
    wallZ(wcZ + 1.5, -1.2, coreX0 + 3.4);
    coreMerger.add(boxGeo(0.12, wallH, 1.6), m4(coreX0 + 3.4, FLOOR_TOP + wallH / 2, wcZ), 'wall');
    for (let i = 0; i < 3; i++) {
      coreMerger.add(boxGeo(0.06, 2, 1.2), m4(coreX0 + 1.2 + i * 0.7, FLOOR_TOP + 1, wcZ - 0.6), 'wall');
    }
    coreMerger.add(boxGeo(0.5, 0.4, 0.4), m4(coreX0 + 1, FLOOR_TOP + 0.2, wcZ + 0.9), 'white');
    coreMerger.add(boxGeo(1.6, 0.15, 0.5), m4(coreX0 + 2.2, FLOOR_TOP + 0.4, wcZ + 1.2), 'white');
    const wcDoor = makeDoor(new THREE.Vector3(coreX0 + 2, FLOOR_TOP, wcZ + 1.5), Math.PI);
    registerAsset(wcDoor, 'door', 'DR-WC', `${fl}-卫生间门`, undefined, { 宽度: '0.95m' });
    interior.add(wcDoor.object);
    const wcLabel = makeLabel(`${fl} 卫生间`, { height: 0.8 });
    wcLabel.position.set(coreX0 + 2, FLOOR_TOP + 2.3, wcZ + 1.2);
    interior.add(wcLabel);
  }

  // 电梯井 + 厅门
  const shaftX0 = coreX0 + 3.2;
  const shaftX1 = coreX0 + 6.2;
  for (const [si, sz] of [shaftZA, shaftZB].entries()) {
    wallZ(sz - 1.35, sz - 0.65, shaftX0); // 西墙留门洞
    wallZ(sz + 0.65, sz + 1.35, shaftX0);
    wallZ(sz - 1.35, sz + 1.35, shaftX1);
    wallX(shaftX0, shaftX1, sz - 1.35);
    wallX(shaftX0, shaftX1, sz + 1.35);
    const sd = makeShaftDoor(1.1, 2.2);
    sd.group.position.set(shaftX0 + 0.1, FLOOR_TOP, sz);
    sd.group.rotation.y = -Math.PI / 2;
    interior.add(sd.group);
    const elId = `${b.id}-EL${si + 1}`;
    shaftDoors.push({ setOpening: sd.setOpening, pickId: elId });
    (sd.group as THREE.Object3D).userData.pick = { kind: 'asset', id: elId };
    shaftStops.push({ x: shaftX0 + 1.5, z: sz });
  }

  // ---------- 房间划分 ----------
  const rooms: { rect: RoomRect; type: string; name: string }[] = [];
  const genWing = (side: 1 | -1) => {
    const zNear = side * 1.26;
    const zFar = side * inZ;
    let x = -inX;
    let ri = 0;
    const wingRooms: { rect: RoomRect; type: string; name: string }[] = [];
    while (x < coreX0 - 0.6) {
      let w =
        b.kind === 'hall'
          ? rng.range(10, 16)
          : b.kind === 'datacenter'
            ? rng.range(6.5, 9.5)
            : rng.range(4.4, 7.2);
      w = Math.min(w, coreX0 - 0.6 - x);
      const rect: RoomRect = { x0: x, x1: x + w, z0: zNear, z1: zFar, side };
      let type: string;
      if (b.kind === 'datacenter') type = floorIdx === 0 && ri === 0 ? 'noc' : 'rack';
      else if (b.kind === 'hall')
        type = floorIdx === 0 ? (ri === 0 ? 'lobby' : 'hall') : ri % 2 === 0 ? 'meeting' : 'open';
      else if (b.kind === 'lab')
        type = ri % 3 === 0 ? 'lab' : ri % 3 === 1 ? 'meeting' : 'open';
      else
        type =
          ri === 1 ? 'meeting' : ri === 3 ? 'manager' : ri === 4 ? 'lounge' : 'open';
      wingRooms.push({ rect, type, name: '' });
      x += w;
      ri++;
    }
    let meet = 1;
    let open = 1;
    let rack = 1;
    for (const r of wingRooms) {
      if (r.type === 'meeting') r.name = `${fl}-会议室${meet++}`;
      else if (r.type === 'open') r.name = `${fl}-开放办公区${open++}`;
      else if (r.type === 'manager') r.name = `${fl}-经理室`;
      else if (r.type === 'lounge') r.name = `${fl}-休息区`;
      else if (r.type === 'rack') r.name = `${fl}-机房${rack++}`;
      else if (r.type === 'noc') r.name = `${fl}-NOC监控中心`;
      else if (r.type === 'lobby') r.name = `${fl}-门厅`;
      else if (r.type === 'hall') r.name = `${fl}-报告厅`;
      else r.name = `${fl}-实验室`;
    }
    rooms.push(...wingRooms);
  };
  genWing(-1);
  genWing(1);

  // 房间隔墙 + 门
  let doorSeq = 1;
  for (const r of rooms) {
    const { rect } = r;
    const zw = rect.side * 1.2;
    const cx = (rect.x0 + rect.x1) / 2;
    const doorX = Math.min(rect.x1 - 1.2, Math.max(rect.x0 + 1.2, cx + rng.range(-1, 1)));
    const gap = 0.5;
    wallX(rect.x0, doorX - gap, zw, 'roomWall');
    wallX(doorX + gap, rect.x1, zw, 'roomWall');
    if (rect.x0 > -inX + 0.1) wallZ(zw, rect.z1, rect.x0, 'roomWall');
    wallZ(zw, rect.z1, rect.x1, 'roomWall');
    const doorRot = rect.side > 0 ? Math.PI : 0;
    const door = makeDoor(new THREE.Vector3(doorX, FLOOR_TOP, zw + rect.side * 0.02), doorRot);
    registerAsset(door, 'door', `DR${doorSeq++}`, `${r.name}·门`, r.name, {
      宽度: '0.95m',
      门禁: rng.chance(0.8) ? '已授权' : '免密'
    });
    interior.add(door.object);
  }
  interior.add(...coreMerger.build((k) => MATS[k] ?? MAT.wall));

  // 房间名牌
  for (const r of rooms) {
    const cx = (r.rect.x0 + r.rect.x1) / 2;
    const cz = r.rect.side * ((Math.abs(r.rect.z0) + Math.abs(r.rect.z1)) / 2);
    const label = makeLabel(r.name, { height: 0.75 });
    label.position.set(cx, FLOOR_TOP + 2.2, cz);
    interior.add(label);
  }

  // ---------- 工位/家具/灯具 ----------
  const furniture = new GeoMerger();
  const desks: DeskInst[] = [];
  const deskInfos: { info: AssetInfo }[] = [];
  let deskSeq = 1;
  const lightData: { id: string; x: number; z: number; on: boolean }[] = [];
  const smokeData: { id: string; status: string }[] = [];
  const smokePos: THREE.Vector3[] = [];
  let lightSeq = 1;
  let smokeSeq = 1;

  const addLightGrid = (
    x0: number,
    x1: number,
    z0: number,
    z1: number,
    isCorridor = false
  ) => {
    const zs = isCorridor ? [(z0 + z1) / 2] : [z0 + 1.4, z0 + 5.2, z0 + 9];
    for (let x = x0 + 2; x < x1 - 0.8; x += isCorridor ? 4 : 4.6) {
      for (const z of zs) {
        if (z > z1 - 0.8) continue;
        lightData.push({ id: `${b.id}-F${fid}-L${lightSeq++}`, x, z, on: true });
      }
    }
  };
  const addSmokeGrid = (
    x0: number,
    x1: number,
    z0: number,
    z1: number,
    isCorridor = false
  ) => {
    const zs = isCorridor ? [(z0 + z1) / 2] : [z0 + 2, z0 + 8];
    for (let x = x0 + 2.5; x < x1 - 1; x += 6.5) {
      for (const z of zs) {
        if (z > z1 - 1) continue;
        const id = `${b.id}-F${fid}-S${smokeSeq++}`;
        smokeData.push({ id, status: 'online' });
        smokePos.push(new THREE.Vector3(x, ceilY - 0.03, z));
      }
    }
  };

  /** 双排背靠背工位簇 */
  const addDesks = (
    x0: number,
    x1: number,
    z0: number,
    z1: number,
    roomName: string
  ) => {
    const cols = Math.floor((x1 - x0 - 1) / 1.75);
    const rowPairs = Math.floor((z1 - z0 - 1) / 2.1);
    if (cols < 1 || rowPairs < 1) return;
    const startX = x0 + (x1 - x0 - cols * 1.75) / 2 + 0.85;
    const startZ = z0 + (z1 - z0 - rowPairs * 2.1) / 2 + 1.0;
    for (let r = 0; r < rowPairs; r++) {
      for (let c = 0; c < cols; c++) {
        const x = startX + c * 1.75;
        const zP = startZ + r * 2.1;
        for (const rot of [Math.PI, 0]) {
          const z = zP + (rot === Math.PI ? -0.37 : 0.37);
          if (z < z0 + 0.5 || z > z1 - 0.5) continue;
          const seq = String(deskSeq++).padStart(3, '0');
          const id = `${b.id}-F${fid}-D${seq}`;
          desks.push({ id, x, z, rotY: rot, occupied: false });
          deskInfos.push({
            info: makeInfo('desk', id, `${fl} 工位 ${seq}`, roomName, {
              工位号: `${b.id}-${fl}-${seq}`,
              部门: roomName,
              规格: '1.4×0.7m 升降桌'
            })
          });
        }
      }
    }
  };

  const addPlant = (x: number, z: number) => {
    furniture.add(cylGeo(0.16, 0.13, 0.3, 10), m4(x, FLOOR_TOP + 0.15, z), 'planter');
    furniture.add(new THREE.SphereGeometry(0.32, 10, 8), m4(x, FLOOR_TOP + 0.62, z), 'plant');
  };
  const addSofa = (x: number, z: number, ry: number) => {
    furniture.add(boxGeo(1.8, 0.32, 0.8), m4(x, FLOOR_TOP + 0.16, z, ry), 'fabric');
    furniture.add(boxGeo(1.8, 0.42, 0.18), m4(x - Math.sin(ry) * -0.31, FLOOR_TOP + 0.55, z - Math.cos(ry) * 0.31, ry), 'fabricDark');
  };

  for (const r of rooms) {
    const { rect, type, name } = r;
    const x0 = rect.x0;
    const x1 = rect.x1;
    const z0 = Math.min(rect.z0, rect.z1);
    const z1 = Math.max(rect.z0, rect.z1);

    switch (type) {
      case 'open':
      case 'noc': {
        addDesks(x0 + 0.4, x1 - 0.4, z0 + 0.4, z1 - 0.4, name);
        addLightGrid(x0, x1, z0, z1);
        addSmokeGrid(x0, x1, z0, z1);
        if (type === 'noc') {
          for (let i = 0; i < 6; i++) {
            furniture.add(
              boxGeo(1.15, 0.7, 0.06),
              m4(x0 + 1.2 + i * 1.3, FLOOR_TOP + 2.2, rect.side * (inZ - 0.35), rect.side > 0 ? Math.PI : 0),
              'screen'
            );
          }
        }
        break;
      }
      case 'meeting': {
        const cx = (x0 + x1) / 2;
        const cz = (z0 + z1) / 2;
        furniture.add(boxGeo(2.6, 0.05, 1.2), m4(cx, FLOOR_TOP + 0.72, cz), 'woodLight');
        furniture.add(boxGeo(0.12, 0.7, 0.9), m4(cx - 1.1, FLOOR_TOP + 0.35, cz), 'dark');
        furniture.add(boxGeo(0.12, 0.7, 0.9), m4(cx + 1.1, FLOOR_TOP + 0.35, cz), 'dark');
        for (const s of [-1, 1]) {
          for (let i = 0; i < 3; i++) {
            furniture.add(boxGeo(0.46, 0.45, 0.46), m4(cx - 0.8 + i * 0.8, FLOOR_TOP + 0.24, cz + s * 0.85), 'fabricDark');
            furniture.add(boxGeo(0.46, 0.5, 0.06), m4(cx - 0.8 + i * 0.8, FLOOR_TOP + 0.6, cz + s * 1.05), 'fabricDark');
          }
        }
        furniture.add(
          boxGeo(1.7, 1.0, 0.06),
          m4(cx, FLOOR_TOP + 1.7, rect.side * (Math.abs(z1) - 0.35), rect.side > 0 ? Math.PI : 0),
          'screen'
        );
        addPlant(x0 + 0.5, z0 + 0.5);
        addLightGrid(x0, x1, z0, z1);
        addSmokeGrid(x0, x1, z0, z1);
        break;
      }
      case 'manager': {
        const cx = (x0 + x1) / 2;
        const cz = (z0 + z1) / 2;
        furniture.add(boxGeo(1.7, 0.05, 0.85), m4(cx, FLOOR_TOP + 0.74, cz - 0.6), 'wood');
        furniture.add(boxGeo(0.1, 0.72, 0.7), m4(cx - 0.75, FLOOR_TOP + 0.36, cz - 0.6), 'dark');
        furniture.add(boxGeo(0.1, 0.72, 0.7), m4(cx + 0.75, FLOOR_TOP + 0.36, cz - 0.6), 'dark');
        furniture.add(boxGeo(0.5, 0.45, 0.5), m4(cx, FLOOR_TOP + 0.24, cz + 0.15), 'fabricDark');
        addSofa(cx - 1.2, z1 - 0.8, 0);
        addPlant(x1 - 0.6, z0 + 0.6);
        furniture.add(boxGeo(1.2, 1.1, 0.4), m4(x1 - 0.9, FLOOR_TOP + 0.55, cz), 'wood');
        addLightGrid(x0, x1, z0, z1);
        addSmokeGrid(x0, x1, z0, z1);
        break;
      }
      case 'lounge': {
        const cx = (x0 + x1) / 2;
        const cz = (z0 + z1) / 2;
        addSofa(cx - 1.4, cz, 0);
        addSofa(cx + 1.4, cz, 0);
        furniture.add(boxGeo(0.9, 0.3, 0.5), m4(cx, FLOOR_TOP + 0.15, cz + 1.1), 'woodLight');
        addPlant(x0 + 0.5, z1 - 0.6);
        furniture.add(boxGeo(0.5, 1.1, 0.5), m4(x1 - 0.6, FLOOR_TOP + 0.55, z0 + 0.7), 'metal');
        addLightGrid(x0, x1, z0, z1);
        addSmokeGrid(x0, x1, z0, z1);
        break;
      }
      case 'rack': {
        const rows = Math.floor((z1 - z0 - 1.2) / 1.5);
        for (let rr = 0; rr < rows; rr++) {
          const rz = z0 + 0.9 + rr * 1.5;
          const front = rr % 2 === 0 ? 1 : -1;
          const n = Math.floor((x1 - x0 - 0.8) / 1.12);
          for (let i = 0; i < n; i++) {
            const rx = x0 + 0.6 + i * 1.12;
            rackData.push({ x: rx, z: rz, rotY: front > 0 ? 0 : Math.PI });
            for (const ly of [0.55, 1.1, 1.65]) {
              ledData.push({
                x: rx,
                z: rz + front * 0.32,
                y: ly,
                rotY: front > 0 ? 0 : Math.PI,
                c: rng.chance(0.7) ? 0x27e06c : 0x19b9d8
              });
            }
          }
        }
        furniture.add(boxGeo(1.6, 2.2, 0.8), m4(x0 + 1.0, FLOOR_TOP + 1.1, z1 - 0.7), 'white');
        furniture.add(boxGeo(1.6, 2.2, 0.8), m4(x1 - 1.0, FLOOR_TOP + 1.1, z1 - 0.7), 'white');
        addSmokeGrid(x0, x1, z0, z1);
        break;
      }
      case 'lab': {
        const rows = Math.floor((z1 - z0 - 1.2) / 2.2);
        for (let rr = 0; rr < rows; rr++) {
          const rz = z0 + 1.1 + rr * 2.2;
          const len = x1 - x0 - 1.6;
          furniture.add(boxGeo(len, 0.06, 1.2), m4((x0 + x1) / 2, FLOOR_TOP + 0.85, rz), 'white');
          furniture.add(boxGeo(0.08, 0.85, 1.0), m4(x0 + 0.9, FLOOR_TOP + 0.42, rz), 'metal');
          furniture.add(boxGeo(0.08, 0.85, 1.0), m4(x1 - 0.9, FLOOR_TOP + 0.42, rz), 'metal');
          for (let s = 0; s < Math.floor(len / 1.5); s++) {
            furniture.add(cylGeo(0.18, 0.18, 0.55, 10), m4(x0 + 1.4 + s * 1.5, FLOOR_TOP + 0.28, rz + 0.9), 'dark');
          }
        }
        furniture.add(boxGeo(0.9, 2.0, 0.7), m4(x1 - 0.7, FLOOR_TOP + 1.0, z0 + 0.6), 'metal');
        addLightGrid(x0, x1, z0, z1);
        addSmokeGrid(x0, x1, z0, z1);
        break;
      }
      case 'hall': {
        furniture.add(boxGeo(9, 0.45, 4.2), m4((x0 + x1) / 2, FLOOR_TOP + 0.22, z0 + 2.6), 'woodLight');
        furniture.add(boxGeo(6, 2.8, 0.12), m4((x0 + x1) / 2, FLOOR_TOP + 1.7, z0 + 0.6), 'screen');
        const rows = Math.floor((z1 - z0 - 6) / 1.1);
        const seats = Math.floor((x1 - x0 - 2) / 0.62);
        for (let rr = 0; rr < rows; rr++) {
          const rz = z0 + 5.4 + rr * 1.1;
          for (let s = 0; s < seats; s++) {
            const sx = x0 + 1.3 + s * 0.62;
            furniture.add(boxGeo(0.5, 0.45, 0.5), m4(sx, FLOOR_TOP + 0.23, rz), 'fabric');
            furniture.add(boxGeo(0.5, 0.5, 0.07), m4(sx, FLOOR_TOP + 0.62, rz - 0.22), 'fabricDark');
          }
        }
        addLightGrid(x0, x1, z0, z1);
        addSmokeGrid(x0, x1, z0, z1);
        break;
      }
      case 'lobby': {
        const cx = (x0 + x1) / 2;
        furniture.add(boxGeo(2.6, 1.05, 0.8), m4(cx, FLOOR_TOP + 0.52, z0 + 1.6), 'woodLight');
        for (let i = 0; i < 3; i++) {
          furniture.add(boxGeo(0.1, 0.95, 1.2), m4(cx + 2.2 + i * 0.9, FLOOR_TOP + 0.48, z1 - 2), 'metal');
        }
        addSofa(cx - 3.5, z1 - 1.4, 0);
        addSofa(cx + 3.5, z1 - 1.4, 0);
        addPlant(x0 + 0.8, z0 + 1.2);
        addPlant(x1 - 0.8, z0 + 1.2);
        addLightGrid(x0, x1, z0, z1);
        addSmokeGrid(x0, x1, z0, z1);
        break;
      }
    }
    // 每个房间一个环境传感器（装在走廊墙内侧）
    const senRot = rect.side > 0 ? Math.PI : 0;
    const sen = makeSensor(new THREE.Vector3((x0 + x1) / 2 + 0.4, FLOOR_TOP, rect.side * 1.14), senRot);
    registerAsset(sen, 'sensor', `SE-${roomSeq++}`, `${name}·环境传感器`, name, { 类型: '温湿度 / CO₂' });
    interior.add(sen.object);
  }

  // 走廊
  addLightGrid(-inX + 1, coreX0 - 0.5, -1.1, 1.1, true);
  addSmokeGrid(-inX + 1, coreX0, -1.1, 1.1, true);
  furniture.add(
    boxGeo(coreX0 + inX - 1.2, 0.021, 2.4),
    m4((-inX + coreX0) / 2, FLOOR_TOP - 0.005, 0),
    'carpet'
  );

  // ---------- 实例化网格 ----------
  const dummy = new THREE.Object3D();
  const color = new THREE.Color();
  let refreshDeskRef: ((i: number) => void) | null = null;

  if (desks.length) {
    const deskGeo = mergeGeos([
      boxGeo(1.4, 0.05, 0.7).translate(0, 0.43, 0),
      boxGeo(0.05, 0.41, 0.66).translate(-0.66, 0.21, 0),
      boxGeo(0.05, 0.41, 0.66).translate(0.66, 0.21, 0),
      boxGeo(1.3, 0.3, 0.04).translate(0, 0.35, -0.3)
    ]);
    const deskMesh = new THREE.InstancedMesh(deskGeo, MAT.woodLight, desks.length);
    const chairGeo = mergeGeos([
      boxGeo(0.46, 0.06, 0.46).translate(0, 0.42, 0),
      boxGeo(0.44, 0.48, 0.06).translate(0, 0.68, -0.2),
      boxGeo(0.06, 0.4, 0.06).translate(0, 0.2, 0),
      boxGeo(0.42, 0.04, 0.05).translate(0, 0.02, 0),
      boxGeo(0.05, 0.04, 0.42).translate(0, 0.02, 0)
    ]);
    const chairMesh = new THREE.InstancedMesh(chairGeo, MAT.fabricDark, desks.length);
    const monBodyGeo = mergeGeos([
      boxGeo(0.25, 0.02, 0.18).translate(0, 0.46, -0.22),
      boxGeo(0.04, 0.3, 0.04).translate(0, 0.6, -0.22)
    ]);
    const monBodyMesh = new THREE.InstancedMesh(monBodyGeo, MAT.dark, desks.length);
    const monScreenMesh = new THREE.InstancedMesh(
      boxGeo(0.56, 0.34, 0.025).translate(0, 0.78, -0.2),
      new THREE.MeshBasicMaterial({ color: 0xffffff }),
      desks.length
    );
    const topTints = [0xb5906c, 0xa8b4bd, 0xc9b295, 0x9aa8a0];
    desks.forEach((d, i) => {
      dummy.position.set(d.x, FLOOR_TOP, d.z);
      dummy.rotation.set(0, d.rotY, 0);
      dummy.updateMatrix();
      deskMesh.setMatrixAt(i, dummy.matrix);
      chairMesh.setMatrixAt(i, dummy.matrix);
      monBodyMesh.setMatrixAt(i, dummy.matrix);
      monScreenMesh.setMatrixAt(i, dummy.matrix);
      deskMesh.setColorAt(i, color.setHex(topTints[i % topTints.length]));
      monScreenMesh.setColorAt(i, color.setHex(0x141a22));
      deskIdxById.set(d.id, i);
    });
    deskMesh.castShadow = true;
    chairMesh.castShadow = true;
    monBodyMesh.castShadow = true;
    interior.add(deskMesh, chairMesh, monBodyMesh, monScreenMesh);
    instPicks.push({ mesh: deskMesh, resolve: (i) => desks[i]?.id ?? '' });

    function refreshDesk(i: number) {
      const d = desks[i];
      if (!d) return;
      const ox = Math.sin(d.rotY) * 0.52;
      const oz = Math.cos(d.rotY) * 0.52;
      dummy.position.set(d.x + ox, FLOOR_TOP, d.z + oz);
      dummy.rotation.set(0, d.rotY, 0);
      dummy.updateMatrix();
      chairMesh.setMatrixAt(i, dummy.matrix);
      chairMesh.instanceMatrix.needsUpdate = true;
      monScreenMesh.setColorAt(i, color.setHex(d.occupied ? 0x9fdcff : 0x141a22));
      if (monScreenMesh.instanceColor) monScreenMesh.instanceColor.needsUpdate = true;
    }
    refreshDeskRef = refreshDesk;
  }

  for (const di of deskInfos) assets.push({ info: di.info });

  // 灯具
  if (lightData.length) {
    const lightMesh = new THREE.InstancedMesh(
      boxGeo(0.6, 0.05, 0.6),
      new THREE.MeshBasicMaterial({ color: 0xffffff }),
      lightData.length
    );
    lightData.forEach((l, i) => {
      dummy.position.set(l.x, ceilY - 0.04, l.z);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      lightMesh.setMatrixAt(i, dummy.matrix);
      lightMesh.setColorAt(i, color.setHex(0xfff3d6));
      lightById.set(l.id, i);
    });
    interior.add(lightMesh);
    instPicks.push({ mesh: lightMesh, resolve: (i) => lightData[i]?.id ?? '' });
    for (const l of lightData) {
      assets.push({
        info: makeInfo('light', l.id, `${fl}-照明灯 ${l.id.split('-L')[1]}`, undefined, {
          型号: 'LED 600×600 面板灯',
          功率: '36W'
        })
      });
    }

    var lightMeshRef = lightMesh;
  }

  // 烟感
  if (smokePos.length) {
    const smokeGeo = mergeGeos([
      cylGeo(0.09, 0.1, 0.035, 14),
      new THREE.SphereGeometry(0.022, 6, 6).translate(0, -0.03, 0)
    ]);
    var smokeMeshRef = new THREE.InstancedMesh(
      smokeGeo,
      new THREE.MeshBasicMaterial({ color: 0xffffff }),
      smokePos.length
    );
    smokePos.forEach((p, i) => {
      dummy.position.copy(p);
      dummy.rotation.set(0, 0, 0);
      dummy.updateMatrix();
      smokeMeshRef.setMatrixAt(i, dummy.matrix);
      smokeMeshRef.setColorAt(i, color.setHex(0xe8f5ee));
      smokeIdxById.set(smokeData[i].id, i);
    });
    interior.add(smokeMeshRef);
    instPicks.push({ mesh: smokeMeshRef, resolve: (i) => smokeData[i]?.id ?? '' });
    for (const s of smokeData) {
      assets.push({
        info: makeInfo('smokeDetector', s.id, `${fl}-烟感 ${s.id.split('-S')[1]}`, undefined, {
          型号: 'JTY-GD-3000'
        })
      });
    }
  }

  // 机柜（数据中心）
  if (rackData.length) {
    const rackMesh = new THREE.InstancedMesh(boxGeo(1.0, 2.0, 0.62), MAT.rack, rackData.length);
    rackData.forEach((rk, i) => {
      dummy.position.set(rk.x, FLOOR_TOP + 1.0, rk.z);
      dummy.rotation.set(0, rk.rotY, 0);
      dummy.updateMatrix();
      rackMesh.setMatrixAt(i, dummy.matrix);
    });
    rackMesh.castShadow = true;
    interior.add(rackMesh);
    ledMesh = new THREE.InstancedMesh(
      boxGeo(0.9, 0.05, 0.02),
      new THREE.MeshBasicMaterial({ color: 0xffffff }),
      ledData.length
    );
    ledData.forEach((led, i) => {
      dummy.position.set(led.x, led.y, led.z);
      dummy.rotation.set(0, led.rotY, 0);
      dummy.updateMatrix();
      ledMesh!.setMatrixAt(i, dummy.matrix);
      ledMesh!.setColorAt(i, color.setHex(led.c));
    });
    interior.add(ledMesh);
  }

  // ---------- 消防与安防布置 ----------
  const extPosList = [-inX + 1.2, coreX0 - 1.5];
  if (b.w > 40) extPosList.push((-inX + coreX0) / 2);
  for (const ex of extPosList) {
    const side = ex > 0 ? -1 : 1;
    const ext = makeFireExtinguisher(new THREE.Vector3(ex, FLOOR_TOP, side * 1.05), 0);
    registerAsset(ext, 'fireExtinguisher', `FE-${extSeq++}`, `${fl}-灭火器`, undefined, {
      型号: 'MFZ/ABC4',
      压力: '正常',
      下次检验: '2027-06'
    });
    interior.add(ext.object);
  }
  const hydPosList = [-inX + 8, (-inX + coreX0) / 2, coreX0 - 6];
  for (const hx of hydPosList) {
    if (hx > coreX0 - 2) continue;
    const side = rng.chance(0.5) ? 1 : -1;
    const hyd = makeHydrant(new THREE.Vector3(hx, FLOOR_TOP, side * 1.04), side > 0 ? Math.PI : 0);
    registerAsset(hyd, 'hydrant', `HY-${hydSeq++}`, `${fl}-消火栓`, undefined, {
      型号: 'SN65W',
      水压: '0.80MPa'
    });
    interior.add(hyd.object);
    const ap = makeAlarmPoint(new THREE.Vector3(hx + 0.7, FLOOR_TOP, side * 1.1), side > 0 ? Math.PI : 0);
    registerAsset(ap, 'alarmPoint', `AP-${apSeq++}`, `${fl}-手动报警按钮`, undefined, {
      回路: `AL${rng.int(1, 8)}`
    });
    interior.add(ap.object);
  }
  const exits: [number, number, number][] = [
    [coreX0 - 0.2, 0, Math.PI / 2],
    [-inX + 0.8, 0, -Math.PI / 2]
  ];
  for (const [ex, ez, er] of exits) {
    const es = makeExitSign(new THREE.Vector3(ex, ceilY - 2.5, ez), er);
    registerAsset(es, 'exitSign', `EX-${exSeq++}`, `${fl}-疏散指示`, undefined, { 电池续航: '90min' });
    interior.add(es.object);
  }
  const esCore = makeExitSign(new THREE.Vector3(coreX0 + 1.5, ceilY - 2.5, shaftZA - 1.6), 0);
  registerAsset(esCore, 'exitSign', `EX-${exSeq++}`, `${fl}-电梯厅疏散指示`, undefined, {
    电池续航: '90min'
  });
  interior.add(esCore.object);
  const cctvList: [number, number, number][] = [
    [-inX + 0.6, 1.05, Math.PI / 2],
    [coreX0 - 0.6, -1.05, -Math.PI / 2],
    [coreX0 + 1.2, shaftZA - 1.9, 0]
  ];
  for (const [cx, cz, cr] of cctvList) {
    const cam = makeCCTV(new THREE.Vector3(cx, 0, cz), cr);
    registerAsset(cam, 'cctv', `CC-${ccSeq++}`, `${fl}-监控摄像头`, undefined, {
      分辨率: '1080P',
      在线: '是'
    });
    interior.add(cam.object);
  }

  // 应急照明点光池（floor 模式启用）
  const pool = lightData.slice(0, 6).map((l) => {
    const pl = new THREE.PointLight(0xffe9c4, 0, 11, 1.8);
    pl.position.set(l.x, ceilY - 0.4, l.z);
    interior.add(pl);
    return pl;
  });

  // ---------- 状态与动画 ----------
  function applyState(id: string, s: AssetState): void {
    const h = handleById.get(id);
    if (h) {
      h.applyState(s);
      return;
    }
    const li = lightById.get(id);
    if (li !== undefined && lightData[li]) {
      lightData[li].on = s.on ?? true;
      if (lightMeshRef) {
        lightMeshRef.setColorAt(li, color.setHex(s.on ?? true ? 0xfff3d6 : 0x2b2f36));
        if (lightMeshRef.instanceColor) lightMeshRef.instanceColor.needsUpdate = true;
      }
      return;
    }
    const di = deskIdxById.get(id);
    if (di !== undefined) {
      const d = desks[di];
      if (d) d.occupied = s.occupied ?? false;
      refreshDeskRef?.(di);
      return;
    }
    const si = smokeIdxById.get(id);
    if (si !== undefined && smokeMeshRef) {
      smokeData[si].status = s.status ?? 'online';
      smokeMeshRef.setColorAt(
        si,
        color.setHex(s.status === 'alarm' ? 0xff3222 : s.status === 'offline' ? 0x777777 : 0xe8f5ee)
      );
      if (smokeMeshRef.instanceColor) smokeMeshRef.instanceColor.needsUpdate = true;
    }
  }

  let ledTimer = 0;
  function update(dt: number, t: number, env: PropEnv): void {
    for (const h of handleById.values()) h.tick?.(dt, t, env);
    if (ledMesh) {
      ledTimer += dt;
      if (ledTimer > 0.35) {
        ledTimer = 0;
        for (let k = 0; k < 10; k++) {
          const i = Math.floor(Math.random() * ledData.length);
          const blink = Math.random();
          if (ledData[i])
            ledMesh!.setColorAt(i, color.setHex(blink < 0.5 ? 0x27e06c : blink < 0.85 ? 0x19b9d8 : 0x223322));
        }
        if (ledMesh.instanceColor) ledMesh.instanceColor.needsUpdate = true;
      }
    }
  }

  function setActive(on: boolean): void {
    interior.visible = on;
    ceiling.visible = !on; // 楼层模式隐藏吊顶，便于俯瞰
    pool.forEach((p) => (p.intensity = on ? 0.55 : 0));
  }

  return {
    group,
    interior,
    assets,
    instPicks,
    shaftDoors,
    shaftStops,
    setActive,
    applyState,
    update
  };
}
