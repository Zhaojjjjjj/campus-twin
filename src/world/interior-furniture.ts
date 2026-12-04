/** Detailed, metre-scale room furniture. Device desks/racks are supplied by floor.ts. */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { GeoMerger, MAT, m4 } from './props';
import type { InteriorPalette, PlannedRoom, PlanRect } from './interior-plan';
import { curvedBackGeometry } from './furniture-geometry';
import { furnishingMaterial, monitorMaterial } from './interior-materials';

/** w/d are floor-axis bounds for collision; localW/localD retain the authored footprint. */
export type FurniturePlacement = { kind: string; roomId: string; x: number; z: number; w: number; d: number; localW: number; localD: number; rotY?: number; blocking?: boolean };
export type Workstation = { x: number; z: number; rotY: number };
export type RackPlacement = { x: number; z: number; rotY: number };

const TOP = 0.3;
const INSET = 0.24;
const ENTRY = 1.7;
const AISLE = 1.2;
const GAP = 0.16;
const PI = Math.PI;
const EPS = 1e-5;
const primitive = {
  box: new THREE.BoxGeometry(1, 1, 1).toNonIndexed(),
  rounded: new RoundedBoxGeometry(1, 1, 1, 2, 0.075),
  cylinder: new THREE.CylinderGeometry(0.5, 0.5, 1, 24).toNonIndexed(),
  pot: new THREE.CylinderGeometry(0.5, 0.37, 1, 12).toNonIndexed(),
  sphere: new THREE.SphereGeometry(0.5, 10, 6).toNonIndexed(),
  ring: new THREE.TorusGeometry(0.5, 0.045, 5, 16).toNonIndexed(),
  chairBack: curvedBackGeometry(),
};
const standard = (color: number, roughness = 0.85, metalness = 0.04) => new THREE.MeshStandardMaterial({ color, roughness, metalness });
const common: Record<string, THREE.Material> = {
  white: MAT.white, mineral: MAT.wallDark, metal: MAT.metal, dark: MAT.dark,
  plant: MAT.plant, glass: MAT.glass, paper: standard(0xe9e5d9),
  stone: standard(0xc9c9bd), ceramic: standard(0xe5dfce, 0.48),
  copper: standard(0x9c8161, 0.52, 0.45), soil: standard(0x655b48),
  ink: standard(0x58675e), warning: standard(0xbba979),
  screenSoft: standard(0x8d9c91), bookClay: standard(0xa58a77), bookSage: standard(0x879681)
};
const paletteCache = new Map<string, Record<string, THREE.Material>>();
function materials(p: InteriorPalette): Record<string, THREE.Material> {
  const key = [p.accent, p.fabric, p.timber, p.floor, p.wall].join(':');
  let result = paletteCache.get(key);
  if (!result) {
    result = { ...common, screen: monitorMaterial(), accent: standard(p.accent), fabric: furnishingMaterial('fabric', p.fabric),
      timber: furnishingMaterial('oak', p.timber), rug: furnishingMaterial('fabric', p.floor), wall: furnishingMaterial('plaster', p.wall) };
    paletteCache.set(key, result);
  }
  return result;
}

/** Every primitive is appended to one room-wide material batch, never a mesh per part. */
class DetailBatch {
  readonly merger = new GeoMerger();
  readonly kinds = new Set<string>();
  private frame = new THREE.Matrix4();
  at(x: number, y: number, z: number, rotY: number, draw: () => void): void {
    const old = this.frame;
    this.frame = old.clone().multiply(m4(x, y, z, rotY));
    draw();
    this.frame = old;
  }
  mark(...kinds: string[]): void { kinds.forEach(kind => this.kinds.add(kind)); }
  shape(geo: THREE.BufferGeometry, key: string, x: number, y: number, z: number,
    w: number, h: number, d: number, rx = 0, ry = 0, rz = 0): void {
    const local = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)), new THREE.Vector3(w, h, d));
    this.merger.add(geo, this.frame.clone().multiply(local), key);
  }
  box(key: string, x: number, y: number, z: number, w: number, h: number, d: number, rounded = false): void {
    this.shape(rounded ? primitive.rounded : primitive.box, key, x, y, z, w, h, d);
  }
  cyl(key: string, x: number, y: number, z: number, diameter: number, h: number): void {
    this.shape(primitive.cylinder, key, x, y, z, diameter, h, diameter);
  }
  ball(key: string, x: number, y: number, z: number, w: number, h: number, d: number, ry = 0): void {
    this.shape(primitive.sphere, key, x, y, z, w, h, d, 0, ry);
  }
  rod(key: string, a: [number, number, number], b: [number, number, number], diameter = 0.035): void {
    const start = new THREE.Vector3(...a), end = new THREE.Vector3(...b);
    const delta = end.clone().sub(start);
    const matrix = new THREE.Matrix4().compose(start.add(end).multiplyScalar(0.5),
      new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.clone().normalize()),
      new THREE.Vector3(diameter, delta.length(), diameter));
    this.merger.add(primitive.cylinder, this.frame.clone().multiply(matrix), key);
  }
  ring(key: string, x: number, y: number, z: number, diameter: number, horizontal = false): void {
    this.shape(primitive.ring, key, x, y, z, diameter, diameter, diameter, horizontal ? PI / 2 : 0);
  }
}

type Edge = 'back' | 'front' | 'left' | 'right' | 'center';
type Draw = () => void;
const overlaps = (a: PlanRect, b: PlanRect, gap = 0): boolean =>
  a.x0 < b.x1 + gap - EPS && a.x1 > b.x0 - gap + EPS && a.z0 < b.z1 + gap - EPS && a.z1 > b.z0 - gap + EPS;
const contains = (a: PlanRect, b: PlanRect): boolean =>
  b.x0 >= a.x0 - EPS && b.x1 <= a.x1 + EPS && b.z0 >= a.z0 - EPS && b.z1 <= a.z1 + EPS;
const rect = (x: number, z: number, w: number, d: number): PlanRect => ({ x0: x - w / 2, x1: x + w / 2, z0: z - d / 2, z1: z + d / 2 });
const width = (a: PlanRect) => a.x1 - a.x0;
const depth = (a: PlanRect) => a.z1 - a.z0;

/**
 * Occupancy is reserved before geometry is emitted. The entry-side band and a
 * continuous 1.2m route are removed from the furniture bays (east/west routes
 * follow the actual door.z, including long off-centre anchor rooms).
 */
