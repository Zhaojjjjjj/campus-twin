/**
 * 楼栋组装：外观幕墙壳、楼层装配、楼层标签、爆炸视图、电梯轿厢系统。
 */
import * as THREE from 'three';
import { buildFloor, type FloorBuild } from './floor';
import { MAT, boxGeo, cylGeo } from './props';
import { makeLabel } from './labels';
import { store } from '../data/store';
import { floorLabel } from '../data/types';
import type { AssetState, ElevatorTelemetry } from '../data/types';
import type { BuildingCfg } from '../config/campus';
import { Rng, hashSeed } from '../core/rng';

export type BuildingMode = 'campus' | 'building' | 'floor';

export interface BuildingBuild {
  cfg: BuildingCfg;
  group: THREE.Group;
  floors: FloorBuild[];
  elevatorIds: string[];
  /** 外壳拾取网格 */
  pickMeshes: THREE.Mesh[];
  applyState(id: string, s: AssetState): void;
  update(dt: number, t: number, env: { alarm: boolean; night: number }): void;
  setMode(mode: BuildingMode, activeFloor?: number): void;
  setExplodeTarget(k: number): void;
}

export function buildBuilding(cfg: BuildingCfg): BuildingBuild {
  const rng = new Rng(hashSeed(cfg.id, 'bld'));
  const group = new THREE.Group();
  group.position.set(cfg.x, 0, cfg.z);

  const H = cfg.floors * cfg.floorH;
  const floors: FloorBuild[] = [];
  const pickMeshes: THREE.Mesh[] = [];
  const elevatorIds: string[] = [];

  // ---------- 外观壳 ----------
  const shell = new THREE.Group();
  group.add(shell);
  const facadeMat = new THREE.MeshStandardMaterial({
    color: cfg.kind === 'datacenter' ? 0x8fa3b5 : 0xdde3ea,
    roughness: 0.65,
    metalness: 0.15
  });
  const facade = new THREE.Mesh(boxGeo(cfg.w, H, cfg.d), facadeMat);
  facade.position.y = H / 2;
  facade.castShadow = true;
  facade.receiveShadow = true;
  facade.userData.pick = { kind: 'building', id: cfg.id };
  shell.add(facade);
  pickMeshes.push(facade);

  // 每层窗带（夜间发光）
  const winMat = new THREE.MeshPhysicalMaterial({
    color: 0x27405a,
    roughness: 0.15,
    metalness: 0.3,
    transparent: true,
    opacity: 0.55,
    emissive: new THREE.Color(0xffdf9e),
    emissiveIntensity: 0
  });
  for (let f = 0; f < cfg.floors; f++) {
    const band = new THREE.Mesh(boxGeo(cfg.w + 0.14, cfg.floorH * 0.42, cfg.d + 0.14), winMat);
    band.position.y = f * cfg.floorH + cfg.floorH * 0.62;
    shell.add(band);
  }

  // 角柱 & 屋顶
  const cornerMat = MAT.mullion;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const col = new THREE.Mesh(boxGeo(0.6, H + 0.4, 0.6), cornerMat);
      col.position.set((sx * cfg.w) / 2, (H + 0.2) / 2, (sz * cfg.d) / 2);
      col.castShadow = true;
      shell.add(col);
    }
  }
  const parapet = new THREE.Mesh(boxGeo(cfg.w + 0.5, 0.6, cfg.d + 0.5), facadeMat);
  parapet.position.y = H + 0.3;
  parapet.castShadow = true;
  shell.add(parapet);
  // 屋顶设备
  const units = cfg.kind === 'datacenter' ? 5 : 3;
  for (let i = 0; i < units; i++) {
    const u = new THREE.Mesh(
      boxGeo(rng.range(2, 4), rng.range(0.8, 1.6), rng.range(1.5, 2.5)),
      MAT.metal
    );
    u.position.set(
      rng.range(-cfg.w / 2 + 3, cfg.w / 2 - 3),
      H + 1,
      rng.range(-cfg.d / 2 + 3, cfg.d / 2 - 3)
    );
    u.castShadow = true;
    shell.add(u);
  }
  if (cfg.kind === 'office') {
    const antenna = new THREE.Mesh(cylGeo(0.06, 0.1, 6, 8), MAT.metal);
    antenna.position.set(cfg.w / 2 - 2, H + 3.4, -cfg.d / 2 + 2);
    shell.add(antenna);
  }

  // 入口（南侧）
  const canopy = new THREE.Mesh(boxGeo(cfg.w * 0.3, 0.25, 3), MAT.dark);
  canopy.position.set(0, 3.4, cfg.d / 2 + 1.4);
  canopy.castShadow = true;
  shell.add(canopy);
  for (const sx of [-1, 1]) {
    const pillar = new THREE.Mesh(cylGeo(0.09, 0.09, 3.3, 8), MAT.metal);
    pillar.position.set(sx * cfg.w * 0.14, 1.65, cfg.d / 2 + 2.6);
    shell.add(pillar);
  }
  const doorGlass = new THREE.Mesh(boxGeo(cfg.w * 0.24, 3, 0.1), MAT.glassShell);
  doorGlass.position.set(0, 1.5, cfg.d / 2 + 0.05);
  shell.add(doorGlass);
  const steps = new THREE.Mesh(boxGeo(cfg.w * 0.3, 0.18, 1.6), MAT.slab);
  steps.position.set(0, 0.09, cfg.d / 2 + 1.1);
  shell.add(steps);
  const sign = makeLabel(cfg.name, { height: 2.2, bg: 'rgba(6,20,36,0.85)' });
  sign.position.set(0, H * 0.86, cfg.d / 2 + 0.6);
  shell.add(sign);

  // ---------- 楼层 ----------
  const floorLabels: THREE.Sprite[] = [];
  for (let f = 0; f < cfg.floors; f++) {
    const fb = buildFloor(cfg, f);
    fb.group.position.y = f * cfg.floorH;
    fb.setActive(false);
    group.add(fb.group);
    floors.push(fb);
    const lbl = makeLabel(floorLabel(f), { height: 1.6, bg: 'rgba(0,90,140,0.85)' });
    lbl.position.set(cfg.w / 2 + 2.5, f * cfg.floorH + cfg.floorH / 2, 0);
    lbl.visible = false;
    group.add(lbl);
    floorLabels.push(lbl);
  }

  // ---------- 电梯资产注册 + 轿厢 ----------
  const cabs: { group: THREE.Group; id: string; tel: ElevatorTelemetry; doorK: number }[] = [];
  const floor0 = floors[0];
  floor0.shaftStops.forEach((stop, si) => {
    const id = `${cfg.id}-EL${si + 1}`;
    elevatorIds.push(id);
    store.register(
      {
        id,
        type: 'elevator',
        name: `${cfg.name.split(' ')[0]} 电梯${si + 1}`,
        buildingId: cfg.id,
        buildingName: cfg.name,
        floorIdx: 0,
        meta: {
          品牌: 'FastLift',
          载重: '1000kg',
          层站: `${cfg.floors}层${cfg.floors}站`,
          编号: id
        }
      },
      { status: 'online' }
    );
    // 轿厢
    const cab = new THREE.Group();
    const plate = new THREE.Mesh(boxGeo(1.7, 0.1, 2.0), MAT.metal);
    plate.position.y = 0.05;
    const back = new THREE.Mesh(boxGeo(1.7, 2.2, 0.08), MAT.mullion);
    back.position.set(0, 1.2, -0.96);
    const sideL = new THREE.Mesh(boxGeo(0.08, 2.2, 2.0), MAT.mullion);
    sideL.position.set(-0.81, 1.2, 0);
    const sideR = sideL.clone();
    sideR.position.x = 0.81;
    const top = new THREE.Mesh(boxGeo(1.7, 0.08, 2.0), MAT.mullion);
    top.position.y = 2.3;
    const lamp = new THREE.Mesh(boxGeo(0.8, 0.03, 1.0), new THREE.MeshBasicMaterial({ color: 0xfff2d8 }));
    lamp.position.y = 2.25;
    cab.add(plate, back, sideL, sideR, top, lamp);
    cab.position.set(stop.x, 0.3, stop.z);
    cab.userData.pick = { kind: 'asset', id };
    cab.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) o.userData.pick = { kind: 'asset', id };
    });
    group.add(cab);
    cabs.push({ group: cab, id, tel: { id, y: 0.3, floor: 1, door: 0, status: 'idle', targetFloor: 1, loadPct: 0 }, doorK: 0 });
  });

  store.onElevator((tel) => {
    const cab = cabs.find((c) => c.id === tel.id);
    if (cab) cab.tel = tel;
  });

  // ---------- 模式控制 ----------
  let mode: BuildingMode = 'campus';
  let activeFloor = -1;
  let explodeK = 0;
  let explodeTarget = 0;

  function applyVisibility(): void {
    shell.visible = mode === 'campus' || (mode === 'building' && explodeK < 0.02);
    floors.forEach((f, i) => {
      const show = mode === 'floor' ? i === activeFloor : true;
      f.group.visible = show;
      f.setActive(mode === 'floor' && i === activeFloor);
    });
    floorLabels.forEach((l, i) => {
      l.visible = mode === 'building' && explodeK > 0.05;
    });
  }
  applyVisibility();

  // ---------- 状态路由 ----------
  function applyState(id: string, s: AssetState): void {
    if (id.startsWith(`${cfg.id}-EL`)) return;
    for (const f of floors) {
      if (id.startsWith(`${cfg.id}-F`)) {
        f.applyState(id, s);
        return;
      }
    }
  }

  // ---------- 逐帧 ----------
  function update(dt: number, t: number, env: { alarm: boolean; night: number }): void {
    // 窗带夜间发光
    winMat.emissiveIntensity = env.night * (0.6 + rng.next() * 0.4) * (store.alarmActive ? 0.2 : 1);
    // 爆炸插值
    if (Math.abs(explodeK - explodeTarget) > 0.001) {
      explodeK += (explodeTarget - explodeK) * Math.min(1, dt * 4);
      floors.forEach((f, i) => {
        f.group.position.y = i * cfg.floorH + explodeK * i * 1.5;
      });
      applyVisibility();
    }
    // 电梯
    for (const c of cabs) {
      c.group.position.y += (c.tel.y - c.group.position.y) * Math.min(1, dt * 8);
      c.doorK += (c.tel.door - c.doorK) * Math.min(1, dt * 6);
      const fi = floors.findIndex((f) => f.shaftDoors.some((d) => d.pickId === c.id));
      for (const f of floors) {
        for (const d of f.shaftDoors) {
          if (d.pickId === c.id) d.setOpening(c.doorK);
        }
      }
      // floor 模式下，轿厢只在当前楼层附近可见
      c.group.visible =
        mode !== 'floor' || Math.abs((c.group.position.y - 0.3) / cfg.floorH - activeFloor) < 0.7;
      void fi;
    }
    // 只更新可见楼层的动画
    floors.forEach((f, i) => {
      if (f.group.visible) f.update(dt, t, env);
    });
  }

  function setMode(m: BuildingMode, af?: number): void {
    mode = m;
    activeFloor = af ?? -1;
    explodeTarget = m === 'building' ? explodeTarget : 0;
    applyVisibility();
  }

  function setExplodeTarget(k: number): void {
    explodeTarget = k;
  }

  return {
    cfg,
    group,
    floors,
    elevatorIds,
    pickMeshes,
    applyState,
    update,
    setMode,
    setExplodeTarget
  };
}
