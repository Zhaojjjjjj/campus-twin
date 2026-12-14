/** 楼栋装配：建筑外观、楼层剖面、展开视图与电梯遥测动画。 */
import * as THREE from 'three';
import { createInteriorPlan, elevatorStops } from './interior-plan';
import { buildFloor, type FloorBuild } from './floor';
import { buildFacade } from './facade';
import { MAT, boxGeo } from './props';
import { makeLabel } from './labels';
import { store } from '../data/store';
import { floorLabel, type AssetFreshness, type AssetState, type ElevatorTelemetry } from '../data/types';
import type { BuildingCfg } from '../config/campus';

export type BuildingMode = 'campus' | 'building' | 'floor';
export interface BuildingBuild {
  cfg: BuildingCfg;
  group: THREE.Group;
  floors: (FloorBuild | undefined)[];
  loadFloor(index: number): FloorBuild;
  elevatorIds: string[];
  pickMeshes: THREE.Object3D[];
  applyState(id: string, s: AssetState): void;
  applyFreshness(id: string, freshness: AssetFreshness): void;
  setStatusLayer(enabled: boolean, exceptionsOnly: boolean): void;
  update(dt: number, t: number, env: { alarm: boolean; night: number }): void;
  setMode(mode: BuildingMode, activeFloor?: number): void;
  setExplodeTarget(k: number): void;
  setHighlighted(on: boolean): void;
}