export function furnishRoom(room: PlannedRoom, palette: InteriorPalette): {
  group: THREE.Group; workstations: Workstation[]; racks: RackPlacement[]; placements: FurniturePlacement[];
} {
  const group = new THREE.Group();
  group.name = `furniture:${room.id}`;
  const batch = new DetailBatch();
  const placements: FurniturePlacement[] = [];
  const workstations: Workstation[] = [];
  const racks: RackPlacement[] = [];
  const occupied: PlanRect[] = [];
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
  const area = bays.reduce((n, b) => n + width(b) * depth(b), 0);

  function reserve(kind: string, x: number, z: number, w: number, d: number, rotY = 0, blocking = true): boolean {
    const c = Math.abs(Math.cos(rotY)), s = Math.abs(Math.sin(rotY));
    const worldW = w * c + d * s, worldD = w * s + d * c;
    const footprint = rect(x, z, worldW, worldD);
    if (!contains(bounds, footprint) || !bays.some(b => contains(b, footprint)) ||
      overlaps(footprint, room.door.clearance, 0.06) ||
      (blocking && occupied.some(other => overlaps(footprint, other, GAP)))) return false;
    placements.push({ kind, roomId: room.id, x, z, w: worldW, d: worldD, localW: w, localD: d, rotY, blocking });
    if (blocking) occupied.push(footprint);
    batch.mark(kind);
    return true;
  }
  function place(kind: string, x: number, z: number, w: number, d: number, draw: Draw, rotY = 0, blocking = true): boolean {
    if (!reserve(kind, x, z, w, d, rotY, blocking)) return false;
    batch.at(x, TOP, z, rotY, draw);
    return true;
  }
  function find(kind: string, w: number, d: number, draw: Draw, edge: Edge = 'center', rotate = true, blocking = true): FurniturePlacement | undefined {
    const inward = edge === 'back' ? PI : edge === 'left' ? -PI / 2 : edge === 'right' ? PI / 2 : 0;
    const preferred = edge === 'center' && flip ? PI / 2 : inward;
    const orientations = rotate ? [preferred, preferred + PI / 2] : [preferred];
    for (const angle of orientations) {
      const rw = Math.abs(Math.cos(angle)) * w + Math.abs(Math.sin(angle)) * d;
      const rd = Math.abs(Math.sin(angle)) * w + Math.abs(Math.cos(angle)) * d;
      const density = (b: PlanRect) => occupied.reduce((sum, p) => sum + Math.max(0, Math.min(p.x1, b.x1) - Math.max(p.x0, b.x0)) * Math.max(0, Math.min(p.z1, b.z1) - Math.max(p.z0, b.z0)), 0) / (width(b) * depth(b));
      const orderedBays = [...bays].sort((a, b) => density(a) - density(b));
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
        for (const [x, z] of candidates.concat(grid)) if (place(kind, x, z, w, d, draw, angle, blocking)) return placements[placements.length - 1];
      }
    }
    return undefined;
  }

  function legs(w: number, d: number, h = 0.7, y = 0, key = 'metal'): void {
    for (const x of [-1, 1]) for (const z of [-1, 1]) {
      const px = x * (w / 2 - 0.09), pz = z * (d / 2 - 0.09);
      batch.box(key, px, y + h / 2, pz, 0.045, h, 0.045);
      batch.box('dark', px, y + 0.012, pz, 0.058, 0.024, 0.058, true);
      if (h > 0.3) batch.box('metal', px, y + h - 0.03, pz, 0.064, 0.045, 0.064);
    }
  }
  function chair(x: number, z: number, ry = 0, arms = false, key = 'fabric', y = 0): void {
    batch.mark('chair-seat-back', 'metal-legs', 'curved-backrest', 'splayed-legs-glides', 'seat-shell-upholstery');
    batch.at(x, y, z, ry, () => {
      for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
        batch.rod('metal', [sx * .216, .035, sz * .216], [sx * .165, .425, sz * .157], .027);
        batch.box('dark', sx * .216, .016, sz * .216, .041, .032, .041, true);
      }
      for (const sx of [-.165, .165]) batch.box('metal', sx, .412, 0, .03, .027, .35);
      batch.box('timber', 0, .443, 0, .48, .045, .455, true);
      batch.box(key, 0, .483, -.008, .462, .066, .435, true);
      // Shallow concave shell with a separate front pad and a slight recline.
      for (const sx of [-.17, .17]) batch.rod('metal', [sx, .42, .165], [sx, .87, .23], .024);
      batch.shape(primitive.chairBack, 'timber', 0, .62, .207, 1, 1, 1, .12);
      batch.shape(primitive.chairBack, key, 0, .64, .18, .94, .88, .8, .12);
      for (const sx of [-.18, .18]) batch.ball('metal', sx, .69, .216, .016, .016, .01);
      if (arms) for (const sx of [-.275, .275]) {
        batch.rod('metal', [sx * .68, .42, .12], [sx, .67, .1], .023);
        batch.box('timber', sx, .69, .015, .055, .04, .34, true);
      }
    });
  }
  function stool(x: number, z: number): void {
    batch.at(x, 0, z, 0, () => {
      batch.mark('stool-footring', 'stool-glides-upholstery');
      for (const a of [0, PI * 2 / 3, PI * 4 / 3]) {
        const x = Math.cos(a) * .2, z = Math.sin(a) * .2;
        batch.rod('metal', [x, .025, z], [Math.cos(a) * .15, .64, Math.sin(a) * .15], .027);
        batch.cyl('dark', x, .012, z, .043, .024);
      }
      batch.cyl('timber', 0, .64, 0, .43, .04);
      batch.cyl('fabric', 0, .675, 0, .407, .05);
      batch.ring('metal', 0, .26, 0, .32, true);
    });
  }
  function book(x: number, y: number, z: number, h = 0.28, key = 'bookSage', laid = false): void {
    batch.mark('book-covers-pages');
    if (laid) {
      batch.box(key, x, y, z, 0.26, 0.055, 0.32);
      batch.box('paper', x + 0.008, y + 0.002, z - 0.01, 0.235, 0.036, 0.29);
    } else {
      batch.box(key, x, y + h / 2, z, 0.075, h, 0.22);
      batch.box('paper', x, y + h / 2, z - 0.012, 0.052, h - 0.025, 0.2);
      batch.box(key, x, y + h / 2, z - 0.118, 0.075, h, 0.018);
      batch.box('paper', x, y + h * 0.73, z - 0.13, 0.041, 0.013, 0.007);
    }
  }
  function cup(x: number, y: number, z: number): void {
    batch.mark('cup-saucer');
    batch.cyl('ceramic', x, y + 0.008, z, 0.15, 0.016);
    batch.shape(primitive.pot, 'ceramic', x, y + .065, z, .095, .105, .095);
    batch.cyl('soil', x, y + .111, z, .079, .006);
    batch.ring('ceramic', x, y + .118, z, .088, true);
    batch.ring('ceramic', x + .058, y + .068, z, .065);
  }
  function stationery(x: number, y: number, z: number): void {
    batch.mark('stationery-tray');
    batch.box('metal', x, y + 0.025, z, 0.27, 0.05, 0.32, true);
    batch.box('paper', x, y + 0.058, z, 0.23, 0.025, 0.28);
    batch.cyl('ceramic', x + 0.25, y + 0.06, z, 0.1, 0.12);
    for (let i = 0; i < 4; i++) batch.box(i % 2 ? 'copper' : 'dark', x + 0.22 + i * 0.016, y + 0.16, z, 0.009, 0.17, 0.009);
  }
  function table(w = 1.5, d = 0.8, h = 0.76, key = 'timber'): void {
    batch.mark('tabletop-frame-legs', 'table-apron-joinery', 'table-edge-reveal');
    legs(w - .08, d - .04, h - .065);
    for (const z of [-1, 1]) batch.box('metal', 0, h - .095, z * (d / 2 - .11), w - .23, .07, .032);
    for (const x of [-1, 1]) batch.box('metal', x * (w / 2 - .13), h - .095, 0, .032, .07, d - .22);
    batch.box('dark', 0, h - .05, 0, w - .035, .016, d - .035, true);
    batch.box(key, 0, h - .0225, 0, w, .045, d, true);
  }
  function plant(): void {
    batch.mark('planter-leaves');
    batch.shape(primitive.pot, 'ceramic', 0, 0.21, 0, 0.41, 0.42, 0.41);
    batch.cyl('soil', 0, 0.419, 0, 0.37, 0.012);
    for (let i = 0; i < 6; i++) {
      const a = i * 2.399 + variant * 0.4, reach = 0.12 + (i % 2) * 0.04;
      const x = Math.cos(a) * reach, z = Math.sin(a) * reach, y = 0.74 + (i % 3) * 0.18;
      batch.rod('plant', [0, 0.41, 0], [x, y, z], 0.018);
      batch.ball('plant', x, y, z, 0.24, 0.42, 0.11, a);
    }
  }
  function addPlant(edge: Edge = 'right'): void { find('plant', 0.62, 0.62, plant, edge, false); }
  function cabinet(w = 1.6, h = 0.95, d = 0.48, open = false): void {
    batch.mark(open ? 'open-shelves' : 'cabinet-doors-handles');
    batch.box('dark', 0, 0.07, 0, w - 0.12, 0.14, d - 0.1);
    batch.box('timber', 0, h / 2 + 0.07, d / 2 - 0.025, w, h - 0.14, 0.05);
    for (const x of [-w / 2 + 0.025, w / 2 - 0.025]) batch.box('timber', x, h / 2 + 0.06, 0, 0.05, h - 0.12, d);
    batch.box('white', 0, h - 0.025, 0, w, 0.05, d, true);
    batch.box('timber', 0, 0.16, 0, w, 0.05, d);
    const n = Math.max(2, Math.round(w / 0.55));
    for (let i = 0; i < n; i++) {
      const x = -w / 2 + w * (i + 0.5) / n;
      if (!open) {
        batch.box('wall', x, h / 2 + 0.06, -d / 2, w / n - 0.018, h - 0.22, 0.028);
        batch.box('metal', x + w / n * 0.31, h * 0.58, -d / 2 - 0.03, 0.025, 0.14, 0.035, true);
        for (const hy of [h * .3, h * .8]) batch.box('metal', x - w / n * .38, hy, -d / 2 - .017, .025, .05, .018);
        for (const hy of [h * .58 - .058, h * .58 + .058]) batch.box('metal', x + w / n * .31, hy, -d / 2 - .017, .024, .023, .045);
      } else for (let j = 0; j < 3; j++) book(x - 0.11 + j * 0.09, 0.19, -0.01, 0.25 + (j % 2) * 0.05, j % 2 ? 'bookClay' : 'bookSage');
    }
  }
  function bookcase(w = 1.5): void {
    batch.mark('bookcase', 'shelf-dividers');
    for (const x of [-w / 2 + 0.028, w / 2 - 0.028]) batch.box('timber', x, 1, 0, 0.056, 2, 0.38);
    batch.box('wall', 0, 1, 0.17, w, 2, 0.035);
    for (let j = 0; j <= 4; j++) {
      const y = 0.12 + j * 0.455;
      batch.box('timber', 0, y, 0, w, 0.04, 0.38);
      if (j === 4) continue;
      batch.box('timber', 0, y + 0.22, 0, 0.035, 0.42, 0.35);
      const count = Math.floor((w - 0.16) / 0.105);
      for (let i = 0; i < count; i++) {
        const x = -w / 2 + 0.12 + i * 0.105;
        if (Math.abs(x) < 0.06 || (j + i + variant) % 7 === 0) continue;
        book(x, y + 0.022, -0.015, 0.25 + ((i + j + variant) % 4) * 0.025,
          ['bookSage', 'bookClay', 'paper', 'accent'][(i + j + variant) % 4]);
      }
    }
  }
  function partsCabinet(): void {
    batch.mark('parts-compartment-drawers', 'drawer-label-pulls');
    batch.box('dark', 0, .065, 0, 1.4, .13, .39);
    batch.box('timber', 0, .665, .219, 1.5, 1.07, .032);
    for (const x of [-.733, .733]) batch.box('timber', x, .665, 0, .034, 1.07, .47);
    batch.box('white', 0, 1.184, 0, 1.5, .032, .47);
    for (let row = 0; row < 4; row++) for (let col = 0; col < 4; col++) {
      const x = (col - 1.5) * .365, y = .27 + row * .25;
      batch.box('mineral', x, y, -.008, .349, .234, .43);
      batch.box('wall', x, y, -.237, .349, .234, .025, true);
      batch.box('metal', x, y + .026, -.26, .105, .032, .025, true);
      batch.box('paper', x, y - .039, -.252, .106, .036, .005);
      batch.box('ink', x, y - .039, -.256, .07, .006, .004);
    }
  }
  function sofa(w = 1.9): void {
    batch.mark('sofa-cushions-arms', 'upholstery-piping', 'recessed-sofa-base');
    legs(w - .1, .76, .13);
    batch.box('dark', 0, .155, 0, w - .14, .08, .72, true);
    batch.box('fabric', 0, .29, 0, w, .25, .86, true);
    batch.box('fabric', 0, .7, .33, w, .64, .19, true);
    const seats = w > 1.4 ? 2 : 1;
    for (let i = 0; i < seats; i++) {
      const cw = (w - .37) / seats, x = (i - (seats - 1) / 2) * (w - .32) / seats;
      batch.box('wall', x, .475, -.055, cw, .16, .66, true);
      batch.shape(primitive.rounded, 'fabric', x, .78, .19, (w - .4) / seats, .4, .16, .08);
      // Four narrow sewn welts sit on the cushion edge, with an actual seat gap.
      for (const z of [-.37, .26]) batch.box('fabric', x, .526, z, cw - .045, .005, .005);
      for (const sx of [-1, 1]) batch.box('fabric', x + sx * (cw / 2 - .017), .526, -.055, .005, .005, .60);
    }
    for (const sx of [-1, 1]) {
      batch.box('fabric', sx * (w / 2 - .085), .59, 0, .17, .4, .86, true);
      batch.shape(primitive.rounded, 'accent', sx * (w / 2 - .34), .69, .105, .30, .29, .13, -.17, 0, sx * .18);
      batch.box('wall', sx * (w / 2 - .085), .79, 0, .12, .005, .74, true);
    }
  }
  function coffeeTable(w = 1.05, d = 0.55): void {
    batch.at(0, 0, 0, 0, () => { table(w, d, .4, 'stone'); book(-.22, .4275, 0, .28, 'bookClay', true); cup(.23, .4, 0); });
  }
  function screen(w = 1.8, h = 1, y = 1.5, z = 0): void {
    batch.mark('display-bezel', 'muted-screen-content');
    batch.box('dark', 0, y, z, w, h, 0.075, true);
    batch.box('screen', 0, y + 0.005, z - 0.042, w - 0.085, h - 0.085, 0.012);
    batch.box('screenSoft', -w * 0.24, y + h * 0.31, z - 0.053, w * 0.34, 0.018, 0.008);
    batch.box('ink', 0, y + h * 0.22, z - 0.053, w * 0.84, 0.012, 0.008);
    for (let i = 0; i < 6; i++) {
      const bh = h * (0.12 + ((i * 3 + variant) % 5) * 0.055);
      batch.box(i % 3 === 0 ? 'copper' : 'screenSoft', -w * 0.34 + i * w * 0.12, y - h * 0.27 + bh / 2,
        z - 0.054, w * 0.055, bh, 0.008);
    }
  }
  function board(w = 1.65, samples = false): void {
    batch.mark(samples ? 'sample-wall' : 'whiteboard-cards');
    batch.box('metal', 0, 1.35, 0, w, 1.16, 0.08, true);
    batch.box(samples ? 'fabric' : 'white', 0, 1.35, -0.049, w - 0.07, 1.08, 0.025);
    for (let i = 0; i < (samples ? 8 : 6); i++) {
      const x = ((i % 3) - 1) * w * 0.27, y = 1.62 - Math.floor(i / 3) * 0.29;
      batch.box(samples ? ['timber', 'stone', 'fabric', 'copper'][i % 4] : (i % 3 ? 'paper' : 'bookSage'), x, y, -0.077, w * 0.2, 0.2, samples ? 0.04 : 0.012, samples);
      if (!samples) for (let j = 0; j < 2; j++) batch.box('ink', x, y + 0.035 - j * 0.05, -0.087, w * 0.12, 0.009, 0.006);
    }
    batch.box('metal', 0, 0.77, -0.075, w, 0.025, 0.12);
    for (const sx of [-w * 0.38, w * 0.38]) {
      batch.box('metal', sx, 0.42, 0.045, 0.035, 0.8, 0.035);
      batch.box('metal', sx, 0.045, 0, 0.075, 0.06, 0.35, true);
    }
  }
  function infoWall(): void {
    batch.mark('information-wall', 'dimensional-wayfinding');
    batch.box('timber', 0, 1.12, 0, 1.95, 2.18, 0.12, true);
    batch.box('wall', 0, 1.15, -0.075, 1.8, 1.98, 0.055);
    batch.ring('accent', -0.51, 1.79, -0.115, 0.26);
    for (let j = 0; j < 4; j++) {
      batch.box(j === 0 ? 'accent' : 'ink', 0.27, 1.8 - j * 0.115, -0.115, 0.77 - j * 0.08, 0.025, 0.016);
      batch.box('stone', -0.43 + j * 0.29, 0.92 + (j % 2) * 0.12, -0.13, 0.22, 0.35 + (j % 2) * 0.24, 0.045, true);
    }
    batch.box('copper', 0, 0.61, -0.15, 1.35, 0.022, 0.018);
  }
  function displayWall(): void { screen(); cabinet(1.95, 0.55, 0.42); }
  function loungeSuite(compact = false): void {
    batch.at(0, 0, compact ? 0.55 : 0.76, 0, () => sofa(compact ? 1.65 : 1.95));
    batch.at(0, 0, -0.35, 0, () => coffeeTable());
    if (!compact) batch.at(-0.91, 0, -1.05, -PI / 2, () => sofa(0.92));
  }
  function addLounge(edge: Edge = 'center', compact = false): void {
    const d = compact ? 2.05 : 3.05, w = compact ? 2.05 : 2.9;
    const p = find('upholstered-seating-group', w, d, () => loungeSuite(compact), edge);
    if (p) place('rug', p.x, p.z, p.w, p.d, () => batch.box('rug', 0, 0.012, 0, p.w, 0.024, p.d, true), 0, false);
  }
  function cafeTable(chairs = 2): void {
    batch.mark('cafe-pedestal-table');
    batch.cyl('stone', 0, 0.035, 0, 0.55, 0.07);
    batch.cyl('metal', 0, 0.39, 0, 0.085, 0.68);
    batch.cyl('dark', 0, .072, 0, .49, .014);
    batch.cyl('metal', 0, .711, 0, .34, .022);
    batch.cyl('timber', 0, 0.75, 0, 0.86, 0.06);
    if (chairs === 2) { chair(-0.69, 0, -PI / 2); chair(0.69, 0, PI / 2); }
    else for (let i = 0; i < chairs; i++) { const a = i * PI * 2 / chairs; chair(Math.sin(a) * 0.77, Math.cos(a) * 0.77, a); }
    cup(-0.2, 0.79, 0); cup(0.2, 0.79, 0.12);
  }
  function coffeeBar(w = 2.5): void {
    batch.mark('coffee-bar', 'espresso-machine');
    cabinet(w, 1.02, 0.7);
    batch.box('stone', 0, 1.055, -0.025, w + 0.08, 0.07, 0.79, true);
    batch.box('metal', -0.45, 1.3, 0.08, 0.73, 0.44, 0.4, true);
    batch.box('dark', -0.45, 1.32, -0.145, 0.64, 0.24, 0.055);
    batch.box('metal', -0.45, 1.1, -0.2, 0.72, 0.045, 0.37);
    batch.mark('espresso-controls-drip-tray');
    for (let i = 0; i < 7; i++) batch.box('dark', -.73 + i * .09, 1.126, -.22, .012, .005, .25);
    for (const x of [-.65, -.31]) {
      batch.ball('ceramic', x, 1.48, -.152, .062, .062, .018);
      batch.rod('dark', [x, 1.48, -.164], [x + .012, 1.492, -.164], .005);
      batch.box('accent', x + .09, 1.46, -.157, .025, .025, .008);
    }
    for (const x of [-0.65, -0.31]) {
      batch.cyl('dark', x, 1.6, 0.07, 0.17, 0.18);
      batch.rod('metal', [x, 1.4, -0.17], [x, 1.3, -0.17], 0.025);
      batch.box('dark', x + 0.07, 1.33, -0.22, 0.17, 0.025, 0.04, true);
      cup(x, 1.085, -0.22);
    }
    batch.rod('metal', [-0.09, 1.4, -0.08], [0.01, 1.2, -0.17], 0.018);
    batch.cyl('ceramic', 0.7, 1.23, 0.08, 0.24, 0.29);
    for (let i = 0; i < 3; i++) cup(0.25 + i * 0.22, 1.095, -0.15);
  }
  function meetingTable(length = 2.1, wide = 1.15, connected = true): void {
    table(wide, length, 0.76);
    const n = length > 2.6 ? 3 : 2;
    for (let i = 0; i < n; i++) {
      const z = (i - (n - 1) / 2) * 0.86;
      chair(-wide / 2 - 0.43, z, -PI / 2, true);
      chair(wide / 2 + 0.43, z, PI / 2, true);
    }
    chair(0, -length / 2 - 0.43, PI, true); chair(0, length / 2 + 0.43, 0, true);
    if (connected) {
    batch.mark('meeting-connectivity', 'conference-microphones');
    batch.box('metal', 0, .762, 0, .25, .007, .16, true);
    batch.box('dark', 0, .766, -.045, .20, .005, .011);
    batch.box('dark', 0, .635, 0, .26, .09, length * .56, true);
    for (const sign of [-1, 1]) {
      const z = sign * length * .31;
      batch.cyl('dark', 0, .775, z, .105, .03);
      batch.rod('metal', [0, .79, z], [0, .94, z + sign * .04], .009);
      batch.ball('dark', 0, .948, z + sign * .04, .018, .03, .024);
    }
    }
    book(.21, .7875, .42, .25, 'bookSage', true);
    cup(-.23, .76, -.43);
  }
  function creativeBench(): void {
    batch.mark('creative-workbench', 'cutting-mat', 'sample-models');
    table(2.05, 0.9, 0.92);
    batch.box('bookSage', -.24, .927, 0, .72, .014, .48);
    for (let i = 0; i < 5; i++) batch.box('paper', -.5 + i * .13, .9365, 0, .007, .005, .43);
    stationery(.48, .92, .16);
    batch.box('white', -0.27, 1.05, 0.04, 0.3, 0.16, 0.22);
    batch.box('timber', -0.24, 1.17, 0.01, 0.19, 0.08, 0.16);
    stool(-0.6, 0.69); stool(0.6, 0.69);
    batch.box('metal', 0, 0.2, 0, 1.74, 0.04, 0.6);
    for (let i = 0; i < 3; i++) batch.box(i % 2 ? 'fabric' : 'paper', -0.55 + i * 0.54, 0.31, 0, 0.42, 0.19, 0.46, true);
  }
  function labBench(): void {
    batch.mark('laboratory-bench', 'test-instruments', 'service-rail');
    cabinet(2.15, 0.88, 0.7);
    batch.box('stone', 0, 0.93, 0, 2.22, 0.085, 0.86, true);
    batch.box('metal', 0, 1.11, 0.3, 2.13, 0.19, 0.08);
    for (let i = 0; i < 3; i++) batch.box('dark', -0.7 + i * 0.7, 1.13, 0.245, 0.12, 0.08, 0.025);
    batch.box('white', -0.46, 1.16, 0, 0.68, 0.37, 0.44, true);
    batch.box('screen', -0.57, 1.19, -0.23, 0.32, 0.2, 0.018);
    batch.mark('instrument-controls-sockets');
    for (const x of [-.7, 0, .7]) for (const sx of [-.022, .022]) batch.box('metal', x + sx, 1.13, .23, .009, .024, .006);
    for (let i = 0; i < 5; i++) batch.box('ink', -.7 + i * .115, 1.34, .08, .065, .008, .14);
    for (const x of [-.73, -.19]) batch.box('dark', x, .987, .02, .065, .028, .3);
    for (let i = 0; i < 3; i++) {
      batch.cyl('ceramic', 0.3 + i * 0.21, 1.03, -0.02, 0.12, 0.16 + i * 0.03);
      batch.cyl('accent', 0.3 + i * 0.21, 1.13 + i * 0.015, -0.02, 0.08, 0.04);
      batch.ball('metal', -0.31 + i * 0.07, 1.2, -0.24, 0.035, 0.035, 0.025);
    }
    batch.rod('dark', [-0.56, 0.99, -0.24], [-0.1, 0.98, -0.31], 0.014);
    stool(0, -0.77);
  }
  function fumeHood(): void {
    batch.mark('fume-hood', 'sash-rails', 'sink-tap');
    cabinet(1.45, 0.88, 0.72);
    batch.box('stone', 0, 0.94, 0, 1.51, 0.08, 0.8);
    batch.box('mineral', 0, 1.47, 0.32, 1.5, 1.04, 0.09);
    for (const x of [-0.69, 0.69]) batch.box('white', x, 1.48, 0, 0.12, 1.1, 0.72);
    batch.box('white', 0, 2.06, 0, 1.52, 0.25, 0.76, true);
    batch.box('glass', 0, 1.76, -0.34, 1.23, 0.36, 0.022);
    batch.box('metal', 0, 1.58, -0.36, 1.29, 0.035, 0.04);
    for (const x of [-.64, .64]) batch.box('metal', x, 1.59, -.373, .018, .79, .026);
    batch.box('accent', .69, 1.27, -.37, .045, .08, .018);
    batch.box('warning', .69, 1.4, -.37, .045, .04, .018);
    batch.box('dark', -0.21, 0.986, -0.03, 0.41, 0.015, 0.32, true);
    batch.rod('metal', [0.18, 0.99, 0.16], [0.18, 1.22, 0.16]);
    batch.rod('metal', [0.18, 1.22, 0.16], [-0.01, 1.22, 0.16]);
    for (let i = 0; i < 5; i++) batch.box('dark', -0.36 + i * 0.18, 2.09, -0.388, 0.11, 0.022, 0.012);
    batch.cyl('metal', 0, 2.33, 0.11, 0.28, 0.3);
  }
  function testChamber(): void {
    batch.mark('environment-test-chamber');
    cabinet(1.22, 1.85, 0.83);
    batch.box('metal', 0, 1.18, -0.45, 0.94, 1.05, 0.05, true);
    batch.box('screen', 0, 1.29, -0.485, 0.61, 0.57, 0.018);
    batch.box('metal', 0.4, 1.07, -0.5, 0.035, 0.3, 0.045);
    for (let i = 0; i < 6; i++) batch.box('dark', -0.38 + i * 0.15, 0.32, -0.45, 0.08, 0.018, 0.02);
  }
  function toolWall(): void {
    batch.mark('tool-pegboard', 'hanging-tools');
    batch.box('timber', 0, 1.22, 0, 1.95, 1.55, 0.12);
    batch.box('mineral', 0, 1.25, -0.075, 1.83, 1.4, 0.025);
    for (let i = 0; i < 7; i++) for (let j = 0; j < 4; j++) batch.box('ink', -0.75 + i * 0.25, 0.83 + j * 0.25, -0.094, 0.018, 0.018, 0.008);
    for (let i = 0; i < 6; i++) {
      const x = -0.7 + i * 0.28, y = 1.43 + i % 2 * 0.15;
      batch.box(i % 2 ? 'accent' : 'timber', x, y - 0.12, -0.115, 0.055, 0.22, 0.045, true);
      batch.box('metal', x, y + 0.07, -0.115, i % 2 ? 0.07 : 0.17, 0.09, 0.035, true);
    }
    batch.box('metal', 0, 0.58, -0.06, 1.95, 0.05, 0.3);
  }
  function workshopBench(): void {
    batch.mark('workshop-bench', 'bench-vise', 'prototype-assembly');
    table(2.15, 0.88, 0.9);
    batch.box('metal', 0, 0.19, 0, 1.92, 0.045, 0.73);
    for (let i = 0; i < 3; i++) batch.box('mineral', -0.6 + i * 0.6, 0.31, 0, 0.48, 0.2, 0.57, true);
    batch.box('metal', -0.69, 0.99, -0.29, 0.3, 0.18, 0.22);
    for (const z of [-0.41, -0.18]) batch.box('dark', -0.69, 1.1, z, 0.3, 0.06, 0.055);
    batch.rod('metal', [-0.85, 1, -0.48], [-0.52, 1, -0.48], 0.035);
    batch.mark('vise-screw-jaws');
    batch.rod('metal', [-.69, 1.06, -.47], [-.69, 1.06, -.23], .036);
    for (const z of [-.41, -.18]) batch.box('metal', -.69, 1.115, z - .032, .26, .045, .012);
    for (const x of [-.91, -.48]) batch.ball('dark', x, 1, -.48, .043, .043, .043);
    batch.box('stone', 0.3, 1.02, 0, 0.67, 0.2, 0.42, true);
    for (const x of [0.1, 0.5]) batch.cyl('metal', x, 1.16, 0, 0.12, 0.18);
    batch.rod('copper', [0.1, 1.27, 0], [0.5, 1.4, 0.05], 0.04);
    stationery(0.77, 0.94, 0.11);
  }
  function modelPlinth(index: number): void {
    batch.mark('display-plinth', 'physical-scale-model');
    batch.box('dark', 0, 0.06, 0, 0.78, 0.12, 0.78, true);
    batch.box('white', 0, 0.49, 0, 0.88, 0.78, 0.88, true);
    batch.box('stone', 0, 0.9, 0, 0.96, 0.05, 0.96, true);
    batch.box('timber', 0, 0.944, 0, 0.76, 0.035, 0.68);
    const style = (index + variant) % 3;
    if (style === 0) {
      for (let i = 0; i < 4; i++) {
        const x = -0.23 + (i % 2) * 0.4, z = -0.18 + Math.floor(i / 2) * 0.34, h = 0.21 + i * 0.09;
        batch.box(i === 1 ? 'accent' : 'white', x, 0.97 + h / 2, z, 0.22, h, 0.21, true);
        for (let j = 0; j < 3; j++) batch.box('metal', x, 1.01 + j * 0.075, z - 0.11, 0.17, 0.012, 0.01);
      }
    } else if (style === 1) {
      batch.cyl('metal', 0, 1.01, 0, 0.35, 0.09);
      batch.rod('copper', [0, 1.04, 0], [0.17, 1.34, 0], 0.08);
      batch.ball('white', 0.16, 1.35, 0, 0.17, 0.17, 0.17);
      batch.rod('metal', [0.17, 1.35, 0], [-0.12, 1.51, 0.03], 0.065);
      batch.box('accent', -0.12, 1.51, 0.03, 0.13, 0.08, 0.13, true);
    } else {
      for (let i = 0; i < 5; i++) batch.box(['timber', 'stone', 'wall'][i % 3], (i - 2) * 0.12, 1.01 + i * 0.045, 0, 0.1, 0.1 + i * 0.09, 0.48, true);
    }
    batch.box('paper', 0, 0.79, -0.448, 0.38, 0.12, 0.009);
    batch.box('ink', 0, 0.8, -0.455, 0.26, 0.014, 0.006);
  }
  function phonePod(): void {
    batch.mark('acoustic-focus-pod');
    batch.box('dark', 0, 0.055, 0, 1.18, 0.11, 1.23, true);
    batch.box('fabric', 0, 1.17, 0.56, 1.18, 2.18, 0.1, true);
    for (const x of [-0.55, 0.55]) batch.box('wall', x, 1.16, 0, 0.08, 2.2, 1.2, true);
    batch.box('wall', 0, 2.25, 0, 1.18, 0.1, 1.24, true);
    batch.box('glass', 0.16, 1.19, -0.6, 0.8, 2.05, 0.025);
    batch.box('metal', 0.44, 1.1, -0.64, 0.025, 0.24, 0.025);
    batch.box('timber', 0, 1.02, 0.24, 0.91, 0.045, 0.37, true);
    batch.at(0, 0.12, -0.13, 0, () => stool(0, 0));
  }
  function executiveSuite(): void {
    batch.mark('executive-desk', 'visitor-chairs', 'desk-writing-pad');
    table(1.95, 0.88, 0.78);
    for (const sx of [-0.72, 0.72]) batch.at(sx, 0, 0.02, 0, () => cabinet(0.43, 0.7, 0.62));
    batch.box('dark', 0, .7875, 0, .69, .015, .4, true);
    stationery(-.62, .78, .08);
    chair(0, 0.86, 0, true, 'accent');
    chair(-0.53, -0.9, PI, true); chair(0.53, -0.9, PI, true);
    batch.cyl('metal', .63, .7925, .13, .19, .025);
    batch.rod('copper', [.63, .805, .13], [.63, 1.22, .13], .018);
    batch.box('wall', 0.63, 1.23, 0.08, 0.29, 0.06, 0.18, true);
  }
  function electricalPanel(ups = false): void {
    batch.mark(ups ? 'ups-battery-cabinet' : 'electrical-service-panels');
    const w = ups ? 0.88 : 1.65, h = ups ? 1.35 : 2.08;
    cabinet(w, h, 0.65);
    for (let j = 0; j < 2; j++) {
      const x = (j - 0.5) * w * 0.46;
      batch.box('screen', x, h * 0.75, -0.357, 0.22, 0.13, 0.025);
      batch.box('warning', x, h * 0.55, -0.36, 0.14, 0.13, 0.012);
      for (let i = 0; i < 5; i++) batch.box('ink', x, 0.26 + i * 0.045, -0.36, w * 0.32, 0.014, 0.014);
    }
    batch.box('metal', 0, h + 0.08, 0.13, w + 0.08, 0.12, 0.25);
    for (let i = 0; i < 5; i++) batch.box(i % 2 ? 'warning' : 'ink', -w / 2 + 0.13 + i * w / 5, 0.012, -0.51, 0.12, 0.015, 0.1);
  }
  function pipeSkid(): void {
    batch.mark('pipework-valves', 'pump-motor');
    batch.box('metal', 0, 0.08, 0, 1.75, 0.16, 0.76);
    for (const x of [-0.57, 0.57]) {
      batch.rod('metal', [x, 0.19, 0.12], [x, 1.9, 0.12], 0.14);
      batch.ring('copper', x, 1.08, -0.04, 0.28);
      batch.rod('metal', [x, 1.08, -0.07], [x, 1.08, 0.16], 0.04);
      batch.rod('copper', [x - 0.1, 1.08, -0.065], [x + 0.1, 1.08, -0.065], 0.016);
      batch.box('metal', x, 0.36, -0.05, 0.38, 0.28, 0.4, true);
      batch.cyl('dark', x, 0.64, -0.05, 0.25, 0.27);
    }
    batch.rod('metal', [-0.57, 1.88, 0.12], [0.57, 1.88, 0.12], 0.14);
  }
  function crac(): void {
    batch.mark('crac-air-handler', 'return-air-louvres');
    cabinet(1.06, 2.14, 0.76);
    for (let i = 0; i < 14; i++) batch.box('ink', 0, 0.35 + i * 0.09, -0.41, 0.87, 0.025, 0.025);
    batch.box('screen', 0.22, 1.91, -0.411, 0.24, 0.12, 0.018);
    batch.box('metal', 0, 2.19, 0.06, 0.75, 0.1, 0.52);
  }
  function servingBar(): void {
    batch.mark('serving-bar', 'crockery-food-domes');
    cabinet(2.25, 0.95, 0.72);
    batch.box('stone', 0, 0.99, 0, 2.35, 0.07, 0.81, true);
    for (let i = 0; i < 3; i++) {
      const x = -0.72 + i * 0.72;
      batch.cyl('metal', x, 1.047, 0, 0.45, 0.025);
      batch.ball('ceramic', x, 1.08, 0, 0.42, 0.21, 0.42);
      batch.ball('metal', x, 1.19, 0, 0.045, 0.045, 0.045);
    }
    for (let i = 0; i < 4; i++) batch.cyl('ceramic', -0.88, 1.043 + i * 0.014, -0.22, 0.2, 0.012);
  }
  function diningSet(): void {
    table(1.35, 0.85);
    chair(-0.4, -0.83, PI); chair(0.4, -0.83, PI);
    chair(-0.4, 0.83); chair(0.4, 0.83);
    for (const x of [-0.4, 0.4]) for (const z of [-0.24, 0.24]) {
      batch.cyl('ceramic', x, .768, z, .24, .016);
      batch.box('metal', x + .18, .766, z, .017, .012, .18);
    }
    batch.cyl('ceramic', 0, .83, 0, .12, .14);
    batch.ball('plant', 0, .97, 0, .2, .17, .2);
  }
  function seminarRound(): void {
    batch.mark('round-seminar-table');
    batch.cyl('metal', 0, 0.055, 0, 0.73, 0.11);
    batch.cyl('metal', 0, 0.41, 0, 0.13, 0.66);
    batch.cyl('timber', 0, 0.76, 0, 1.52, 0.07);
    for (let i = 0; i < 6; i++) { const a = i * PI / 3; chair(Math.sin(a) * 1.12, Math.cos(a) * 1.12, a, true); }
    stationery(0, 0.8, 0); cup(0.4, 0.8, 0.17);
  }
  function seminarU(): void {
    batch.mark('u-shaped-seminar-table');
    for (const sx of [-1, 1]) {
      batch.at(sx * 0.98, 0, 0.14, 0, () => table(0.62, 2.16));
      chair(sx * 1.69, -0.45, sx < 0 ? -PI / 2 : PI / 2, true);
      chair(sx * 1.69, 0.45, sx < 0 ? -PI / 2 : PI / 2, true);
    }
    batch.at(0, 0, -1.24, 0, () => table(2.6, 0.62));
    chair(-0.5, -1.93, PI, true); chair(0.5, -1.93, PI, true);
    cup(-.94, .76, .24); book(.94, .7875, -.21, .28, 'bookClay', true);
  }
  function lectern(): void {
    batch.mark('lectern', 'podium-microphone');
    batch.box('metal', 0, 0.035, 0, 0.58, 0.07, 0.49, true);
    batch.box('timber', 0, 0.54, 0.02, 0.4, 1.02, 0.3, true);
    batch.box('stone', 0, 1.08, 0, 0.62, 0.07, 0.48, true);
    batch.box('paper', 0, 1.125, 0, 0.26, 0.012, 0.29);
    batch.rod('dark', [0.2, 1.12, 0.11], [0.16, 1.38, 0.02], 0.013);
    batch.ball('dark', 0.16, 1.39, 0.01, 0.027, 0.04, 0.06);
  }
  function stage(w: number, d: number): void {
    batch.mark('auditorium-stage', 'projection-screen', 'stage-step-speakers');
    const screenW = Math.min(6.2, w - 0.8), rear = -d / 2 + 0.2;
    batch.box('timber', 0, 0.17, -0.14, w, 0.34, d - 0.28, true);
    batch.box('timber', 0, 0.085, d / 2 - 0.2, w * 0.62, 0.17, 0.4, true);
    batch.box('metal', 0, 0.175, d / 2 - 0.045, w * 0.62, 0.012, 0.045);
    batch.box('dark', 0, 1.84, rear, screenW, 2.04, 0.09);
    batch.box('paper', 0, 1.84, rear + 0.055, screenW - 0.15, 1.88, 0.025);
    batch.box('accent', -screenW * 0.12, 2.1, rear + 0.075, screenW * 0.5, 0.035, 0.01);
    batch.box('ink', 0, 1.7, rear + 0.075, screenW * 0.67, 0.018, 0.01);
    batch.at(-w * 0.32, 0.34, 0.23, 0, lectern);
    for (const sign of [-1, 1]) {
      const x = sign * (w / 2 - 0.24);
      batch.box('mineral', sign * (w / 2 - 0.06), 1.4, rear + 0.04, 0.12, 2.15, 0.2);
      batch.box('dark', x, 0.96, rear + 0.28, 0.22, 1.18, 0.28, true);
      for (let i = 0; i < 7; i++) batch.box('ink', x, 0.52 + i * 0.13, rear + 0.43, 0.16, 0.025, 0.015);
    }
  }
  function trainingDesk(): void {
    batch.at(0, 0, -0.3, 0, () => table(1.42, 0.58));
    chair(-0.36, 0.43); chair(0.36, 0.43);
    stationery(-.3, .76, -.3); book(.4, .7875, -.3, .28, 'bookSage', true);
  }
  function auditoriumSeat(): void {
    batch.mark('auditorium-folding-seat');
    for (const x of [-0.23, 0.23]) batch.box('metal', x, 0.25, 0.06, 0.055, 0.5, 0.07);
    batch.box('fabric', 0, 0.48, -0.02, 0.51, 0.13, 0.48, true);
    batch.box('fabric', 0, 0.87, 0.22, 0.52, 0.68, 0.14, true);
    batch.mark('auditorium-seat-hinges', 'seat-back-shell', 'floor-fixing-plates');
    batch.box('timber', 0, .88, .3, .49, .62, .035, true);
    for (const x of [-.23, .23]) {
      batch.box('metal', x, .018, .06, .12, .036, .24, true);
      batch.shape(primitive.cylinder, 'metal', x, .48, .14, .075, .06, .075, 0, 0, PI / 2);
      for (const z of [-.02, .14]) batch.cyl('dark', x, .039, z, .018, .007);
    }
    batch.box('wall', 0, 1.08, .305, .105, .046, .009, true);
    for (const x of [-0.31, 0.31]) {
      batch.box('metal', x, 0.54, 0.04, 0.04, 0.32, 0.06);
      batch.box('timber', x, 0.71, 0.01, 0.08, 0.055, 0.48, true);
    }
  }

  /** Only these returned transforms are drawn/registered as device workstations. */
  function addWorkstations(count: number, control = false): void {
    const angles = flip ? [PI / 2, 0] : [0, PI / 2];
    let added = 0;
    for (const [bayIndex, b] of bays.entries()) {
      if (added >= count) break;
      const limit = Math.min(count, added + Math.ceil((count - added) / (bays.length - bayIndex)));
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
          if (reserve('workstation', x, z, 1.65, 2.04, angle)) { workstations.push({ x, z, rotY: angle }); added++; }
        }
      }
    }
    // Fallback handles an irregular bay with a perimeter cabinet already fitted.
    while (added < count) {
      const p = find('workstation', 1.65, 2.04, () => {}, control ? 'front' : 'center');
      if (!p) break;
      workstations.push({ x: p.x, z: p.z, rotY: p.w > 1.9 ? PI / 2 : 0 }); added++;
    }
  }
  function rowSeating(auditorium: boolean): void {
    const faceSouth = flip;
    const ordered = [...bays].sort((a, b) => (faceSouth ? -1 : 1) * (a.z0 - b.z0));
    for (let bayIndex = 0; bayIndex < ordered.length; bayIndex++) {
      const b = ordered[bayIndex], firstBay = bayIndex === 0;
      const cx = (b.x0 + b.x1) / 2, front = faceSouth ? b.z1 : b.z0;
      const dir = faceSouth ? -1 : 1, ry = faceSouth ? PI : 0;
      if (auditorium && firstBay) {
        const stageW = Math.max(3.5, Math.min(8.6, width(b) - 1.6));
        place('stage-screen-lectern', cx, front + dir * 1.38, stageW + 0.08, 2.72, () => stage(stageW, 2.6), ry);
      } else if (!auditorium && firstBay) {
        place('training-projection-wall', cx, front + dir * 0.3, Math.min(2.5, width(b) - 0.08), 0.5,
          () => { batch.at(0, 0, 0, PI, () => screen(Math.min(2.3, width(b) - 0.24), 1.27, 1.6)); batch.box('metal', 0, 0.82, 0, 0.05, 1.63, 0.05); batch.box('metal', 0, 0.045, 0, 1.2, 0.05, 0.4); }, ry);
        place('training-lectern', b.x0 + 0.42, front + dir * 1.1, 0.74, 0.67, lectern, ry);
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
            place(auditorium ? 'auditorium-seat' : 'training-desk-pair', x, z, seatW, seatD,
              auditorium ? auditoriumSeat : trainingDesk, ry);
          }
        } else {
          // Small seminar-sized classrooms retain the independent side route.
          place(auditorium ? 'auditorium-seat' : 'training-desk-pair', cx, z, seatW, seatD,
            auditorium ? auditoriumSeat : trainingDesk, ry);
        }
      }
    }
  }
  function rackLayout(): void {
    find('crac', 1.18, 0.94, crac, 'back', false);
    find('rack-service-cabinet', 1.35, 0.62, () => { cabinet(1.24, 0.95, 0.49); stationery(0, 0.99, 0); }, 'right', false);
    for (const b of bays) {
      const cols = Math.max(1, Math.floor((width(b) - 0.5) / 1.2));
      const startX = (b.x0 + b.x1) / 2 - (cols - 1) * 0.6;
      let row = 0;
      for (let z = b.z0 + 1.25; z + 0.4 <= b.z1 - 0.55; z += row % 2 ? 2.2 : 2.5, row++) {
        const ry = row % 2 === 0 ? 0 : PI;
        const accepted: number[] = [];
        for (let col = 0; col < cols; col++) {
          const x = startX + col * 1.2;
          if (reserve('rack', x, z, 1, 0.8, ry)) { racks.push({ x, z, rotY: ry }); accepted.push(x); }
        }
        if (!accepted.length) continue;
        const lo = Math.min(...accepted) - 0.5, hi = Math.max(...accepted) + 0.5, trayW = hi - lo;
        place('overhead-cable-tray', (lo + hi) / 2, z, trayW, 0.38, () => {
          batch.mark('ladder-cable-tray', 'bundled-cables');
          for (const zz of [-0.17, 0.17]) batch.box('metal', 0, 2.63, zz, trayW, 0.075, 0.035);
          for (let x = -trayW / 2 + 0.1; x < trayW / 2; x += 0.28) batch.box('metal', x, 2.6, 0, 0.025, 0.035, 0.36);
          for (const zz of [-0.075, 0.025, 0.09]) batch.box('ink', 0, 2.67, zz, trayW - 0.08, 0.025, 0.026);
          for (const x of [-trayW / 2 + 0.12, trayW / 2 - 0.12]) batch.box('metal', x, 2.82, 0, 0.025, 0.32, 0.025);
        }, 0, false);
        const aisleZ = z + (row % 2 === 0 ? 1.25 : 1.1);
        place(row % 2 === 0 ? 'cold-aisle-marking' : 'hot-aisle-marking', (lo + hi) / 2, aisleZ, trayW, 0.32, () => {
          for (let x = -trayW / 2 + 0.16; x < trayW / 2 - 0.05; x += 0.38) {
            batch.box(row % 2 === 0 ? 'bookSage' : 'warning', x, 0.008, 0, 0.16, 0.012, 0.16);
            batch.box('paper', x, 0.016, 0, 0.025, 0.006, 0.12);
          }
        }, 0, false);
      }
    }
  }

  switch (room.kind) {
    case 'reception': {
      find('reception-desk', 2.85, 1.23, () => {
        batch.mark('reception-slat-front', 'accessible-counter');
        cabinet(2.55, 0.99, 0.76);
        batch.box('stone', 0, 1.07, 0, 2.75, 0.08, 0.86, true);
        for (let i = 0; i < 15; i++) batch.box('timber', -1.16 + i * 0.165, 0.55, -0.414, 0.055, 0.76, 0.04, true);
        batch.box('white', 0.85, 0.8, -0.45, 0.72, 0.055, 0.27, true);
        stationery(-0.6, 1.12, 0.02);
        batch.cyl('ceramic', 0.69, 1.23, 0.05, 0.16, 0.23);
        batch.ball('plant', 0.69, 1.42, 0.05, 0.27, 0.21, 0.27);
      }, flip ? 'left' : 'back');
      find('reception-information-wall', 2.05, 0.36, infoWall, 'right', false);
      for (let i = 0; i < Math.max(1, Math.min(3, Math.floor(area / 42))); i++) addLounge(i % 2 ? 'center' : 'front', true);
      addPlant();
      break;
    }
    case 'exhibition': {
      find('exhibition-story-board', 2.08, 0.44, () => board(1.95), 'back', false);
      const count = Math.max(2, Math.min(10, Math.floor(area / 12)));
      for (let i = 0; i < count; i++) find(`model-plinth-${i + 1}`, 1.12, 1.12, () => modelPlinth(i), i % 2 ? 'front' : 'center', false);
      find('exhibition-sample-panel', 1.86, 0.45, () => board(1.73, true), 'right', false);
      find('gallery-bench', 1.55, 0.55, () => { legs(1.42, 0.46, 0.4); batch.box('timber', 0, 0.46, 0, 1.5, 0.12, 0.5, true); }, 'left');
      addPlant(); break;
    }
    case 'cafe': {
      find('coffee-bar-and-machine', 2.68, 0.99, () => coffeeBar(), 'back', false);
      find('coffee-back-cabinet', 1.76, 0.61, () => { cabinet(1.65, 1.35, 0.5, true); for (let i = 0; i < 4; i++) cup(-0.53 + i * 0.34, 1.38, 0); }, 'right', false);
      for (let i = 0; i < Math.max(1, Math.min(6, Math.floor(area / 13))); i++) find('cafe-table-chairs', 2.05, 1.32, () => cafeTable(), i % 2 ? 'front' : 'center');
      addPlant(); break;
    }
    case 'lounge': {
      for (let i = 0; i < Math.max(1, Math.min(4, Math.floor(area / 34))); i++) addLounge(i % 2 ? 'front' : 'center', width(bays[0] ?? bounds) < 3.2);
      find('lounge-media-credenza', 2.05, 0.6, displayWall, 'back', false);
      find('reading-armchair-side-table', 1.75, 1.18, () => {
        batch.at(-0.34, 0, 0, 0, () => sofa(0.98));
        batch.at(0.57, 0, -0.04, 0, () => { table(0.42, 0.44, 0.46, 'stone'); cup(0, 0.47, 0); });
      }, 'front');
      addPlant(); find('lounge-magazine-shelves', 1.18, 0.49, () => cabinet(1.08, 0.78, 0.39, true), 'left'); break;
    }
    case 'work': {
      find('stationery-storage', 1.76, 0.66, () => { cabinet(1.65, 1.06, 0.53); stationery(-0.42, 1.1, 0); book(0.29, 1.11, 0, 0.28, 'bookSage', true); }, 'back', false);
      find('work-whiteboard', 1.8, 0.46, () => board(), 'right', false);
      if (area > 35) find('phone-focus-pod', 1.32, 1.4, phonePod, flip ? 'left' : 'front', false);
      addWorkstations(Math.max(1, Math.min(12, Math.floor(area / 8.5))));
      addPlant(); break;
    }
    case 'meeting': {
      const length = area > 58 && variant % 3 !== 1 ? 3 : 2.1;
      find('meeting-table-chairs', 2.67, length + 1.5, () => meetingTable(length), 'center');
      find('meeting-display-credenza', 2.05, 0.59, displayWall, 'back', false);
      find('meeting-whiteboard', 1.65, 0.45, () => board(1.5), 'right', false);
      addPlant(); break;
    }
    case 'studio': {
      find('creative-workbench', 2.3, 1.86, creativeBench, flip ? 'front' : 'center');
      find('studio-sample-wall', 2.03, 0.44, () => board(1.9, true), 'back', false);
      find('studio-material-drawers', 1.62, .6, () => { partsCabinet(); book(-.32, 1.2275, 0, .28, 'bookClay', true); }, 'left', false);
      addWorkstations(Math.max(1, Math.min(4, Math.floor(area / 24))));
      for (let i = 1; i < Math.max(1, Math.min(4, Math.floor(area / 34))); i++) find('additional-model-workbench', 2.3, 1.86, creativeBench, i % 2 ? 'front' : 'center');
      addPlant(); break;
    }
    case 'library': {
      for (let i = 0; i < Math.max(2, Math.min(8, Math.floor(area / 16))); i++) find('library-bookcase', 1.62, 0.48, () => bookcase(), (['back', 'right', 'left'] as Edge[])[i % 3]);
      for (let i = 0; i < Math.max(1, Math.min(4, Math.floor(area / 32))); i++) find('reading-table-chairs', 2.65, 3, () => { meetingTable(1.5, 1.1, false); book(0, .7875, 0, .28, 'bookClay', true); }, i % 2 ? 'front' : 'center');
      find('library-catalog-cabinet', 1.35, 0.59, () => { cabinet(1.24, 0.98, 0.47); stationery(0, 1.02, 0); }, 'front', false);
      addPlant(); break;
    }
    case 'training': {
      rowSeating(false);
      find('training-supply-cabinet', 1.43, 0.59, () => cabinet(1.32, 0.95, 0.46), 'front', false);
      find('training-mobile-whiteboard', 1.65, 0.44, () => board(1.5), 'right', false); break;
    }
    case 'executive': {
      find('executive-desk-and-visitor-chairs', 2.44, 2.64, executiveSuite, flip ? 'front' : 'center');
      find('executive-bookcase', 1.62, 0.49, () => bookcase(), 'back', false);
      addLounge('front', true); addPlant(); break;
    }
    case 'lab': {
      find('laboratory-workbench', 2.38, 2.04, labBench, 'center');
      if (variant % 3 === 0) find('fume-hood', 1.66, 0.95, fumeHood, 'back', false);
      else find('environmental-test-instrument', 1.4, 1.08, testChamber, 'back', false);
      find('laboratory-storage', 1.51, 0.61, () => cabinet(1.39, 1.84, 0.48), 'right', false);
      for (let i = 1; i < Math.max(1, Math.min(5, Math.ceil(area / 25))); i++) find(`laboratory-workbench-${i + 1}`, 2.38, 2.04, labBench, i % 2 ? 'front' : 'center');
      find('lab-procedure-board', 1.5, 0.43, () => board(1.36), 'left', false); break;
    }
    case 'workshop': {
      for (let i = 0; i < Math.max(1, Math.min(5, Math.ceil(area / 25))); i++) find('workshop-model-worktable', 2.35, 1.17, workshopBench, i % 2 ? 'front' : 'center');
      find('workshop-tool-wall', 2.06, 0.43, toolWall, 'back', false);
      find('workshop-parts-cabinet', 1.61, 0.59, () => cabinet(1.5, 1.2, 0.47), 'right', false);
      find('prototype-trolley', 1.11, 0.86, () => {
        batch.mark('trolley-castors');
        for (const x of [-0.38, 0.38]) for (const z of [-0.27, 0.27]) batch.ball('dark', x, 0.09, z, 0.11, 0.16, 0.11);
        batch.box('metal', 0, 0.25, 0, 0.93, 0.045, 0.67);
        legs(0.94, 0.68, 0.8); batch.box('timber', 0, 0.84, 0, 0.97, 0.06, 0.72, true);
        batch.box('white', 0, 1, 0, 0.57, 0.25, 0.4, true);
        batch.cyl('metal', 0.17, 1.17, 0, 0.16, 0.16);
      }, 'front'); break;
    }
    case 'rack': rackLayout(); break;
    case 'noc': {
      find('noc-video-wall', 3.67, 0.64, () => {
        batch.mark('noc-display-matrix');
        batch.box('timber', 0, 1.29, 0.15, 3.55, 2.4, 0.18, true);
        for (let row = 0; row < 2; row++) for (let col = 0; col < 3; col++) batch.at((col - 1) * 1.12, 0, 0, 0,
          () => screen(1.07, 0.67, 1.03 + row * 0.72));
        cabinet(3.38, 0.49, 0.45);
      }, 'back', false);
      find('noc-radio-control-credenza', 1.85, 0.67, () => {
        cabinet(1.72, 0.84, 0.53);
        for (let i = 0; i < 3; i++) {
          batch.box('dark', -0.5 + i * 0.5, 0.93, 0, 0.28, 0.11, 0.24, true);
          for (let j = 0; j < 3; j++) batch.box('metal', -0.57 + i * 0.5 + j * 0.06, 0.995, -0.02, 0.025, 0.015, 0.08);
        }
      }, 'right', false);
      addWorkstations(Math.max(2, Math.min(16, Math.floor(area / 10))), true);
      addPlant('front'); break;
    }
    case 'utility': {
      if (/样本/.test(room.title)) {
        for (let i = 0; i < Math.max(3, Math.min(6, Math.floor(area / 14))); i++) find('sample-storage-cabinet', 1.51, 0.61, () => {
          cabinet(1.39, 1.84, 0.48, true);
          for (let row = 0; row < 3; row++) for (let col = 0; col < 5; col++) {
            batch.cyl('ceramic', (col - 2) * .23, .42 + row * .48, -.02, .10, .22);
            batch.cyl('ink', (col - 2) * .23, .54 + row * .48, -.02, .11, .025);
          }
        }, (['back', 'right', 'left'] as Edge[])[i % 3], false);
        find('sample-test-and-record-bench', 2.38, 2.04, labBench, 'center');
        find('sample-controlled-storage', 1.4, 1.08, testChamber, 'front', false);
      } else if (/零件|备品/.test(room.title)) {
        for (let i = 0; i < Math.max(3, Math.min(6, Math.floor(area / 15))); i++) find('parts-storage-drawers', 1.61, .59, partsCabinet, (['back', 'right', 'left'] as Edge[])[i % 3], false);
        find('parts-tool-wall', 2.06, .43, toolWall, 'back', false);
        find('parts-inspection-workbench', 2.35, 1.17, workshopBench, 'center');
      } else if (/活动/.test(room.title)) {
        for (let i = 0; i < Math.max(3, Math.min(6, Math.floor(area / 15))); i++) find('backstage-av-flight-case', 1.3, .85, () => {
          batch.box('dark', 0, .49, 0, 1.12, .8, .7, true);
          for (const y of [.13, .85]) batch.box('metal', 0, y, 0, 1.16, .035, .74);
          for (const x of [-.42, .42]) for (const z of [-.25, .25]) batch.ball('dark', x, .08, z, .11, .14, .11);
          batch.box('metal', 0, .51, -.36, .28, .08, .025);
        }, i % 2 ? 'front' : 'back', false);
        find('backstage-preparation-workbench', 2.35, 1.17, workshopBench, 'center');
        find('backstage-supply-storage', 1.61, .59, () => cabinet(1.5, 1.2, .47), 'right', false);
      } else {
        for (let i = 0; i < Math.max(1, Math.min(3, Math.floor(area / 30))); i++) find('facility-service-panels', 1.85, 1.16, () => electricalPanel(), i % 2 ? 'left' : 'back', false);
        find('facility-pump-pipework', 1.92, 0.96, pipeSkid, 'right', false);
        find('ups-battery-unit', 1.07, 1.16, () => electricalPanel(true), 'left', false);
        find('maintenance-workbench', 2.35, 1.17, workshopBench, 'front');
      }
      find('safety-procedure-board', 1.45, 0.42, () => board(1.3), 'back', false); break;
    }
    case 'auditorium': {
      rowSeating(true);
      find('auditorium-av-control-cabinet', 1.7, 0.64, () => { cabinet(1.56, 1.02, 0.51); stationery(0, 1.06, 0); }, 'front', false);
      find('auditorium-program-board', 1.6, 0.43, () => board(1.45), 'right', false); break;
    }
    case 'dining': {
      find('dining-serving-bar', 2.52, 1, servingBar, 'back', false);
      for (let i = 0; i < Math.max(1, Math.min(6, Math.floor(area / 15))); i++) find('dining-table-four-chairs', 1.87, 2.46, diningSet, i % 2 ? 'front' : 'center');
      find('dining-crockery-cabinet', 1.45, 0.62, () => { cabinet(1.3, 1.1, 0.49); for (let i = 0; i < 3; i++) cup(-0.4 + i * 0.4, 1.14, 0); }, 'right', false);
      addPlant(); break;
    }
    case 'seminar': {
      const useU = variant % 3 === 0 && bays.some(b => width(b) > 4.1 && depth(b) > 4.3);
      const primary = useU ? find('u-seminar-table-chairs', 4.06, 4.45, seminarU, 'center', false) : undefined;
      if (!primary) find('round-seminar-table-chairs', 3.05, 3.05, seminarRound, 'center', false);
      find('seminar-presentation-credenza', 2.05, 0.59, displayWall, 'back', false);
      find('seminar-discussion-board', 1.7, 0.45, () => board(1.55), 'right', false);
      addPlant(); break;
    }
  }

  // Compact, independently reserved supplements keep small rooms useful without
  // shrinking any furniture or drawing on top of failed reservations.
  if (placements.filter(p => p.blocking !== false).length < 3) {
    find('compact-storage', 0.97, 0.5, () => cabinet(0.86, 0.94, 0.38, true), 'back', false);
    addPlant('front');
  }
  const mats = materials(palette);
  for (const mesh of batch.merger.build(key => mats[key] ?? MAT.white)) {
    mesh.castShadow = mesh.name !== 'glass' && mesh.name !== 'rug';
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  group.userData.detailKinds = [...batch.kinds];
  group.userData.roomKind = room.kind;
  group.userData.variant = variant;
  group.userData.placements = placements;
  group.userData.circulation = routes;
  group.userData.furnitureBays = bays;
  return { group, workstations, racks, placements };
}
