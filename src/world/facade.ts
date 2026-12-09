/** 参数化建筑外观：独立窗格、竖向框架、屋顶设备与各楼栋的建筑特征。 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import type { BuildingCfg } from '../config/campus';
import { importedGeometry } from './importedGeometry';
import { Rng, hashSeed } from '../core/rng';

export interface FacadeBuild {
  group: THREE.Group;
  pickMeshes: THREE.Object3D[];
  setNight(night: number): void;
  setHighlighted(on: boolean): void;
}

const material = (color: number, roughness = 0.75, metalness = 0.1) =>
  new THREE.MeshStandardMaterial({ color, roughness, metalness });

export function buildFacade(cfg: BuildingCfg): FacadeBuild {
  const group = new THREE.Group();
  group.name = `facade-${cfg.id}`;
  group.userData.pick = { kind: 'building', id: cfg.id };
  const exterior = cfg.imports?.find(model => model.floor === null);
  if (exterior) {
    const actual = importedGeometry(exterior, cfg.id);
    // Prevent a flat CAD site plan from coinciding with the campus paving.
    actual.position.y = 0.12;
    group.add(actual);
    const outline = new THREE.BoxHelper(actual, 0x40816c);
    outline.visible = false;
    group.add(outline);
    return { group, pickMeshes: actual.children, setNight(n) { group.userData.night = n; },
      setHighlighted(on) { outline.visible = on; } };
  }
  const rng = new Rng(hashSeed(cfg.id, 'architecture'));
  const height = cfg.floors * cfg.floorH;
  const stone = material(cfg.kind === 'datacenter' ? 0xcdd4d0 : 0xe8e5d9);
  const pale = material(0xf0eee3, 0.84);
  const graphite = material(0x3f514f, 0.57, 0.35);
  const metal = material(0xb4c1b9, 0.44, 0.5);
  const bronze = material(0xaf8a66, 0.55, 0.4);
  const wood = material(0xbaa27a, 0.9);
  const greenery = material(0x789666, 0.95, 0);
  const roofMat = material(0xcbd0c2, 0.95, 0);
  const frameMat = cfg.kind === 'lab' ? bronze : cfg.kind === 'datacenter' ? metal : pale;
  const boxes = new Map<THREE.Material, THREE.Matrix4[]>();
  const dummy = new THREE.Object3D();
  const pickMeshes: THREE.Mesh[] = [];

  function box(w: number, h: number, d: number, x: number, y: number, z: number, mat: THREE.Material, rz = 0, rx = 0, ry = 0) {
    dummy.position.set(x, y, z);
    dummy.rotation.set(rx, ry, rz);
    dummy.scale.set(w, h, d);
    dummy.updateMatrix();
    if (!boxes.has(mat)) boxes.set(mat, []);
    boxes.get(mat)!.push(dummy.matrix.clone());
  }

  // 体量仍严格沿用米制配置；外立面构件与原楼层空间对应。
  box(cfg.w, height, cfg.d, 0, height / 2, 0, stone);
  box(cfg.w + 0.36, 0.22, cfg.d + 0.36, 0, 0.11, 0, pale);
  box(cfg.w, 0.22, cfg.d, 0, height + 0.11, 0, roofMat);
  const entryW = cfg.kind === 'hall' ? cfg.w * 0.72 : cfg.w * 0.32;
  const entryH = Math.min(3.8, cfg.floorH - 0.35);
  const lobbyW = Math.min(entryW - 0.8, 6.4);

  const glasses = [new THREE.MeshPhysicalMaterial({
    color: 0xa6beb4,
    roughness: 0.24,
    metalness: 0.28,
    envMapIntensity: 1.15,
    clearcoat: 0.7,
    clearcoatRoughness: 0.16
  }), new THREE.MeshPhysicalMaterial({
    color: 0xa6beb4,
    roughness: 0.24,
    metalness: 0.28,
    envMapIntensity: 1.15,
    clearcoat: 0.7,
    clearcoatRoughness: 0.16,
    emissive: 0xecc58b,
    emissiveIntensity: 0
  })];
  const panes: THREE.Matrix4[][] = [[], []];
  const paneColors: THREE.Color[][] = [[], []];
  const palette = cfg.kind === 'datacenter'
    ? [0xe2ebe7, 0xe5ece9, 0xe0e9e6, 0xe4ece8]
    : [0xf1f4f0, 0xedf2ed, 0xeef3ee, 0xf0f3ef];

  function pane(w: number, h: number, d: number, x: number, y: number, z: number) {
    const lit = rng.chance(0.36) ? 1 : 0;
    dummy.position.set(x, y, z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.set(w, h, d);
    dummy.updateMatrix();
    panes[lit].push(dummy.matrix.clone());
    paneColors[lit].push(new THREE.Color(rng.pick(palette)));
  }

  function elevation(length: number, horizontal: boolean, sign: number) {
    const cols = Math.max(3, Math.floor(length / (cfg.kind === 'hall' ? 2.5 : 2.1)));
    const step = length / cols;
    for (let floor = 0; floor < cfg.floors; floor++) {
      const floorY = floor * cfg.floorH;
      const paneH = floor === 0 ? cfg.floorH - 0.7 : cfg.floorH - 0.75;
      const centerY = floorY + cfg.floorH / 2 + 0.06;
      for (let col = 0; col < cols; col++) {
        const c = -length / 2 + (col + 0.5) * step;
        // 门厅后方不叠加普通窗格；深色衬边、细框与凸出窗台形成真实厚度。
        if (floor === 0 && horizontal && sign === 1 && Math.abs(c) < lobbyW / 2 + step / 2) continue;
        const pw = step - 0.3;
        const sillY = centerY - paneH / 2;
        const face = (horizontal ? cfg.d : cfg.w) / 2;
        const detail = (w: number, h: number, depth: number, along: number, y: number, offset: number, mat: THREE.Material) => {
          if (horizontal) box(w, h, depth, along, y, sign * (face + offset), mat);
          else box(depth, h, w, sign * (face + offset), y, along, mat);
        };
        detail(pw + 0.12, paneH + 0.12, 0.08, c, centerY, 0.055, graphite);
        if (horizontal) pane(pw, paneH, 0.045, c, centerY, sign * (face + 0.105));
        else pane(0.045, paneH, pw, sign * (face + 0.105), centerY, c);
        for (const side of [-1, 1]) {
          detail(0.045, paneH + 0.08, 0.13, c + side * (pw / 2 + 0.015), centerY, 0.14, metal);
          detail(pw + 0.1, 0.045, 0.13, c, centerY + side * (paneH / 2 + 0.015), 0.14, metal);
        }
        detail(pw + 0.2, 0.075, 0.3, c, sillY - 0.065, 0.16, pale);
      }
    }
    // 竖向构件赋予建筑尺度感，不再用粗横条覆盖整层。
    for (let col = 0; col <= cols; col++) {
      const c = -length / 2 + col * step;
      const fin = cfg.kind === 'datacenter' ? 0.22 : cfg.kind === 'lab' ? 0.28 : 0.14;
      if (horizontal) box(0.13, height, fin, c, height / 2, sign * (cfg.d / 2 + 0.08), frameMat);
      else box(fin, height, 0.13, sign * (cfg.w / 2 + 0.08), height / 2, c, frameMat);
    }
    for (let f = 1; f < cfg.floors; f++) {
      if (horizontal) box(length, 0.13, 0.16, 0, f * cfg.floorH, sign * (cfg.d / 2 + 0.075), pale);
      else box(0.16, 0.13, length, sign * (cfg.w / 2 + 0.075), f * cfg.floorH, 0, pale);
    }
  }
  elevation(cfg.w, true, -1);
  elevation(cfg.w, true, 1);
  elevation(cfg.d, false, -1);
  elevation(cfg.d, false, 1);

  // 边角和顶部收边，薄而精确。
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      box(0.32, height + 0.25, 0.32, sx * cfg.w / 2, (height + 0.25) / 2, sz * cfg.d / 2, frameMat);
    }
  }
  box(cfg.w, 0.48, 0.17, 0, height + 0.32, -cfg.d / 2, pale);
  box(cfg.w, 0.48, 0.17, 0, height + 0.32, cfg.d / 2, pale);
  box(0.17, 0.48, cfg.d, -cfg.w / 2, height + 0.32, 0, pale);
  box(0.17, 0.48, cfg.d, cfg.w / 2, height + 0.32, 0, pale);

  // 门厅突出于主体；门扇、侧玻璃、门槛和雨棚各自错开，避免共面闪烁。
  const front = cfg.d / 2;
  const doorZ = front + 0.94;
  const doorW = Math.min(2.4, lobbyW * 0.55);
  const floorY = 0.25;
  const headY = entryH - 0.25;
  const glassH = headY - floorY;
  box(lobbyW + 0.22, headY, 0.12, 0, headY / 2, front + 0.1, graphite);
  box(lobbyW + 0.4, 0.26, 1.25, 0, 0.13, front + 0.59, pale);
  box(lobbyW + 0.1, 0.14, 0.95, 0, headY + 0.065, front + 0.51, metal);
  for (let s = 0; s < 2; s++) {
    box(lobbyW + 0.8 + s * 0.4, 0.08, 0.38, 0, 0.12 - s * 0.06, front + 1.4 + s * 0.34, pale);
  }
  for (const sx of [-1, 1]) {
    const sideW = (lobbyW - doorW) / 2;
    pane(sideW - 0.07, glassH - 0.08, 0.05, sx * (doorW / 2 + sideW / 2), (headY + floorY) / 2, doorZ);
    pane(0.045, glassH - 0.08, 0.8, sx * lobbyW / 2, (headY + floorY) / 2, front + 0.54);
    pane(doorW / 2 - 0.065, glassH - 0.08, 0.055, sx * doorW / 4, (headY + floorY) / 2, doorZ + 0.04);
    for (const x of [sx * lobbyW / 2, sx * doorW / 2, sx * 0.022]) {
      box(0.045, glassH + 0.04, 0.09, x, (headY + floorY) / 2, doorZ + 0.025, metal);
    }
    box(0.035, 0.52, 0.045, sx * 0.17, 1.25, doorZ + 0.18, bronze);
    for (const y of [0.99, 1.51]) box(0.035, 0.035, 0.1, sx * 0.17, y, doorZ + 0.13, bronze);
    box(0.08, glassH, 0.08, sx * lobbyW / 2, (headY + floorY) / 2, front + 0.15, metal);
    for (const y of [floorY + 0.025, headY]) box(0.06, 0.055, 0.86, sx * lobbyW / 2, y, front + 0.55, metal);
    box(0.09, entryH, 0.09, sx * entryW * 0.44, entryH / 2, front + 2.7, graphite);
    box(0.2, 0.06, 0.2, sx * entryW * 0.44, 0.03, front + 2.7, metal);
    box(0.08, 0.13, 2.9, sx * entryW * 0.44, entryH - 0.17, front + 1.5, graphite);
  }
  for (const y of [floorY + 0.025, headY]) box(lobbyW + 0.08, 0.055, 0.12, 0, y, doorZ + 0.06, metal);
  box(doorW + 0.1, 0.035, 0.22, 0, floorY + 0.03, doorZ + 0.1, metal);
  box(entryW, 0.17, 3.1, 0, entryH, front + 1.5, cfg.kind === 'hall' ? bronze : pale);
  box(entryW - 0.14, 0.045, 2.96, 0, entryH - 0.12, front + 1.5, wood);
  box(entryW + 0.04, 0.065, 0.065, 0, entryH - 0.035, front + 3.05, metal);
  for (let x = -entryW / 2 + 0.6; x < entryW / 2; x += 1.4) {
    box(0.045, 0.07, 2.8, x, entryH - 0.17, front + 1.5, metal);
  }

  if (cfg.kind === 'office') {
    // A：暖白结构带和屋顶花园。
    const spineW = cfg.w * 0.105;
    box(spineW, height - cfg.floorH, 0.4, -cfg.w * 0.27, cfg.floorH + (height - cfg.floorH) / 2, cfg.d / 2 + 0.2, pale);
    box(spineW * 0.38, height - cfg.floorH - 0.3, 0.06, -cfg.w * 0.27, cfg.floorH + (height - cfg.floorH) / 2, cfg.d / 2 + 0.43, bronze);
    roofGarden(-cfg.w * 0.18, 0, cfg.w * 0.45, cfg.d * 0.62);
    // 两列三排；纵向节距 6m 大于面板投影深度，给检修和支架留缝。
    const tilt = 0.15;
    for (let col = 0; col < 2; col++) for (let row = 0; row < 3; row++) {
      const x = cfg.w * 0.25 + (col - 0.5) * 3.2;
      const z = (row - 1) * 6;
      const y = height + 1.02;
      box(2.3, 0.12, 5.2, x, y, z, metal, 0, tilt);
      box(2.16, 0.045, 5.06, x, y + Math.cos(tilt) * 0.09, z + Math.sin(tilt) * 0.09, graphite, 0, tilt);
      for (let cell = -2; cell <= 2; cell++) {
        const dz = cell * 0.84;
        box(2.16, 0.015, 0.025, x, y + 0.12 * Math.cos(tilt) - dz * Math.sin(tilt), z + dz * Math.cos(tilt) + 0.12 * Math.sin(tilt), metal, 0, tilt);
      }
      box(0.025, 0.015, 5.06, x, y + Math.cos(tilt) * 0.12, z + Math.sin(tilt) * 0.12, metal, 0, tilt);
      for (const sx of [-1, 1]) for (const dz of [-1.9, 1.9]) {
        const supportTop = y - dz * Math.sin(tilt) - 0.06;
        box(0.4, 0.1, 0.5, x + sx * 0.82, height + 0.27, z + dz, pale);
        box(0.07, supportTop - height - 0.32, 0.07, x + sx * 0.82, (supportTop + height + 0.32) / 2, z + dz, metal);
      }
      for (const dz of [-1.9, 1.9]) box(2.15, 0.07, 0.08, x, y - dz * Math.sin(tilt) - 0.1, z + dz, metal);
    }
  } else if (cfg.kind === 'datacenter') {
    // B：设备中心的立面格栅与整齐排列的屋顶机组。
    for (let x = -cfg.w / 2 + 1; x < cfg.w / 2; x += 1.9) {
      box(0.2, height - 0.5, 0.6, x, height / 2, -cfg.d / 2 - 0.22, metal);
    }
    // 八个风机共用一个圆环实例批次；叶片、格栅与管线复用现有盒体批次。
    const fanRings = new THREE.InstancedMesh(new THREE.TorusGeometry(0.67, 0.055, 6, 24), metal, 8);
    fanRings.name = `facade-fans-${cfg.id}`;
    let fanIndex = 0;
    const machineZ = -cfg.d * 0.12;
    for (let i = 0; i < 4; i++) {
      const x = -cfg.w * 0.28 + i * cfg.w * 0.185;
      box(4.4, 0.96, 5.2, x, height + 0.8, machineZ, pale);
      box(4.1, 0.1, 5.0, x, height + 1.33, machineZ, graphite);
      for (const sx of [-1, 1]) {
        box(0.22, 0.16, 4.7, x + sx * 1.7, height + 0.3, machineZ, metal);
        box(0.065, 0.65, 4.5, x + sx * 2.22, height + 0.82, machineZ, graphite);
        for (let slat = 0; slat < 7; slat++) {
          box(0.08, 0.035, 4.5, x + sx * 2.26, height + 0.54 + slat * 0.09, machineZ, metal);
        }
      }
      for (const dz of [-1.5, 1.5]) {
        dummy.position.set(x, height + 1.46, machineZ + dz);
        dummy.rotation.set(Math.PI / 2, 0, 0);
        dummy.scale.set(1, 1, 1);
        dummy.updateMatrix();
        fanRings.setMatrixAt(fanIndex++, dummy.matrix);
        box(0.22, 0.12, 0.22, x, height + 1.46, machineZ + dz, metal);
        for (let blade = 0; blade < 4; blade++) {
          box(0.95, 0.035, 0.13, x, height + 1.42, machineZ + dz, metal, 0, 0, blade * Math.PI / 4);
        }
        for (const offset of [-0.36, 0, 0.36]) {
          const chord = 2 * Math.sqrt(0.62 ** 2 - offset ** 2);
          box(chord, 0.025, 0.025, x, height + 1.51, machineZ + dz + offset, metal);
          box(0.025, 0.025, chord, x + offset, height + 1.51, machineZ + dz, metal);
        }
      }
      // 从机组前侧落下，再接入屋面总管，避免穿过机壳。
      box(0.14, 0.6, 0.14, x, height + 0.65, machineZ + 2.85, metal);
      box(0.14, 0.14, 0.4, x, height + 0.9, machineZ + 2.67, metal);
      const run = cfg.d * 0.3 - machineZ - 2.85;
      box(0.14, 0.14, run, x, height + 0.36, machineZ + 2.85 + run / 2, metal);
    }
    fanRings.castShadow = true;
    fanRings.receiveShadow = true;
    fanRings.computeBoundingSphere();
    group.add(fanRings);
    pickMeshes.push(fanRings);
    box(cfg.w * 0.75, 0.32, 3.8, 0, height + 0.4, cfg.d * 0.3, metal);
    for (let x = -cfg.w * 0.34; x < cfg.w * 0.36; x += 2.8) {
      box(0.055, 0.035, 3.8, x, height + 0.58, cfg.d * 0.3, graphite);
    }
  } else if (cfg.kind === 'lab') {
    // C：铜色竖向遮阳、局部露台和屋顶凉棚。
    for (const f of [1, 3, 5].filter(f => f < cfg.floors)) {
      const y = f * cfg.floorH;
      const terraceW = cfg.w * 0.46;
      const terraceX = cfg.w * 0.24;
      box(terraceW, 0.16, 1.2, terraceX, y + 0.12, front + 0.45, pale);
      box(terraceW, 0.045, 0.055, terraceX, y + 1.25, front + 1.0, bronze);
      box(terraceW, 0.04, 0.045, terraceX, y + 0.32, front + 1.0, metal);
      const posts = Math.ceil(terraceW / 1.5);
      for (let p = 0; p <= posts; p++) {
        box(0.035, 1.03, 0.035, terraceX - terraceW / 2 + p * terraceW / posts, y + 0.735, front + 1.0, bronze);
      }
      for (const sx of [-1, 1]) {
        const edgeX = terraceX + sx * (terraceW / 2 - 0.04);
        box(0.045, 0.045, 0.95, edgeX, y + 1.25, front + 0.55, bronze);
        box(0.08, 0.08, 1.0, edgeX, y - 0.17, front + 0.33, metal, 0, -0.55);
        const planterX = terraceX + sx * terraceW * 0.33;
        box(1.8, 0.32, 0.42, planterX, y + 0.36, front + 0.73, pale);
        box(1.65, 0.22, 0.31, planterX, y + 0.57, front + 0.73, greenery);
      }
    }
    roofGarden(0, 0, cfg.w * 0.75, cfg.d * 0.68);
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      box(0.15, 1.98, 0.15, sx * 3.1, height + 1.32, sz * 2.1, bronze);
      box(0.28, 0.08, 0.28, sx * 3.1, height + 0.37, sz * 2.1, metal);
    }
    for (const sz of [-1, 1]) box(6.5, 0.16, 0.14, 0, height + 2.32, sz * 2.1, bronze);
    for (let x = -3.2; x <= 3.2; x += 0.65) box(0.18, 0.12, 4.8, x, height + 2.46, 0, wood);
  } else {
    // D：低层会议中心，折板屋顶与柱廊形成独立识别度。
    const bays = 6;
    const bay = cfg.w / bays;
    for (let i = 0; i < bays; i++) {
      const x = -cfg.w / 2 + (i + 0.5) * bay;
      const angle = i % 2 ? 0.07 : -0.07;
      box(bay + 0.02, 0.22, cfg.d + 1.0, x, height + 0.68, 0, pale, angle);
      // 前后封边跟随折板坡度；谷部以金属槽收水，避免悬浮横条穿屋面。
      for (const sz of [-1, 1]) box(bay + 0.02, 0.17, 0.075, x, height + 0.7, sz * (cfg.d / 2 + 0.52), metal, angle);
      if (i % 2 === 0) box(0.18, 0.065, cfg.d + 1.0, x + bay / 2, height + 0.68 - bay / 2 * Math.sin(0.07) + 0.14, 0, metal);
    }
    for (const sx of [-1, 1]) box(0.1, 0.19, cfg.d + 1.05, sx * cfg.w / 2, height + 0.68 + bay / 2 * Math.sin(0.07), 0, metal);
    for (let x = -entryW / 2; x <= entryW / 2 + 0.1; x += 3.5) {
      // 入口双扇门前保留通行净宽。
      if (Math.abs(x) < doorW / 2 + 0.4) continue;
      box(0.18, entryH - 0.1, 0.18, x, (entryH - 0.1) / 2, front + 2.6, bronze);
    }
  }

  function roofGarden(x: number, z: number, w: number, d: number) {
    // 石材底盘与十字步道；种植带分区，中央给凉棚和检修留出净空。
    box(w, 0.12, d, x, height + 0.27, z, pale);
    box(w + 0.18, 0.35, 0.15, x, height + 0.41, z - d / 2, pale);
    box(w + 0.18, 0.35, 0.15, x, height + 0.41, z + d / 2, pale);
    box(0.15, 0.35, d, x - w / 2, height + 0.41, z, pale);
    box(0.15, 0.35, d, x + w / 2, height + 0.41, z, pale);
    const bedW = w / 2 - 1.65;
    const bedD = d * 0.23;
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      const bx = x + sx * (w / 4 + 0.4);
      const bz = z + sz * d * 0.32;
      box(bedW, 0.28, bedD, bx, height + 0.47, bz, pale);
      box(bedW - 0.18, 0.06, bedD - 0.18, bx, height + 0.62, bz, wood);
      box(bedW - 0.3, 0.08, bedD - 0.3, bx, height + 0.68, bz, greenery);
      for (let shrub = 0; shrub < 3; shrub++) {
        const px = bx + (shrub - 1) * bedW * 0.28;
        const pz = bz + (shrub % 2 ? 0.22 : -0.22);
        box(0.8, 0.42, 0.75, px, height + 0.91, pz, greenery, 0, 0, shrub * 0.27);
        box(0.56, 0.22, 0.58, px + 0.1, height + 1.18, pz, greenery, 0, 0, -0.2);
      }
    }
    for (let joint = -w / 2 + 1.4; joint < w / 2 - 0.3; joint += 1.6) {
      box(0.018, 0.012, d * 0.36 - 0.3, x + joint, height + 0.337, z, roofMat);
    }
    for (let joint = -d / 2 + 1; joint < d / 2 - 0.3; joint += 1.4) {
      box(2.35, 0.012, 0.018, x, height + 0.337, z + joint, roofMat);
    }
  }

  // 所有规则重复件以实例化绘制；每栋建筑仅增加少量 draw calls。
  const unitBox = new THREE.BoxGeometry(1, 1, 1);
  let batchN = 0;
  for (const [mat, transforms] of boxes) {
    const mesh = new THREE.InstancedMesh(unitBox, mat, transforms.length);
    mesh.name = `facade-structure-${cfg.id}-${batchN++}`;
    transforms.forEach((m, i) => mesh.setMatrixAt(i, m));
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    group.add(mesh);
    pickMeshes.push(mesh);
  }
  panes.forEach((transforms, batch) => {
    if (!transforms.length) return;
    const mesh = new THREE.InstancedMesh(unitBox, glasses[batch], transforms.length);
    mesh.name = `facade-window-${cfg.id}-${batch}`;
    transforms.forEach((m, i) => {
      mesh.setMatrixAt(i, m);
      // 材质与每个窗格的明暗共同形成克制的玻璃层次。
      mesh.setColorAt(i, paneColors[batch][i]);
    });
    mesh.receiveShadow = true;
    mesh.computeBoundingSphere();
    group.add(mesh);
    pickMeshes.push(mesh);
  });

  // 名称是可点击的屏幕空间标签，3D 仅保留入口字母标牌。
  const board = new THREE.Mesh(new RoundedBoxGeometry(1.6, 1.6, 0.08, 2, 0.09), pale);
  board.position.set(-entryW * 0.58, 1.8, cfg.d / 2 + 0.24);
  group.add(board);
  const letter = document.createElement('canvas');
  letter.width = letter.height = 128;
  const ctx = letter.getContext('2d')!;
  ctx.fillStyle = '#eef0e7';
  ctx.fillRect(0, 0, 128, 128);
  ctx.font = '600 90px "Helvetica Neue", sans-serif';
  ctx.fillStyle = '#3b5b4a';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(cfg.id, 64, 68);
  const letterTexture = new THREE.CanvasTexture(letter);
  letterTexture.colorSpace = THREE.SRGBColorSpace;
  const letterMesh = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 1.3), new THREE.MeshBasicMaterial({ map: letterTexture, toneMapped: false }));
  letterMesh.position.copy(board.position).add(new THREE.Vector3(0, 0, 0.05));
  group.add(letterMesh);

  const outline = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints([
    new THREE.Vector3(-cfg.w / 2 - 0.7, 0.25, -cfg.d / 2 - 0.7),
    new THREE.Vector3(cfg.w / 2 + 0.7, 0.25, -cfg.d / 2 - 0.7),
    new THREE.Vector3(cfg.w / 2 + 0.7, 0.25, cfg.d / 2 + 0.7),
    new THREE.Vector3(-cfg.w / 2 - 0.7, 0.25, cfg.d / 2 + 0.7)
  ]), new THREE.LineBasicMaterial({ color: 0x4a7359, transparent: true, opacity: 0.85 }));
  outline.visible = false;
  group.add(outline);

  return {
    group,
    pickMeshes,
    setNight(night) {
      glasses[1].emissiveIntensity = night * 0.62;
      group.userData.night = night;
    },
    setHighlighted(on) {
      outline.visible = on;
    }
  };
}
