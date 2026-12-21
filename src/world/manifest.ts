/** Pure-data spatial & asset manifest: generates all rooms, elevator shafts and 2,117 AssetInfo entries with zero 3D geometry or textures. */
import type { BuildingCfg, CampusCfg } from '../config/campus';
import type { AssetInfo } from '../data/types';
import { createInteriorPlan, type InteriorPlan, type PlannedRoom } from './interior-plan';
import { planRoomWorkstations } from './interior-furniture';

export interface ShaftStop {
  x: number;
  z: number;
}

export interface FloorManifest {
  plan: InteriorPlan;
  assets: AssetInfo[];
  shaftStops: ShaftStop[];
  /** Approximate world-relative local center (x, y, z) for each asset ID (used before 3D floor is materialized). */
  assetPositions: Map<string, { x: number; y: number; z: number }>;
}

export interface BuildingManifest {
  cfg: BuildingCfg;
  floors: FloorManifest[];
  elevators: AssetInfo[];
}

export interface CampusManifest {
  campus: CampusCfg;
  buildings: BuildingManifest[];
  totalAssets: number;
  totalRooms: number;
}

const TOP = 0.3;

export function buildFloorManifest(b: BuildingCfg, floorIdx: number): FloorManifest {
  const plan = createInteriorPlan(b, floorIdx);
  const prefix = plan.id;
  const fid = floorIdx + 1;
  const ceilY = b.floorH - 0.25;
  const assets: AssetInfo[] = [];
  const assetPositions = new Map<string, { x: number; y: number; z: number }>();

  const makeInfo = (
    type: AssetInfo['type'],
    id: string,
    name: string,
    room?: PlannedRoom,
    meta: AssetInfo['meta'] = {}
  ): AssetInfo => ({
    id,
    type,
    name,
    buildingId: b.id,
    buildingName: b.name,
    floorIdx,
    roomId: room?.id,
    roomName: room?.title,
    meta: { 楼层用途: plan.title, ...meta }
  });

  const push = (info: AssetInfo, x: number, y: number, z: number) => {
    assets.push(info);
    assetPositions.set(info.id, { x, y, z });
  };

  // 1. Doors (matches buildInteriorArchitecture order: room doors, DR-WC, DR-S)
  const inX = b.w / 2 - 0.3;
  const inZ = b.d / 2 - 0.3;
  const coreX = plan.coreX;
  const wc0 = -inZ + 0.25;
  const wc1 = wc0 + 3.3;
  const stair1 = -1.4;
  const doorStairZ = stair1 - 0.8;

  plan.rooms.forEach((r, i) => {
    push(
      makeInfo('door', `${prefix}-DR${i + 1}`, `${fid}F-${r.title}·门`, r, { 宽度: `${r.door.width}m`, 门禁: '模拟授权' }),
      r.door.x, TOP + 1.0, r.door.z
    );
  });
  push(
    makeInfo('door', `${prefix}-DR-WC`, `${fid}F-卫生间门`, undefined, { 宽度: '1.05m', 门禁: '模拟授权' }),
    coreX, TOP + 1.0, (wc0 + wc1) / 2
  );
  push(
    makeInfo('door', `${prefix}-DR-S`, `${fid}F-楼梯间防火门`, undefined, { 宽度: '1.05m', 门禁: '模拟授权' }),
    coreX, TOP + 1.0, doorStairZ
  );

  // 2. Room workstations, light/smoke grid & environmental sensors (matches buildFloor loop)
  let deskCount = 0;
  const lightData: { id: string; x: number; z: number; room?: PlannedRoom }[] = [];
  const smokeData: { id: string; x: number; z: number; room?: PlannedRoom }[] = [];

  for (let roomIdx = 0; roomIdx < plan.rooms.length; roomIdx++) {
    const room = plan.rooms[roomIdx];
    const workstations = planRoomWorkstations(room);
    for (const p of workstations) {
      deskCount++;
      const id = `${prefix}-D${String(deskCount).padStart(3, '0')}`;
      push(
        makeInfo('desk', id, `${room.title}·工位${deskCount}`, room, { 规格: '1.4×0.72m', 工位号: id }),
        p.x, TOP + 0.8, p.z
      );
    }

    const w = room.x1 - room.x0;
    const d = room.z1 - room.z0;
    const nx = Math.max(1, Math.round(w / 4.0));
    const nz = Math.max(1, Math.round(d / 4.0));
    for (let ix = 0; ix < nx; ix++) {
      for (let iz = 0; iz < nz; iz++) {
        lightData.push({
          id: `${prefix}-L${lightData.length + 1}`,
          x: room.x0 + (ix + 0.5) * w / nx,
          z: room.z0 + (iz + 0.5) * d / nz,
          room
        });
      }
    }
    const sx = Math.max(1, Math.round(w / 6.0));
    const sz = Math.max(1, Math.round(d / 6.0));
    for (let ix = 0; ix < sx; ix++) {
      for (let iz = 0; iz < sz; iz++) {
        smokeData.push({
          id: `${prefix}-S${smokeData.length + 1}`,
          x: room.x0 + (ix + 0.5) * w / sx + 0.25,
          z: room.z0 + (iz + 0.5) * d / sz + 0.15,
          room
        });
      }
    }

    const side = room.door.side;
    const sxPos = room.door.x + (side === 'east' ? -0.1 : side === 'west' ? 0.1 : 0.75);
    const szPos = room.door.z + (side === 'south' ? -0.08 : side === 'north' ? 0.08 : 0.75);
    push(
      makeInfo('sensor', `${prefix}-SE-${roomIdx + 1}`, `${room.title}·环境传感器`, room, { 类型: '温湿度 / CO₂' }),
      sxPos, TOP + 1.4, szPos
    );
  }

  // 3. Corridor lights
  for (const corridor of plan.corridors) {
    const length = corridor.x1 - corridor.x0;
    const depth = corridor.z1 - corridor.z0;
    const n = Math.max(1, Math.round(Math.max(length, depth) / 4));
    for (let i = 0; i < n; i++) {
      const x = length > depth ? corridor.x0 + (i + 0.5) * length / n : (corridor.x0 + corridor.x1) / 2;
      const z = length > depth ? (corridor.z0 + corridor.z1) / 2 : corridor.z0 + (i + 0.5) * depth / n;
      if (!lightData.some(p => Math.hypot(p.x - x, p.z - z) < 1)) {
        lightData.push({ id: `${prefix}-L${lightData.length + 1}`, x, z });
      }
    }
  }

  lightData.forEach((p, i) => {
    push(
      makeInfo('light', p.id, `${fid}F-照明灯 ${i + 1}`, p.room, { 型号: 'LED 600×600 面板灯', 功率: '36W' }),
      p.x, ceilY - 0.115, p.z
    );
  });
  smokeData.forEach((p, i) => {
    push(
      makeInfo('smokeDetector', p.id, `${fid}F-烟感 ${i + 1}`, p.room, { 型号: '光电烟感（模拟）' }),
      p.x, ceilY - 0.13, p.z
    );
  });

  // 4. Fire equipment sites
  const fireSites = plan.rooms
    .filter(r => r.door.side === 'north' || r.door.side === 'south')
    .map(r => ({ x: r.x0 + 0.65, z: r.door.z, side: r.door.side, room: r }))
    .slice(0, 3);
  fireSites.forEach((p, i) => {
    const intoCorridor = p.side === 'south' ? 1 : -1;
    push(
      makeInfo('hydrant', `${prefix}-HY-${i + 1}`, `${fid}F-消火栓`, p.room, { 型号: 'SN65W', 水压: '0.80MPa（模拟）' }),
      p.x, TOP + 0.9, p.z + intoCorridor * 0.12
    );
    push(
      makeInfo('alarmPoint', `${prefix}-AP-${i + 1}`, `${fid}F-手动报警按钮`, p.room, { 回路: `AL${i + 1}` }),
      p.x + 0.6, TOP + 1.3, p.z + intoCorridor * 0.14
    );
    push(
      makeInfo('fireExtinguisher', `${prefix}-FE-${i + 1}`, `${fid}F-灭火器`, p.room, { 型号: 'MFZ/ABC4', 压力: '正常（模拟）' }),
      p.x - 0.4, TOP + 0.4, p.z + intoCorridor * 0.23
    );
  });

  // 5. Exit signs and CCTVs
  for (const [i, x] of [-inX + 0.6, plan.coreX - 0.6].entries()) {
    push(
      makeInfo('exitSign', `${prefix}-EX-${i + 1}`, `${fid}F-疏散指示`, undefined, { 电池续航: '90min（示例）' }),
      x, ceilY - 2.45, plan.spine
    );
    push(
      makeInfo('cctv', `${prefix}-CC-${i + 1}`, `${fid}F-走廊摄像头`, undefined, {}),
      x, Math.max(0, ceilY - 3.15), plan.spine + 0.9
    );
  }
  push(
    makeInfo('exitSign', `${prefix}-EX-3`, `${fid}F-电梯厅疏散指示`, undefined, { 电池续航: '90min（示例）' }),
    plan.coreX + 1.5, ceilY - 2.45, 0.3
  );
  push(
    makeInfo('cctv', `${prefix}-CC-3`, `${fid}F-电梯厅摄像头`, undefined, {}),
    plan.coreX + 1.2, Math.max(0, ceilY - 3.15), 0.6
  );

  // 6. Elevator shaft stops (matches buildInteriorArchitecture)
  const shaftStops: ShaftStop[] = [b.d * 0.16, b.d * 0.16 + 2.7].map(z => ({ x: coreX + 3.2 + 1.5, z }));

  return { plan, assets, shaftStops, assetPositions };
}

