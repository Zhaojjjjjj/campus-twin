/** Shared primitives, materials and merge batching for metre-scale room furniture. */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { GeoMerger, MAT, m4 } from '../props';
import type { InteriorPalette, PlanRect } from '../interior-plan';
import { curvedBackGeometry } from '../furniture-geometry';
import { furnishingMaterial, monitorMaterial } from '../interior-materials';

/** w/d are floor-axis bounds for collision; localW/localD retain the authored footprint. */
export type FurniturePlacement = { kind: string; roomId: string; x: number; z: number; w: number; d: number; localW: number; localD: number; rotY?: number; blocking?: boolean };
export type Workstation = { x: number; z: number; rotY: number };
export type RackPlacement = { x: number; z: number; rotY: number };

export const TOP = 0.3;
export const INSET = 0.24;
export const ENTRY = 1.7;
export const AISLE = 1.2;
export const GAP = 0.16;
export const PI = Math.PI;
export const EPS = 1e-5;
export const primitive = {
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
export function materials(p: InteriorPalette): Record<string, THREE.Material> {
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
export class DetailBatch {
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

export type Edge = 'back' | 'front' | 'left' | 'right' | 'center';
export type Draw = () => void;
export const overlaps = (a: PlanRect, b: PlanRect, gap = 0): boolean =>
  a.x0 < b.x1 + gap - EPS && a.x1 > b.x0 - gap + EPS && a.z0 < b.z1 + gap - EPS && a.z1 > b.z0 - gap + EPS;
export const contains = (a: PlanRect, b: PlanRect): boolean =>
  b.x0 >= a.x0 - EPS && b.x1 <= a.x1 + EPS && b.z0 >= a.z0 - EPS && b.z1 <= a.z1 + EPS;
export const rect = (x: number, z: number, w: number, d: number): PlanRect => ({ x0: x - w / 2, x1: x + w / 2, z0: z - d / 2, z1: z + d / 2 });
export const width = (a: PlanRect) => a.x1 - a.x0;
export const depth = (a: PlanRect) => a.z1 - a.z0;
