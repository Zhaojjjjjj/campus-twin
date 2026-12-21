/** Room boundary, circulation and reservation engine shared by every furniture recipe. */
import * as THREE from 'three';
import type { PlannedRoom, PlanRect } from '../interior-plan';
import {
  AISLE, DetailBatch, ENTRY, EPS, GAP, INSET, PI, contains, depth, overlaps, rect, width,
  type Draw, type Edge, type FurniturePlacement, type RackPlacement, type Workstation
} from './kit';
import { auditoriumSeat, cabinet, crac, lectern, screen, stationery, stage, trainingDesk } from './pieces';

/**
 * Occupancy is reserved before geometry is emitted. The entry-side band and a
 * continuous 1.2m route are removed from the furniture bays (east/west routes
 * follow the actual door.z, including long off-centre anchor rooms).
 */
export class RoomContext {
  readonly room: PlannedRoom;
  readonly batch = new DetailBatch();
  readonly placements: FurniturePlacement[] = [];
  readonly workstations: Workstation[] = [];
  readonly racks: RackPlacement[] = [];
  readonly occupied: PlanRect[] = [];
  readonly variant: number;
  readonly flip: boolean;
  readonly bounds: PlanRect;
  readonly routes: PlanRect[] = [];
  readonly bays: PlanRect[];
  readonly area: number;

  readonly dryRun: boolean;

  constructor(room: PlannedRoom, dryRun = false) {
    this.room = room;
    this.dryRun = dryRun;
    const variant = Math.abs(Math.trunc(room.variant));
    const flip = variant % 2 === 1;
    const bounds: PlanRect = { x0: room.x0 + INSET, x1: room.x1 - INSET, z0: room.z0 + INSET, z1: room.z1 - INSET };
    const usable = { ...bounds };
    const routes: PlanRect[] = [];
    const side = room.door.side;
    let bays: PlanRect[];
    if (side === 'north' || side === 'south') {
      if (side === 'north') {
        usable.z0 = Math.max(usable.z0, room.z0 + ENTRY);
        routes.push({ ...bounds, z1: usable.z0 });
      } else {
        usable.z1 = Math.min(usable.z1, room.z1 - ENTRY);
        routes.push({ ...bounds, z0: usable.z1 });
      }
      if (flip) {
        usable.x1 -= AISLE;
        routes.push({ ...bounds, x0: usable.x1 });
      } else {
        usable.x0 += AISLE;
        routes.push({ ...bounds, x1: usable.x0 });
      }
      bays = [usable];
    } else {
      if (side === 'east') {
        usable.x1 = Math.min(usable.x1, room.x1 - ENTRY);
        routes.push({ ...bounds, x0: usable.x1 });
      } else {
        usable.x0 = Math.max(usable.x0, room.x0 + ENTRY);
        routes.push({ ...bounds, x1: usable.x0 });
      }
      const routeZ = THREE.MathUtils.clamp(room.door.z, bounds.z0, bounds.z1);
      routes.push({ ...bounds, z0: routeZ - AISLE / 2, z1: routeZ + AISLE / 2 });
      bays = [{ ...usable, z1: Math.min(usable.z1, routeZ - AISLE / 2) },
        { ...usable, z0: Math.max(usable.z0, routeZ + AISLE / 2) }];
      if (flip) bays.reverse();
    }
    bays = bays.filter(b => width(b) > 0.45 && depth(b) > 0.45);
    this.variant = variant;
    this.flip = flip;
    this.bounds = bounds;
    this.routes = routes;
    this.bays = bays;
    this.area = bays.reduce((n, b) => n + width(b) * depth(b), 0);
  }

  reserve(kind: string, x: number, z: number, w: number, d: number, rotY = 0, blocking = true): boolean {
    const c = Math.abs(Math.cos(rotY)), s = Math.abs(Math.sin(rotY));
    const worldW = w * c + d * s, worldD = w * s + d * c;
    const footprint = rect(x, z, worldW, worldD);
    if (!contains(this.bounds, footprint) || !this.bays.some(b => contains(b, footprint)) ||
      overlaps(footprint, this.room.door.clearance, 0.06) ||
      (blocking && this.occupied.some(other => overlaps(footprint, other, GAP)))) return false;
    this.placements.push({ kind, roomId: this.room.id, x, z, w: worldW, d: worldD, localW: w, localD: d, rotY, blocking });
    if (blocking) this.occupied.push(footprint);
    if (!this.dryRun) this.batch.mark(kind);
    return true;
  }

  place(kind: string, x: number, z: number, w: number, d: number, draw: Draw, rotY = 0, blocking = true): boolean {
    if (!this.reserve(kind, x, z, w, d, rotY, blocking)) return false;
    if (!this.dryRun) this.batch.at(x, 0.3, z, rotY, draw);
    return true;
  }

