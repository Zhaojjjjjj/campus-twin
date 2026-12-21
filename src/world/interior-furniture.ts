/** Detailed, metre-scale room furniture. Device desks/racks are supplied by floor.ts. */
import * as THREE from 'three';
import { MAT } from './props';
import type { InteriorPalette, PlannedRoom } from './interior-plan';
import { RoomContext } from './furniture/context';
import { materials, type FurniturePlacement, type RackPlacement, type Workstation } from './furniture/kit';
import { addPlant, cabinet } from './furniture/pieces';
import { RECIPES } from './furniture/rooms';

export type { FurniturePlacement, Workstation, RackPlacement } from './furniture/kit';

const WORKSTATION_ROOM_KINDS = new Set<PlannedRoom['kind']>(['work', 'studio', 'noc']);

/** Pure 2D reservation dry-run to compute workstation placements without creating any 3D geometry. */
export function planRoomWorkstations(room: PlannedRoom): Workstation[] {
  if (!WORKSTATION_ROOM_KINDS.has(room.kind)) return [];
  const c = new RoomContext(room, true);
  RECIPES[room.kind](c);
  return c.workstations;
}

export function furnishRoom(room: PlannedRoom, palette: InteriorPalette): {
  group: THREE.Group; workstations: Workstation[]; racks: RackPlacement[]; placements: FurniturePlacement[];
} {
  const group = new THREE.Group();
  group.name = `furniture:${room.id}`;
  const c = new RoomContext(room);
  RECIPES[room.kind](c);

  // Compact, independently reserved supplements keep small rooms useful without
  // shrinking any furniture or drawing on top of failed reservations.
  if (c.placements.filter(p => p.blocking !== false).length < 3) {
    c.find('compact-storage', 0.97, 0.5, () => cabinet(c, 0.86, 0.94, 0.38, true), 'back', false);
    addPlant(c, 'front');
  }
  const mats = materials(palette);
  for (const mesh of c.batch.merger.build(key => mats[key] ?? MAT.white)) {
    mesh.castShadow = mesh.name !== 'glass' && mesh.name !== 'rug';
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  group.userData.detailKinds = [...c.batch.kinds];
  group.userData.roomKind = room.kind;
  group.userData.variant = c.variant;
  group.userData.placements = c.placements;
  group.userData.circulation = c.routes;
  group.userData.furnitureBays = c.bays;
  return { group, workstations: c.workstations, racks: c.racks, placements: c.placements };
}
