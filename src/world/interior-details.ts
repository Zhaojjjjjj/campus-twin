/** Architectural fit-out and local contact depth; batched, shared and deliberately non-interactive. */
import * as THREE from 'three';
import type { BuildingCfg } from '../config/campus';
import type { InteriorPlan, PlannedRoom } from './interior-plan';
import type { FurniturePlacement } from './interior-furniture';
import { GeoMerger, MAT, m4 } from './props';
import { furnishingMaterial } from './interior-materials';

const TOP = 0.3;
const cube = new THREE.BoxGeometry(1, 1, 1);
const contactGeometry = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
let contactMaterial: THREE.MeshBasicMaterial | undefined;
const diffuser = new THREE.MeshStandardMaterial({ color: 0xffe7bf, roughness: .65 });
const vent = new THREE.MeshStandardMaterial({ color: 0x45504c, roughness: 0.72, metalness: 0.25 });

function sharedContactMaterial(): THREE.MeshBasicMaterial {
  if (contactMaterial) return contactMaterial;
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = 128;
  const context = canvas.getContext('2d')!, pixels = context.createImageData(128, 128);
  for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) {
    const u = (x + .5) / 64 - 1, v = (y + .5) / 64 - 1;
    const radius = Math.max(Math.abs(u), Math.abs(v));
    const alpha = Math.exp(-3.5 * (u * u + v * v)) * (1 - THREE.MathUtils.smoothstep(radius, .65, 1));
    const i = (y * 128 + x) * 4;
    pixels.data[i] = pixels.data[i + 1] = pixels.data[i + 2] = 255;
    pixels.data[i + 3] = Math.round(alpha * 255);
  }
  context.putImageData(pixels, 0, 0);
  const map = new THREE.CanvasTexture(canvas); map.colorSpace = THREE.SRGBColorSpace;
  contactMaterial = new THREE.MeshBasicMaterial({ color: 0x273b33, map, transparent: true, opacity: .20, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1, toneMapped: false });
  contactMaterial.name = 'interior-soft-contact';
  return contactMaterial;
}

export function buildContactShadows(placements: FurniturePlacement[]): THREE.InstancedMesh {
  const supports = placements.filter(p => p.blocking !== false && p.w > .15 && p.d > .15);
  const mesh = new THREE.InstancedMesh(contactGeometry, sharedContactMaterial(), supports.length);
  mesh.name = 'interior-contact-shadows';
  const dummy = new THREE.Object3D();
  supports.forEach((p, index) => {
    dummy.position.set(p.x, TOP + .035, p.z);
    dummy.rotation.set(0, p.rotY ?? 0, 0);
    dummy.scale.set(p.localW * 1.08, 1, p.localD * 1.08);
    dummy.updateMatrix(); mesh.setMatrixAt(index, dummy.matrix);
  });
  mesh.computeBoundingBox(); mesh.computeBoundingSphere();
  mesh.raycast = () => {}; // This is shading, never an asset or an obstruction to a pointer ray.
  mesh.renderOrder = 1;
  return mesh;
}