  find(kind: string, w: number, d: number, draw: Draw, edge: Edge = 'center', rotate = true, blocking = true): FurniturePlacement | undefined {
    const inward = edge === 'back' ? PI : edge === 'left' ? -PI / 2 : edge === 'right' ? PI / 2 : 0;
    const preferred = edge === 'center' && this.flip ? PI / 2 : inward;
    const orientations = rotate ? [preferred, preferred + PI / 2] : [preferred];
    for (const angle of orientations) {
      const rw = Math.abs(Math.cos(angle)) * w + Math.abs(Math.sin(angle)) * d;
      const rd = Math.abs(Math.sin(angle)) * w + Math.abs(Math.cos(angle)) * d;
      const density = (b: PlanRect) => this.occupied.reduce((sum, p) => sum + Math.max(0, Math.min(p.x1, b.x1) - Math.max(p.x0, b.x0)) * Math.max(0, Math.min(p.z1, b.z1) - Math.max(p.z0, b.z0)), 0) / (width(b) * depth(b));
      const orderedBays = [...this.bays].sort((a, b) => density(a) - density(b));
      for (const b of orderedBays) {
        if (rw > width(b) + EPS || rd > depth(b) + EPS) continue;
        const lx = b.x0 + rw / 2, hx = b.x1 - rw / 2, lz = b.z0 + rd / 2, hz = b.z1 - rd / 2;
        const cx = (lx + hx) / 2, cz = (lz + hz) / 2;
        const candidates: [number, number][] = edge === 'back' ? [[cx, lz], [lx, lz], [hx, lz]] :
          edge === 'front' ? [[cx, hz], [hx, hz], [lx, hz]] :
          edge === 'left' ? [[lx, cz], [lx, lz], [lx, hz]] :
          edge === 'right' ? [[hx, cz], [hx, hz], [hx, lz]] : [[cx, cz], [cx, lz], [cx, hz]];
        // A bounded, deterministic search moves individual furniture; no room scaling.
        const nx = Math.max(1, Math.ceil((hx - lx) / 0.45));
        const nz = Math.max(1, Math.ceil((hz - lz) / 0.45));
        const grid: [number, number][] = [];
        for (let iz = 0; iz <= nz; iz++) for (let ix = 0; ix <= nx; ix++) grid.push([lx + (hx - lx) * ix / nx, lz + (hz - lz) * iz / nz]);
        const score = ([x, z]: [number, number]) => edge === 'back' ? z - lz : edge === 'front' ? hz - z :
          edge === 'left' ? x - lx : edge === 'right' ? hx - x : Math.abs(x - cx) + Math.abs(z - cz);
        grid.sort((a, b2) => score(a) - score(b2));
        for (const [x, z] of candidates.concat(grid)) if (this.place(kind, x, z, w, d, draw, angle, blocking)) return this.placements[this.placements.length - 1];
      }
    }
    return undefined;
  }

  /** Only these returned transforms are drawn/registered as device workstations. */
  addWorkstations(count: number, control = false): void {
    const angles = this.flip ? [PI / 2, 0] : [0, PI / 2];
    let added = 0;
    for (const [bayIndex, b] of this.bays.entries()) {
      if (added >= count) break;
      const limit = Math.min(count, added + Math.ceil((count - added) / (this.bays.length - bayIndex)));
      const angle = angles.find(a => (a === 0 ? 1.65 : 2.04) <= width(b) && (a === 0 ? 2.04 : 1.65) <= depth(b));
      if (angle === undefined) continue;
      const w = angle === 0 ? 1.65 : 2.04, d = angle === 0 ? 2.04 : 1.65;
      const cols = Math.max(1, Math.floor((width(b) + 0.35) / (w + 0.35)));
      const pitchX = w + (cols > 2 ? 0.56 : 0.42);
      const pitchZ = d + 1.1;
      const startX = (b.x0 + b.x1) / 2 - (Math.min(cols, limit - added) - 1) * pitchX / 2;
      for (let row = 0; row < 10 && added < limit; row++) {
        const z = control ? b.z0 + d / 2 + 1.25 + row * pitchZ : b.z1 - d / 2 - row * pitchZ;
        if (z - d / 2 < b.z0 || z + d / 2 > b.z1) continue;
        for (let col = 0; col < cols && added < limit; col++) {
          const x = startX + col * pitchX;
          if (this.reserve('workstation', x, z, 1.65, 2.04, angle)) { this.workstations.push({ x, z, rotY: angle }); added++; }
        }
      }
    }
    // Fallback handles an irregular bay with a perimeter cabinet already fitted.
    while (added < count) {
      const p = this.find('workstation', 1.65, 2.04, () => {}, control ? 'front' : 'center');
      if (!p) break;
      this.workstations.push({ x: p.x, z: p.z, rotY: p.w > 1.9 ? PI / 2 : 0 }); added++;
    }
  }

