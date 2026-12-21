/** 楼栋装配：建筑外观、20 层按需懒加载、展开视图、热力图层与电梯遥测动画。 */
import * as THREE from 'three';
import { buildFloor, type FloorBuild } from './floor';
import { buildFloorManifest, type FloorManifest } from './manifest';
import { buildFacade } from './facade';
import { MAT, boxGeo } from './props';
import { makeLabel } from './labels';
import { store } from '../data/store';
import { floorLabel, type AssetState, type ElevatorTelemetry } from '../data/types';
import type { BuildingCfg } from '../config/campus';
import type { HeatmapMode, HeatmapReader } from './heatmap';

export type BuildingMode = 'campus' | 'building' | 'floor';
export interface BuildingOptions {
  onFloorMaterialized?: (floorIdx: number, floor: FloorBuild) => void;
}
export interface BuildingBuild {
  cfg: BuildingCfg;
  group: THREE.Group;
  floors: FloorBuild[];
  manifests: FloorManifest[];
  elevatorIds: string[];
  pickMeshes: THREE.Mesh[];
  readonly materializedFloorCount: number;
  readonly isAnimating: boolean;
  applyState(id: string, s: AssetState): void;
  setHeatmap(mode: HeatmapMode, reader: HeatmapReader): void;
  getAssetWorldPosition(id: string): THREE.Vector3 | null;
  rebuildFloor(floorIdx: number): FloorManifest | null;
  update(dt: number, t: number, env: { alarm: boolean; night: number }): void;
  setMode(mode: BuildingMode, activeFloor?: number): void;
  setExplodeTarget(k: number): void;
  setHighlighted(on: boolean): void;
  dispose(): void;
}