export function buildBuilding(
  cfg: BuildingCfg,
  onLoad: (floor: FloorBuild) => void,
  onEvict?: (floor: FloorBuild) => void
): BuildingBuild {
  const group = new THREE.Group();
  group.name = `building-${cfg.id}`;
  group.position.set(cfg.x, 0, cfg.z);
  const facade = buildFacade(cfg);
  group.add(facade.group);
  const floors: (FloorBuild | undefined)[] = new Array(cfg.floors);
  const loadedOrder: number[] = [];
  const floorCacheLimit = 2;
  let statusEnabled = false, exceptionsOnly = false;
  const floorLabels: THREE.Sprite[] = [];
  const elevatorIds: string[] = [];
  function loadFloor(f: number) {
    if (floors[f]) return floors[f];
    const floor = buildFloor(cfg, f);
    floor.group.name = 'floor-' + cfg.id + '-' + (f + 1);
    floor.group.position.y = f * cfg.floorH;
    floor.group.visible = false;
    floor.setActive(false);
    floors[f] = floor;
    const prior = loadedOrder.indexOf(f);
    if (prior >= 0) loadedOrder.splice(prior, 1);
    loadedOrder.push(f);
    group.add(floor.group);
    onLoad(floor);
    floor.setStatusLayer(statusEnabled, exceptionsOnly);
    trimFloorCache();
    return floor;
  }
  function trimFloorCache() {
    if (mode === 'building' && explode > 0.01) return;
    for (let index = 0; index < loadedOrder.length && loadedOrder.length > floorCacheLimit;) {
      const candidate = loadedOrder[index];
      if ((mode === 'floor' && candidate === activeFloor) || candidate === activeFloor) {
        index++;
        continue;
      }
      const evicted = floors[candidate];
      if (evicted) {
        onEvict?.(evicted);
        group.remove(evicted.group);
        evicted.dispose();
        floors[candidate] = undefined;
      }
      loadedOrder.splice(index, 1);
    }
  }
  for (let f = 0; f < cfg.floors; f++) {
    const label = makeLabel(floorLabel(f), { height: 1.4 });
    label.position.set(cfg.w / 2 + 1.8, f * cfg.floorH + 1.2, 0);
    label.visible = false;
    floorLabels.push(label);
    group.add(label);
  }

  const cabs: {
    object: THREE.Group;
    id: string;
    tel: ElevatorTelemetry;
    opening: number;
    left: THREE.Mesh;
    right: THREE.Mesh;
  }[] = [];
  for (const [shaft, stop] of elevatorStops(cfg,createInteriorPlan(cfg,0).coreX).entries()) {
    const id = `${cfg.id}-EL${shaft + 1}`;
    elevatorIds.push(id);
    store.register({
      id, type: 'elevator', name: `${cfg.id}座 电梯${shaft + 1}`,
      buildingId: cfg.id, buildingName: cfg.name, floorIdx: 0,
      meta: { 品牌: 'FastLift', 载重: '1000kg', 层站: `${cfg.floors}层${cfg.floors}站`, 编号: id, floorH: cfg.floorH, floors: cfg.floors }
    });
    const cab = new THREE.Group();
    cab.name = `elevator-cab-${id}`;
    cab.userData.pick = { kind: 'asset', id };
    const plate = new THREE.Mesh(boxGeo(1.7, 0.1, 2.0), MAT.metal);
    plate.position.y = 0.05;
    const back = new THREE.Mesh(boxGeo(1.7, 2.2, 0.08), MAT.metal);
    back.position.set(0, 1.2, -0.96);
    const leftWall = new THREE.Mesh(boxGeo(0.08, 2.2, 2.0), MAT.metal);
    leftWall.position.set(-0.81, 1.2, 0);
    const rightWall = leftWall.clone();
    rightWall.position.x = 0.81;
    const leftDoor = new THREE.Mesh(boxGeo(0.8, 2.15, 0.04), MAT.metal);
    leftDoor.position.set(-0.4, 1.16, 0.98);
    const rightDoor = leftDoor.clone();
    rightDoor.position.x = 0.4;
    cab.add(plate, back, leftWall, rightWall, leftDoor, rightDoor);
    cab.position.set(stop.x, 0.3, stop.z);
    cab.rotation.y = -Math.PI / 2;
    group.add(cab);
    cabs.push({
      object: cab, id, left: leftDoor, right: rightDoor, opening: 0,
      tel: { id, y: 0.3, floor: 1, door: 0, status: 'idle', targetFloor: 1, loadPct: 0 }
    });
  }
  store.onElevator(tel => {
    const cab = cabs.find(c => c.id === tel.id);
    if (cab) cab.tel = tel;
  });

  let mode: BuildingMode = 'campus';
  let activeFloor = -1;
  let explode = 0;
  let explodeTarget = 0;
  const gap = cfg.floorH;

  let visibilityKey = '';
  function visibility() {
    const expanded = mode === 'building' && explode > 0.01;
    const key = `${mode}:${activeFloor}:${expanded}`;
    if (key === visibilityKey) return;
    visibilityKey = key;
    facade.group.visible = mode !== 'floor' && !expanded;
    if (expanded) for (let f = 0; f < cfg.floors; f++) loadFloor(f);
    else if (mode === 'floor' && activeFloor >= 0) loadFloor(activeFloor);
    floors.forEach((floor, i) => {
      if (!floor) return;
      floor.group.position.y = i * (cfg.floorH + explode * gap);
      const active = expanded || (mode === 'floor' && i === activeFloor);
      floor.group.visible = active;
      floor.setActive(active, active && !expanded);
      floor.setRoomLabelsVisible(!expanded);
      floorLabels[i].visible = expanded;
    });
    if (!expanded) trimFloorCache();
  }
  visibility();

  function applyState(id: string, state: AssetState) {
    const asset = store.assets.get(id);
    if (!asset || asset.type === 'elevator') return;
    floors[asset.floorIdx]?.applyState(id, state);
  }

  function applyFreshness(id: string, freshness: AssetFreshness) {
    const asset = store.assets.get(id);
    if (!asset || asset.type === 'elevator') return;
    floors[asset.floorIdx]?.applyFreshness(id, freshness);
  }

  function setStatusLayer(enabled: boolean, onlyExceptions: boolean) {
    statusEnabled = enabled;
    exceptionsOnly = onlyExceptions;
    floors.forEach(floor => floor?.setStatusLayer(enabled, onlyExceptions));
  }

  function update(dt: number, t: number, env: { alarm: boolean; night: number }) {
    facade.setNight(env.night);
    if (Math.abs(explode - explodeTarget) > 0.001) {
      explode += (explodeTarget - explode) * (1 - Math.exp(-dt * 5));
      if (Math.abs(explode - explodeTarget) < 0.001) explode = explodeTarget;
      floors.forEach((floor, i) => {
        if (!floor) return;
        floor.group.position.y = i * (cfg.floorH + explode * gap);
        floorLabels[i].position.y = floor.group.position.y + 1.2;
      });
      visibility();
    }
    for (const cab of cabs) {
      const floorFraction = (cab.tel.y - 0.3) / cfg.floorH;
      const desiredY = cab.tel.y + (mode === 'building' ? explode * gap * floorFraction : 0);
      cab.object.position.y += (desiredY - cab.object.position.y) * (1 - Math.exp(-dt * 9));
      cab.opening += (cab.tel.door - cab.opening) * (1 - Math.exp(-dt * 8));
      cab.left.position.x = -0.4 - cab.opening * 0.78;
      cab.right.position.x = 0.4 + cab.opening * 0.78;
      floors.forEach((floor, i) => {
        if (!floor) return;
        for (const door of floor.shaftDoors) {
          if (door.pickId === cab.id) door.setOpening(cab.tel.floor === i + 1 ? cab.opening : 0);
        }
      });
      cab.object.visible = (mode === 'building' && explode > 0.01) ||
        (mode === 'floor' && Math.abs(floorFraction - activeFloor) < 0.65);
    }
    floors.forEach(floor => {
      if (!floor) return;
      if (floor.group.visible && floor.interior.visible) floor.update(dt, t, env);
    });
  }

  function setMode(next: BuildingMode, floor?: number) {
    mode = next;
    activeFloor = floor ?? -1;
    if (next !== 'building') {
      explode = 0;
      explodeTarget = 0;
      floors.forEach((floor, i) => { if (floor) floor.group.position.y = i * cfg.floorH; });
    }
    visibility();
    trimFloorCache();
  }

  return {
    cfg, group, floors, loadFloor, elevatorIds, pickMeshes: facade.pickMeshes,
    applyState, applyFreshness, setStatusLayer, update, setMode,
    setExplodeTarget(k) { explodeTarget = Math.max(0, Math.min(1, k)); },
    setHighlighted(on) { facade.setHighlighted(on); }
  };
}