export function buildInteriorServices(b: BuildingCfg, plan: InteriorPlan, fixtures: readonly { x: number; z: number; room?: PlannedRoom }[]): THREE.Group {
  const result = new THREE.Group(); result.name = 'interior-architectural-details';
  const ceiling = new THREE.Group(); ceiling.name = 'interior-ceiling-services';
  ceiling.userData.detailKinds = ['linear-diffuser', 'ceiling-cove', 'suspension-rods'];
  const features = new THREE.Group(); features.name = 'interior-feature-walls';
  const top = new GeoMerger(), wall = new GeoMerger();
  const materials: Record<string, THREE.Material> = {
    plaster: furnishingMaterial('plaster', 0xe8e5da), timber: furnishingMaterial('oak', plan.palette.timber),
    fabric: furnishingMaterial('fabric', plan.palette.fabric), metal: MAT.metal, vent, diffuser
  };
  const block = (batch: GeoMerger, material: string, x: number, y: number, z: number, w: number, h: number, d: number) => batch.add(cube, m4(x, y, z, 0, w, h, d), material);
  const y = b.floorH - .36;
  for (const r of plan.rooms) {
    const w = r.x1 - r.x0, d = r.z1 - r.z0;
    const cx = (r.x0 + r.x1) / 2, cz = (r.z0 + r.z1) / 2, back = r.z0 + .25;
    const span = Math.max(.5, w - .6);
    // A perimeter soffit/cove, a recessed twin slot and a warm linear diffuser.
    block(top, 'plaster', cx, y - .04, back, span, .13, .38);
    block(top, 'vent', cx, y - .112, back, Math.min(span - .12, 3.8), .014, .065);
    block(top, 'plaster', cx, y - .12, back, Math.min(span - .12, 3.8), .014, .014);
    block(top, 'diffuser', cx, y - .107, back + .145, span - .12, .018, .022);
    if (r.kind === 'rack' || r.kind === 'utility' || r.kind === 'workshop') {
      // Open ladder tray with small service conduits; no solid lid over the room.
      for (const offset of [-.17, .17]) block(top, 'metal', cx, y - .16, back + .48 + offset, span, .08, .028);
      const rungs = Math.max(2, Math.floor(span / .6));
      for (let i = 0; i <= rungs; i++) block(top, 'metal', cx - span / 2 + i * span / rungs, y - .19, back + .48, .025, .02, .37);
      for (const offset of [-.07, .015, .09]) block(top, 'vent', cx, y - .155, back + .48 + offset, span - .05, .025, .025);
    } else if (['work', 'meeting', 'studio', 'training', 'auditorium', 'seminar'].includes(r.kind)) {
      const count = Math.max(4, Math.min(12, Math.floor(w / .42)));
      const length = Math.min(1.0, d * .13);
      for (let i = 0; i < count; i++) block(top, 'timber', cx + (i - (count - 1) / 2) * .26, y - .17, back + .7, .038, .18, length);
    }
    // Thin, wall-mounted acoustic or timber lining stays outside furniture reservations.
    if (r.door.side !== 'east' && ['meeting','seminar','library','lounge','reception','studio','noc','auditorium'].includes(r.kind)) {
      const lining = Math.min(d - .9, 3.6), count = Math.max(3, Math.floor(lining / .18));
      const acoustic = r.kind === 'auditorium' || r.kind === 'noc';
      for (let i = 0; i < count; i++) block(wall, acoustic ? 'fabric' : 'timber', r.x1 + .002, TOP + 1.5, cz + (i - (count - 1) / 2) * .16, .035, 2.35, acoustic ? .13 : .07);
    }
  }
  // Fixture positions come from floor.ts, including the corridor lights.
  const rows = new Map<string, { z: number; x0: number; x1: number }>();
  for (const fixture of fixtures) {
    const { x, z, room } = fixture;
    for (const side of [-1, 1]) block(top, 'metal', x + side * .22, b.floorH - .27, z, .007, .19, .007);
    const key = `${room?.id ?? 'corridor'}:${z}`;
    const x0 = room ? room.x0 + .2 : x - .38, x1 = room ? room.x1 - .2 : x + .38;
    const row = rows.get(key);
    if (row) { row.x0 = Math.min(row.x0, x0); row.x1 = Math.max(row.x1, x1); }
    else rows.set(key, { z, x0, x1 });
  }
  for (const { z, x0, x1 } of rows.values()) block(top, 'metal', (x0 + x1) / 2, b.floorH - .17, z, x1 - x0, .022, .024);
  for (const [batch, group, prefix] of [[top, ceiling, 'interior-ceiling'], [wall, features, 'interior-lining']] as const) {
    for (const mesh of batch.build(key => materials[key])) {
      mesh.name = `${prefix}-${mesh.name}`;
      mesh.castShadow = mesh.material !== diffuser;
      mesh.receiveShadow = true;
      mesh.raycast = () => {};
      group.add(mesh);
    }
  }
  result.add(ceiling, features);
  return result;
}