export function buildBuilding(cfg: BuildingCfg, options?: BuildingOptions): BuildingBuild {
  const group = new THREE.Group();
  group.name = `building-${cfg.id}`;
  group.position.set(cfg.x, 0, cfg.z);
  const facade = buildFacade(cfg);
  group.add(facade.group);

  const manifests: FloorManifest[] = [];
  const floors: FloorBuild[] = [];
  const floorRebuilders: Array<() => FloorManifest> = [];
  const floorLabels: THREE.Sprite[] = [];
  const elevatorIds: string[] = [];
  const shaftDoorsByCab = new Map<string, Map<number, { setOpening(k: number): void }>>();
  const assetPositions = new Map<string, { floorIdx: number; x: number; y: number; z: number }>();
  let materializedCount = 0;

  const cabs: {
    object: THREE.Group;
    id: string;
    tel: ElevatorTelemetry;
    opening: number;
    lastFloor: number;
    lastOpening: number;
    left: THREE.Mesh;
    right: THREE.Mesh;
  }[] = [];

  for (let f = 0; f < cfg.floors; f++) {
    const manifest = buildFloorManifest(cfg, f);
    manifests.push(manifest);
    for (const [id, pos] of manifest.assetPositions) {
      assetPositions.set(id, { floorIdx: f, x: pos.x, y: pos.y, z: pos.z });
    }

    const wrapperGroup = new THREE.Group();
    wrapperGroup.name = `floor-${cfg.id}-${f + 1}`;
    wrapperGroup.position.y = f * cfg.floorH;
    wrapperGroup.visible = false;
    wrapperGroup.userData.interiorPlan = manifest.plan;
    wrapperGroup.userData.program = manifest.plan.title;

    let manifestAssets = manifest.assets.map(info => ({ info }));
    let real: FloorBuild | null = null;
    let pendingLabelsVisible = true;
    let pendingHighlightRoom: string | null = null;
    let pendingHeatmap: { mode: HeatmapMode; reader: HeatmapReader } | null = null;

    const installLazyPlacementGetter = () => {
      Object.defineProperty(wrapperGroup.userData, 'furniturePlacements', {
        configurable: true,
        enumerable: true,
        get() {
          return ensureMaterialized().group.userData.furniturePlacements;
        }
      });
    };

    const ensureMaterialized = (): FloorBuild => {
      if (real) return real;
      const built = buildFloor(cfg, f);
      real = built;
      materializedCount++;
      wrapperGroup.add(built.interior);
      Object.defineProperty(wrapperGroup.userData, 'furniturePlacements', {
        configurable: true,
        enumerable: true,
        writable: true,
        value: built.group.userData.furniturePlacements
      });
      for (const door of built.shaftDoors) {
        let byFloor = shaftDoorsByCab.get(door.pickId);
        if (!byFloor) { byFloor = new Map(); shaftDoorsByCab.set(door.pickId, byFloor); }
        byFloor.set(f + 1, door);
      }
      // Sync current cab opening if an elevator is currently stopped on this floor.
      for (const cab of cabs) {
        if (cab.tel.floor === f + 1 && cab.opening > 0) {
          shaftDoorsByCab.get(cab.id)?.get(f + 1)?.setOpening(cab.opening);
        }
      }
      built.setActive(false);
      // Replay latest states accumulated in store before this floor was built.
      for (const asset of built.assets) {
        const current = store.getState(asset.info.id);
        if (current) built.applyState(asset.info.id, current);
      }
      if (!pendingLabelsVisible) built.setRoomLabelsVisible(false);
      if (pendingHighlightRoom) built.setHighlightedRoom(pendingHighlightRoom);
      if (pendingHeatmap) built.setHeatmap?.(pendingHeatmap.mode, pendingHeatmap.reader);
      options?.onFloorMaterialized?.(f, built);
      return built;
    };

    installLazyPlacementGetter();
    const baseGetObjectByName = wrapperGroup.getObjectByName.bind(wrapperGroup);
    wrapperGroup.getObjectByName = (name: string) => {
      ensureMaterialized();
      return baseGetObjectByName(name);
    };
    const baseTraverse = wrapperGroup.traverse.bind(wrapperGroup);
    wrapperGroup.traverse = (callback: (object: THREE.Object3D) => unknown) => {
      ensureMaterialized();
      return baseTraverse(callback);
    };

    const lazyFloor: FloorBuild = {
      group: wrapperGroup,
      get interior() { return ensureMaterialized().interior; },
      get assets() { return real ? real.assets : manifestAssets; },
      get instPicks() { return ensureMaterialized().instPicks; },
      get pickRoots() { return ensureMaterialized().pickRoots; },
      get shaftDoors() { return ensureMaterialized().shaftDoors; },
      shaftStops: manifest.shaftStops,
      get materialized() { return real !== null; },
      setActive(on, lighting) {
        if (!on && !real) {
          pendingHighlightRoom = null;
          return;
        }
        ensureMaterialized().setActive(on, lighting);
      },
      applyState(id, state) {
        if (real) real.applyState(id, state);
      },
      setRoomLabelsVisible(visible) {
        pendingLabelsVisible = visible;
        if (real) real.setRoomLabelsVisible(visible);
      },
      setHighlightedRoom(roomId) {
        pendingHighlightRoom = roomId;
        if (real) real.setHighlightedRoom(roomId);
      },
      setHeatmap(mode, reader) {
        pendingHeatmap = mode === 'off' ? null : { mode, reader };
        if (real) real.setHeatmap?.(mode, reader);
      },
      update(dt, time, env) {
        if (real) real.update(dt, time, env);
      }
    };

    floorRebuilders.push(() => {
      const nextManifest = buildFloorManifest(cfg, f);
      manifests[f] = nextManifest;
      for (const [id, entry] of [...assetPositions.entries()]) {
        if (entry.floorIdx === f) assetPositions.delete(id);
      }
      for (const [id, pos] of nextManifest.assetPositions) {
        assetPositions.set(id, { floorIdx: f, x: pos.x, y: pos.y, z: pos.z });
      }
      manifestAssets = nextManifest.assets.map(info => ({ info }));
      if (real) {
        real.setActive(false);
        wrapperGroup.remove(real.interior);
        real = null;
        materializedCount = Math.max(0, materializedCount - 1);
      }
      pendingHighlightRoom = null;
      wrapperGroup.userData.interiorPlan = nextManifest.plan;
      wrapperGroup.userData.program = nextManifest.plan.title;
      installLazyPlacementGetter();
      const expanded = mode === 'building' && explode > 0.01;
      const shouldBeActive = expanded || (mode === 'floor' && f === activeFloor);
      wrapperGroup.visible = shouldBeActive;
      if (shouldBeActive) {
        ensureMaterialized().setActive(true, !expanded);
        lazyFloor.setRoomLabelsVisible(!expanded);
      }
      return nextManifest;
    });

    floors.push(lazyFloor);
    group.add(wrapperGroup);
    const label = makeLabel(floorLabel(f), { height: 1.4 });
    label.position.set(cfg.w / 2 + 1.8, f * cfg.floorH + 1.2, 0);
    label.visible = false;
    floorLabels.push(label);
    group.add(label);
  }

  for (const [shaft, stop] of (manifests[0]?.shaftStops ?? []).entries()) {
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
      object: cab, id, left: leftDoor, right: rightDoor, opening: 0, lastFloor: 1, lastOpening: 0,
      tel: { id, y: 0.3, floor: 1, door: 0, status: 'idle', targetFloor: 1, loadPct: 0 }
    });
  }

  const stopElevator = store.onElevator(tel => {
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
    floors.forEach((floor, i) => {
      const active = expanded || (mode === 'floor' && i === activeFloor);
      floor.group.visible = active;
      floor.setActive(active, active && !expanded);
      floor.setRoomLabelsVisible(!expanded);
      floorLabels[i].visible = expanded;
    });
  }
  visibility();

  function applyState(id: string, state: AssetState) {
    const asset = store.assets.get(id);
    if (!asset || asset.type === 'elevator') return;
    floors[asset.floorIdx]?.applyState(id, state);
  }

  function setHeatmap(heatmapMode: HeatmapMode, reader: HeatmapReader) {
    for (const floor of floors) floor.setHeatmap?.(heatmapMode, reader);
  }

  function getAssetWorldPosition(id: string): THREE.Vector3 | null {
    const cab = cabs.find(c => c.id === id);
    if (cab) {
      return new THREE.Vector3(cfg.x + cab.object.position.x, cab.object.position.y + 1.1, cfg.z + cab.object.position.z);
    }
    const local = assetPositions.get(id);
    if (!local) return null;
    const floorY = local.floorIdx * (cfg.floorH + (mode === 'building' ? explode * gap : 0));
    return new THREE.Vector3(cfg.x + local.x, floorY + local.y, cfg.z + local.z);
  }

  function checkAnimating(): boolean {
    if (Math.abs(explode - explodeTarget) > 0.001) return true;
    if (mode !== 'campus') {
      for (const cab of cabs) {
        const floorFraction = (cab.tel.y - 0.3) / cfg.floorH;
        const desiredY = cab.tel.y + (mode === 'building' ? explode * gap * floorFraction : 0);
        if (Math.abs(desiredY - cab.object.position.y) > 0.005 || Math.abs(cab.tel.door - cab.opening) > 0.005) {
          return true;
        }
      }
    }
    return false;
  }

  function update(dt: number, t: number, env: { alarm: boolean; night: number }) {
    facade.setNight(env.night);
    if (Math.abs(explode - explodeTarget) > 0.001) {
      explode += (explodeTarget - explode) * (1 - Math.exp(-dt * 5));
      if (Math.abs(explode - explodeTarget) < 0.001) explode = explodeTarget;
      floors.forEach((floor, i) => {
        floor.group.position.y = i * (cfg.floorH + explode * gap);
        floorLabels[i].position.y = floor.group.position.y + 1.2;
      });
      visibility();
    }
    for (const cab of cabs) {
      const floorFraction = (cab.tel.y - 0.3) / cfg.floorH;
      const desiredY = cab.tel.y + (mode === 'building' ? explode * gap * floorFraction : 0);
      cab.object.position.y += (desiredY - cab.object.position.y) * (1 - Math.exp(-dt * 9));
      const nextOpening = cab.opening + (cab.tel.door - cab.opening) * (1 - Math.exp(-dt * 8));
      cab.opening = Math.abs(cab.tel.door - nextOpening) < 1e-4 ? cab.tel.door : nextOpening;
      const floorChanged = cab.tel.floor !== cab.lastFloor;
      const openingChanged = Math.abs(cab.opening - cab.lastOpening) > 1e-5;
      if (floorChanged || openingChanged) {
        cab.left.position.x = -0.4 - cab.opening * 0.78;
        cab.right.position.x = 0.4 + cab.opening * 0.78;
        const doors = shaftDoorsByCab.get(cab.id);
        if (doors) {
          if (floorChanged) doors.get(cab.lastFloor)?.setOpening(0);
          doors.get(cab.tel.floor)?.setOpening(cab.opening);
        }
        cab.lastFloor = cab.tel.floor;
        cab.lastOpening = cab.opening;
      }
      cab.object.visible = (mode === 'building' && explode > 0.01) ||
        (mode === 'floor' && Math.abs(floorFraction - activeFloor) < 0.65);
    }
    for (const floor of floors) {
      if (floor.materialized && floor.group.visible && floor.interior.visible) floor.update(dt, t, env);
    }
  }

  function setMode(next: BuildingMode, floor?: number) {
    mode = next;
    activeFloor = floor ?? -1;
    if (next !== 'building') {
      explode = 0;
      explodeTarget = 0;
      floors.forEach((f, i) => { f.group.position.y = i * cfg.floorH; });
    }
    visibility();
  }

  function rebuildFloor(floorIdx: number): FloorManifest | null {
    const fn = floorRebuilders[floorIdx];
    return fn ? fn() : null;
  }

  return {
    cfg, group, floors, manifests, elevatorIds, pickMeshes: facade.pickMeshes,
    get materializedFloorCount() { return materializedCount; },
    get isAnimating() { return checkAnimating(); },
    applyState, setHeatmap, getAssetWorldPosition, rebuildFloor, update, setMode,
    setExplodeTarget(k) { explodeTarget = Math.max(0, Math.min(1, k)); },
    setHighlighted(on) { facade.setHighlighted(on); },
    dispose() {
      stopElevator();
      for (const floor of floors) floor.setActive(false);
    }
  };
}