export function buildBuildingManifest(cfg: BuildingCfg): BuildingManifest {
  const floors: FloorManifest[] = [];
  for (let f = 0; f < cfg.floors; f++) {
    floors.push(buildFloorManifest(cfg, f));
  }
  const stops = floors[0]?.shaftStops ?? [];
  const elevators: AssetInfo[] = stops.map((_stop, shaft) => {
    const id = `${cfg.id}-EL${shaft + 1}`;
    return {
      id,
      type: 'elevator',
      name: `${cfg.id}座 电梯${shaft + 1}`,
      buildingId: cfg.id,
      buildingName: cfg.name,
      floorIdx: 0,
      meta: { 品牌: 'FastLift', 载重: '1000kg', 层站: `${cfg.floors}层${cfg.floors}站`, 编号: id, floorH: cfg.floorH, floors: cfg.floors }
    };
  });
  return { cfg, floors, elevators };
}

export function buildCampusManifest(campus: CampusCfg): CampusManifest {
  const buildings = campus.buildings.map(buildBuildingManifest);
  let totalAssets = 0;
  let totalRooms = 0;
  for (const b of buildings) {
    totalAssets += b.elevators.length;
    for (const f of b.floors) {
      totalAssets += f.assets.length;
      totalRooms += f.plan.rooms.length;
    }
  }
  return { campus, buildings, totalAssets, totalRooms };
}
