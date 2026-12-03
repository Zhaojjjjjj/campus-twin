/** 按逐层平面装配建筑内壳：分区地面、真实门洞、踢脚、剖切墙和固定核心筒。 */
import * as THREE from 'three';
import type { BuildingCfg } from '../config/campus';
import type { InteriorPlan, PlannedRoom } from './interior-plan';
import { GeoMerger, MAT, m4, makeShaftDoor } from './props';
import { makeLabel } from './labels';
import { surfaceMaterial } from './surfaces';

export interface InteriorDoor { id: string; title: string; roomId?: string; x: number; z: number; ry: number; width: number }
export function buildInteriorArchitecture(b: BuildingCfg, plan: InteriorPlan) {
  const group = new THREE.Group(); group.name = 'floor-architecture';
  const fixed = new GeoMerger(), walls = new GeoMerger();
  const top = 0.3, wallH = b.floorH - 0.55;
  const inX = b.w / 2 - 0.3, inZ = b.d / 2 - 0.3, coreX = plan.coreX;
  const palette = plan.palette;
  const materials: Record<string, THREE.Material> = {
    wall: new THREE.MeshStandardMaterial({ color: palette.wall, roughness: 0.92 }),
    stone: MAT.slabSide, trim: MAT.mullion, timber: new THREE.MeshStandardMaterial({ color: palette.timber, roughness: 0.8 }),
    accent: new THREE.MeshStandardMaterial({ color: palette.accent, roughness: 0.8 }),
    white: MAT.white, metal: MAT.metal, plant: MAT.plant,
    glass: new THREE.MeshPhysicalMaterial({ color: 0xb6cbc5, transparent: true, opacity: 0.16, roughness: 0.28, metalness: 0.05, depthWrite: false, side: THREE.DoubleSide })
  };
  const cube = new THREE.BoxGeometry(1, 1, 1);
  const block = (merger: GeoMerger, key: string, x: number, y: number, z: number, w: number, h: number, d: number) => merger.add(cube, m4(x, y, z, 0, w, h, d), key);
  const floorMaterial = surfaceMaterial(b.kind === 'datacenter' ? 'technical' : 'interior', b.w - 0.7, b.d - 0.7);
  const finish = new THREE.Mesh(new THREE.BoxGeometry(b.w - 0.7, 0.02, b.d - 0.7), floorMaterial);
  finish.name = 'floor-finish'; finish.position.y = top - 0.01; finish.receiveShadow = true; group.add(finish);
  const slab = new THREE.Mesh(new THREE.BoxGeometry(b.w, 0.25, b.d), MAT.slab);
  slab.position.y = 0.125; slab.receiveShadow = true; group.add(slab);
  for (const sign of [-1, 1]) {
    block(fixed, 'trim', 0, top + 0.035, sign * inZ, b.w - 0.5, 0.07, 0.12);
    block(fixed, 'trim', sign * inX, top + 0.035, 0, 0.12, 0.07, b.d - 0.5);
  }
  const glassH = wallH;
  block(walls, 'glass', 0, top + glassH / 2, -inZ, b.w - 0.6, glassH, 0.025);
  block(walls, 'glass', 0, top + glassH / 2, inZ, b.w - 0.6, glassH, 0.025);
  block(walls, 'glass', -inX, top + glassH / 2, 0, 0.025, glassH, b.d - 0.6);
  block(walls, 'glass', inX, top + glassH / 2, 0, 0.025, glassH, b.d - 0.6);
  for (let x = -inX; x <= inX + 0.01; x += (inX * 2) / Math.round(inX * 2 / 2.1)) for (const z of [-inZ, inZ]) block(walls, 'trim', x, top + glassH / 2, z, 0.045, glassH, 0.06);
  for (let z = -inZ; z <= inZ + 0.01; z += (inZ * 2) / Math.round(inZ * 2 / 2.1)) for (const x of [-inX, inX]) block(walls, 'trim', x, top + glassH / 2, z, 0.06, glassH, 0.045);

  const doors: InteriorDoor[] = [];
  const seen = new Set<string>();
  function wall(x0: number, z0: number, x1: number, z1: number, glass = false) {
    const w = Math.abs(x1 - x0), d = Math.abs(z1 - z0), length = Math.max(w, d);
    if (length < 0.05) return;
    const key = [x0, z0, x1, z1, Number(glass)].map(n => n.toFixed(3)).join(':'); if (seen.has(key)) return; seen.add(key);
    const x = (x0 + x1) / 2, z = (z0 + z1) / 2;
    block(walls, 'wall', x, top + (glass ? 0.38 : wallH) / 2, z, Math.max(0.12, w), glass ? 0.38 : wallH, Math.max(0.12, d));
    if (glass) {
      block(walls, 'glass', x, top + 0.38 + (wallH - 0.38) / 2, z, Math.max(0.025, w), wallH - 0.38, Math.max(0.025, d));
      for (let offset = 0; offset <= length; offset += 1.4) block(walls, 'trim', w > d ? x0 + offset : x, top + wallH / 2, w > d ? z : z0 + offset, 0.035, wallH, 0.035);
    }
    // 踢脚与收口留在完成面，剖切时不把这些细节缩扁。
    block(fixed, 'timber', x, top + 0.055, z, Math.max(0.14, w), 0.11, Math.max(0.14, d));
  }
  const doorAngle = { north: Math.PI, south: 0, east: Math.PI / 2, west: -Math.PI / 2 };
  const left = -inX + 0.32, bottom = -inZ + 0.32, far = inZ - 0.32;
  plan.rooms.forEach((r, i) => {
    const w = r.x1 - r.x0, d = r.z1 - r.z0;
    const technical = ['lab','workshop','rack','utility'].includes(r.kind);
    const carpet = ['work','meeting','seminar','executive','library','noc'].includes(r.kind);
    const zoneMat = surfaceMaterial(technical ? 'technical' : 'interior', w, d).clone();
    if (carpet) zoneMat.color.setHex(palette.floor);
    if (technical) zoneMat.color.setHex(0xe7ede6);
    const zone = new THREE.Mesh(new THREE.BoxGeometry(w, 0.018, d), zoneMat);
    zone.name = `room-floor-${r.id}`; zone.position.set((r.x0 + r.x1) / 2, top + 0.01, (r.z0 + r.z1) / 2); zone.receiveShadow = true; group.add(zone);
    const transparent = ['work','studio','meeting','seminar','noc'].includes(r.kind);
    const gap = r.door.width / 2 + 0.065;
    const edges: [PlannedRoom['door']['side'], number, number, number, number][] = [
      ['north',r.x0 - 0.08,r.z0 - 0.06,r.x1 + 0.08,r.z0 - 0.06], ['south',r.x0 - 0.08,r.z1 + 0.06,r.x1 + 0.08,r.z1 + 0.06],
      ['west',r.x0 - 0.08,r.z0 - 0.06,r.x0 - 0.08,r.z1 + 0.06], ['east',r.x1 + 0.08,r.z0 - 0.06,r.x1 + 0.08,r.z1 + 0.06]
    ];
    for (const [side,x0,z0,x1,z1] of edges) {
      if ((side === 'west' && r.x0 <= left + 0.01) || (side === 'north' && r.z0 <= bottom + 0.01) || (side === 'south' && r.z1 >= far - 0.01)) continue;
      if (side === r.door.side) {
        if (side === 'north' || side === 'south') { wall(x0,z0,r.door.x-gap,z1,transparent); wall(r.door.x+gap,z0,x1,z1,transparent); }
        else { wall(x0,z0,x1,r.door.z-gap,transparent); wall(x0,r.door.z+gap,x1,z1,transparent); }
      } else wall(x0,z0,x1,z1);
    }
    doors.push({ id: `DR${i + 1}`, title: `${r.title}·门`, roomId: r.id, x: r.door.x, z: r.door.z, ry: doorAngle[r.door.side], width: r.door.width });
    block(fixed, 'metal', r.door.x, top + 0.023, r.door.z, ['north','south'].includes(r.door.side) ? r.door.width + 0.12 : 0.18, 0.025, ['north','south'].includes(r.door.side) ? 0.18 : r.door.width + 0.12);
    const label = makeLabel(r.title, { height: 0.72, fontPx: 36, bold: false, bg: 'rgba(249,248,240,0.94)' });
    label.name = `room-label-${r.id}`;
    const dx = r.door.side === 'east' ? -1 : r.door.side === 'west' ? 1 : 0;
    const dz = r.door.side === 'south' ? -1 : r.door.side === 'north' ? 1 : 0;
    label.position.set(r.door.x + dx * 0.65, top + 1.6, r.door.z + dz * 0.75);
    label.material.depthTest = false;
    group.add(label);
  });

  // 固定核心筒：卫生间在北端，双跑楼梯居中，南侧为两个独立电梯井和前室。
  const wc0 = -inZ + 0.25, wc1 = wc0 + 3.3;
  const stair0 = wc1 + 0.35, stair1 = -1.4;
  const doorStairZ = stair1 - 0.8;
  wall(coreX, wc0, coreX, (wc0 + wc1) / 2 - 0.6); wall(coreX, (wc0 + wc1) / 2 + 0.6, coreX, doorStairZ - 0.6);
  wall(coreX, doorStairZ + 0.6, coreX, -1.25); wall(coreX, 1.25, coreX, inZ);
  wall(coreX,wc1,coreX+6.1,wc1); wall(coreX,stair1,coreX+6.1,stair1);
  wall(coreX+6.15,wc0,coreX+6.15,stair1);
  doors.push({ id: 'DR-WC', title: '卫生间门', x: coreX, z: (wc0+wc1)/2, ry: -Math.PI/2, width: 1.05 });
  doors.push({ id: 'DR-S', title: '楼梯间防火门', x: coreX, z: doorStairZ, ry: -Math.PI/2, width: 1.05 });
  for (let i = 0; i < 3; i++) {
    const x = coreX + 1.1 + i * 1.75;
    block(walls, 'wall', x + 0.75, top + 0.95, wc0 + 0.92, 0.055, 1.9, 1.7);
    block(walls, 'timber', x, top + 0.88, wc0 + 1.8, 1.4, 1.76, 0.035);
    block(fixed, 'white', x, top + 0.42, wc0 + 0.38, 0.43, 0.8, 0.18);
    fixed.add(new THREE.CylinderGeometry(0.22,0.17,0.34,16),m4(x,top+0.25,wc0+0.78,0,1,1,1.32),'white');
    block(fixed, 'metal', x, top + 0.83, wc0 + 0.38, 0.07, 0.025, 0.045);
  }
  block(fixed,'timber',coreX+3.3,top+0.55,wc1-0.38,3.5,0.9,0.42);
  block(fixed,'white',coreX+3.3,top+1.02,wc1-0.38,3.65,0.08,0.54);
  for (const x of [coreX+2.3,coreX+4.2]) { fixed.add(new THREE.TorusGeometry(0.16,0.035,6,20).rotateX(Math.PI/2),m4(x,top+1.07,wc1-0.37),'metal'); block(fixed,'metal',x,top+1.21,wc1-0.55,0.035,0.26,0.035); }
  const steps = Math.ceil((b.floorH - top) / 0.34), run = Math.min(steps * 0.28, stair1 - stair0 - 1.05), start = stair0 + 0.25, rise = (b.floorH - top) / (steps * 2);
  for (let i=0;i<steps;i++) {
    block(fixed,'stone',coreX+1.55,top+(i+1)*rise/2,start+(i+0.5)*run/steps,2.35,(i+1)*rise,run/steps+0.012);
    block(fixed,'stone',coreX+4.25,top+(steps+i+1)*rise-0.07,start+(steps-.5-i)*run/steps,2.35,0.14,run/steps+0.012);
    if (i%3===0) {
      block(fixed,'metal',coreX+0.32,top+(i+1)*rise+0.46,start+(i+0.5)*run/steps,0.035,0.92,0.035);
      block(fixed,'metal',coreX+5.48,top+(steps+i+1)*rise+0.46,start+(steps-.5-i)*run/steps,0.035,0.92,0.035);
    }
  }
  block(fixed,'stone',coreX+2.9,top+steps*rise-0.075,start+run+0.4,5.05,0.15,0.8);
  const rail = (x: number, y0: number, z0: number, y1: number, z1: number) => {
    const a = new THREE.Vector3(x,y0,z0), c = new THREE.Vector3(x,y1,z1), direction = c.clone().sub(a);
    const matrix = new THREE.Matrix4().compose(a.add(c).multiplyScalar(.5),new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0,1,0),direction.clone().normalize()),new THREE.Vector3(.027,direction.length(),.027));
    fixed.add(new THREE.CylinderGeometry(1,1,1,10),matrix,'metal');
  };
  rail(coreX+.32,top+rise+.94,start+.5*run/steps,top+steps*rise+.94,start+(steps-.5)*run/steps);
  rail(coreX+5.48,top+(steps+1)*rise+.94,start+(steps-.5)*run/steps,top+steps*2*rise+.94,start+.5*run/steps);
  const shaftDoors: { setOpening(k: number): void; pickId: string }[] = [], shaftStops: {x:number;z:number}[] = [];
  for (const [i,z] of [b.d*0.16,b.d*0.16+2.7].entries()) {
    const x0=coreX+3.2,x1=coreX+6.2;
    wall(x0,z-1.35,x1,z-1.35);wall(x0,z+1.35,x1,z+1.35);wall(x1,z-1.35,x1,z+1.35);
    wall(x0,z-1.35,x0,z-0.64);wall(x0,z+0.64,x0,z+1.35);
    const door=makeShaftDoor(1.1,2.2);door.group.position.set(x0+0.1,top,z);door.group.rotation.y=-Math.PI/2;
    const pickId=`${b.id}-EL${i+1}`;door.group.userData.pick={kind:'asset',id:pickId};group.add(door.group);
    shaftDoors.push({setOpening:door.setOpening,pickId});shaftStops.push({x:x0+1.5,z});
    block(fixed,'accent',x0-0.02,top+2.36,z,0.04,0.15,0.62);
  }
  for (const mesh of fixed.build(k=>materials[k]??MAT.white)) { mesh.name=mesh.name==='trim'?'floor-edge-trim':`interior-fixed-${mesh.name}`;mesh.castShadow=true;mesh.receiveShadow=true;group.add(mesh); }
  const cutaway: THREE.Mesh[]=[];
  for (const mesh of walls.build(k=>materials[k]??MAT.wall)) {mesh.name=`interior-wall-${mesh.name}`;mesh.castShadow=mesh.material!==materials.glass;mesh.receiveShadow=true;group.add(mesh);cutaway.push(mesh);}
  const ceiling=new THREE.Mesh(new THREE.BoxGeometry(b.w-0.7,0.04,b.d-0.7),MAT.ceiling);ceiling.position.y=b.floorH-0.27;group.add(ceiling);
  return {group,doors,shaftDoors,shaftStops,setCutaway(on:boolean){
    ceiling.visible=!on;
    const scale=on?Math.min(0.4,1.15/wallH):1;
    for(const mesh of cutaway){mesh.scale.y=scale;mesh.position.y=top*(1-scale);}
  }};
}