  rowSeating(auditorium: boolean): void {
    const batch = this.batch;
    const faceSouth = this.flip;
    const ordered = [...this.bays].sort((a, b) => (faceSouth ? -1 : 1) * (a.z0 - b.z0));
    for (let bayIndex = 0; bayIndex < ordered.length; bayIndex++) {
      const b = ordered[bayIndex], firstBay = bayIndex === 0;
      const cx = (b.x0 + b.x1) / 2, front = faceSouth ? b.z1 : b.z0;
      const dir = faceSouth ? -1 : 1, ry = faceSouth ? PI : 0;
      if (auditorium && firstBay) {
        const stageW = Math.max(3.5, Math.min(8.6, width(b) - 1.6));
        this.place('stage-screen-lectern', cx, front + dir * 1.38, stageW + 0.08, 2.72, () => stage(this, stageW, 2.6), ry);
      } else if (!auditorium && firstBay) {
        this.place('training-projection-wall', cx, front + dir * 0.3, Math.min(2.5, width(b) - 0.08), 0.5,
          () => { batch.at(0, 0, 0, PI, () => screen(this, Math.min(2.3, width(b) - 0.24), 1.27, 1.6)); batch.box('metal', 0, 0.82, 0, 0.05, 1.63, 0.05); batch.box('metal', 0, 0.045, 0, 1.2, 0.05, 0.4); }, ry);
        this.place('training-lectern', b.x0 + 0.42, front + dir * 1.1, 0.74, 0.67, () => lectern(this), ry);
      }
      const seatW = auditorium ? 0.72 : 1.55, seatD = auditorium ? 0.88 : 1.64;
      const pitchX = auditorium ? 0.94 : 1.75, pitchZ = auditorium ? 1.3 : 2.65;
      const half = width(b) / 2 - 0.64 - 0.8;
      const perBlock = Math.max(0, Math.floor((half + 0.12) / pitchX));
      const rowLimit = auditorium ? 10 : 4;
      for (let row = 0; row < rowLimit; row++) {
        const start = firstBay ? (auditorium ? 4.1 : 2.6) : 0.95;
        const distance = start + row * pitchZ + (row >= (auditorium ? 4 : 2) ? 1.15 : 0);
        const z = front + dir * distance;
        if (distance + seatD / 2 + 0.7 > depth(b)) break;
        if (perBlock > 0) {
          for (const sign of [-1, 1]) for (let col = 0; col < perBlock; col++) {
            const x = cx + sign * (0.64 + seatW / 2 + col * pitchX);
            this.place(auditorium ? 'auditorium-seat' : 'training-desk-pair', x, z, seatW, seatD,
              auditorium ? () => auditoriumSeat(this) : () => trainingDesk(this), ry);
          }
        } else {
          // Small seminar-sized classrooms retain the independent side route.
          this.place(auditorium ? 'auditorium-seat' : 'training-desk-pair', cx, z, seatW, seatD,
            auditorium ? () => auditoriumSeat(this) : () => trainingDesk(this), ry);
        }
      }
    }
  }

  rackLayout(): void {
    const batch = this.batch;
    this.find('crac', 1.18, 0.94, () => crac(this), 'back', false);
    this.find('rack-service-cabinet', 1.35, 0.62, () => { cabinet(this, 1.24, 0.95, 0.49); stationery(this, 0, 0.99, 0); }, 'right', false);
    for (const b of this.bays) {
      const cols = Math.max(1, Math.floor((width(b) - 0.5) / 1.2));
      const startX = (b.x0 + b.x1) / 2 - (cols - 1) * 0.6;
      let row = 0;
      for (let z = b.z0 + 1.25; z + 0.4 <= b.z1 - 0.55; z += row % 2 ? 2.2 : 2.5, row++) {
        const ry = row % 2 === 0 ? 0 : PI;
        const accepted: number[] = [];
        for (let col = 0; col < cols; col++) {
          const x = startX + col * 1.2;
          if (this.reserve('rack', x, z, 1, 0.8, ry)) { this.racks.push({ x, z, rotY: ry }); accepted.push(x); }
        }
        if (!accepted.length) continue;
        const lo = Math.min(...accepted) - 0.5, hi = Math.max(...accepted) + 0.5, trayW = hi - lo;
        this.place('overhead-cable-tray', (lo + hi) / 2, z, trayW, 0.38, () => {
          batch.mark('ladder-cable-tray', 'bundled-cables');
          for (const zz of [-0.17, 0.17]) batch.box('metal', 0, 2.63, zz, trayW, 0.075, 0.035);
          for (let x = -trayW / 2 + 0.1; x < trayW / 2; x += 0.28) batch.box('metal', x, 2.6, 0, 0.025, 0.035, 0.36);
          for (const zz of [-0.075, 0.025, 0.09]) batch.box('ink', 0, 2.67, zz, trayW - 0.08, 0.025, 0.026);
          for (const x of [-trayW / 2 + 0.12, trayW / 2 - 0.12]) batch.box('metal', x, 2.82, 0, 0.025, 0.32, 0.025);
        }, 0, false);
        const aisleZ = z + (row % 2 === 0 ? 1.25 : 1.1);
        this.place(row % 2 === 0 ? 'cold-aisle-marking' : 'hot-aisle-marking', (lo + hi) / 2, aisleZ, trayW, 0.32, () => {
          for (let x = -trayW / 2 + 0.16; x < trayW / 2 - 0.05; x += 0.38) {
            batch.box(row % 2 === 0 ? 'bookSage' : 'warning', x, 0.008, 0, 0.16, 0.012, 0.16);
            batch.box('paper', x, 0.016, 0, 0.025, 0.006, 0.12);
          }
        }, 0, false);
      }
    }
  }
}
