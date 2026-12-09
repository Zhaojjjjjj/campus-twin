/** 逐层策划的室内装配与设备状态。空间方案、建筑内壳、家具及数据索引相互独立。 */
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { BuildingCfg } from '../config/campus';
import type { AssetFreshness, AssetInfo, AssetState } from '../data/types';
import { MAT, GeoMerger, makeDoor, makeFireExtinguisher, makeHydrant, makeAlarmPoint, makeExitSign, makeCCTV, makeSensor, type PropHandle, type PropEnv } from './props';
import { createInteriorPlan, type PlannedRoom } from './interior-plan';
import { buildInteriorArchitecture } from './interior-architecture';
import { importedGeometry } from './importedGeometry';
import { furnishRoom, type FurniturePlacement } from './interior-furniture';
import { furnishingMaterial, monitorMaterial } from './interior-materials';
import { buildContactShadows, buildInteriorServices } from './interior-details';

export interface InstPick { mesh: THREE.Object3D; resolve: (i: number) => string }
export interface FloorStatusSummary {
  total: number;
  counts: Record<AssetState['status'], number>;
  stale: number;
}
export interface FloorBuild {
  group: THREE.Group; interior: THREE.Group; imported?: THREE.Group;
  assets: { info: AssetInfo; handle?: PropHandle }[]; instPicks: InstPick[];
  shaftDoors: { setOpening(k: number): void; pickId: string; object: THREE.Group }[];
  shaftStops: { x: number; z: number }[];
  setActive(on: boolean, lighting?: boolean): void; applyState(id: string, state: AssetState): void;
  applyFreshness(id: string, freshness: AssetFreshness): void;
  setStatusLayer(enabled: boolean, exceptionsOnly: boolean): void;
  statusSummary(): FloorStatusSummary;
  setRoomLabelsVisible(visible: boolean): void;
  setRoomFocus(id?: string): void;
  update(dt: number, time: number, env: PropEnv): void;
  dispose(): void;
}
const TOP = 0.3;
const box = (w: number,h: number,d: number) => new THREE.BoxGeometry(w,h,d);
const join = (geometries: THREE.BufferGeometry[]) => mergeGeometries(geometries.map(g => g.index ? g.toNonIndexed() : g))!;
/** Product prototypes are built once, then instanced once per material on each floor. */
function strut(a: THREE.Vector3, b: THREE.Vector3, width: number, depth = width): THREE.BufferGeometry {
  const delta = b.clone().sub(a);
  return box(width, delta.length(), depth)
    .applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), delta.normalize()))
    .translate((a.x + b.x) / 2, (a.y + b.y) / 2, (a.z + b.z) / 2);
}

function workstationTop(): THREE.BufferGeometry {
  // Bevelled timber slab with actual cable openings, rather than dark discs on solid wood.
  const shape = new THREE.Shape(), x = .695, z = .355, r = .025;
  shape.moveTo(-x + r, -z); shape.lineTo(x - r, -z);
  shape.quadraticCurveTo(x, -z, x, -z + r); shape.lineTo(x, z - r);
  shape.quadraticCurveTo(x, z, x - r, z); shape.lineTo(-x + r, z);
  shape.quadraticCurveTo(-x, z, -x, z - r); shape.lineTo(-x, -z + r);
  shape.quadraticCurveTo(-x, -z, -x + r, -z);
  for (const px of [-.51, .51]) {
    const hole = new THREE.Path(); hole.absarc(px, .25, .028, 0, Math.PI * 2, true); shape.holes.push(hole);
  }
  return new THREE.ExtrudeGeometry(shape, { depth: .04, steps: 1, bevelEnabled: true,
    bevelThickness: .005, bevelSize: .005, bevelSegments: 1, curveSegments: 8 })
    .rotateX(-Math.PI / 2).translate(0, .735, 0);
}
const deskGeo = workstationTop();
const deskFrameGeo = join([
  ...[-.62, .62].flatMap(x => [
    box(.05, .65, .065).translate(x, .395, 0),
    box(.075, .045, .62).translate(x, .05, 0),
    box(.06, .05, .64).translate(x, .705, 0)
  ]),
  box(1.22, .055, .045).translate(0, .695, -.12),
  ...[.49, .55, .61].map(y => box(.98, .035, .014).translate(0, y, -.31))
]);
const deskHardwareGeo = join([
  ...[-.62, .62].flatMap(x => [-.26, .26].map(z => new THREE.CylinderGeometry(.032, .035, .028, 10).translate(x, .014, z))),
  box(.94, .018, .14).translate(0, .61, -.235),
  ...[-.3, -.17].map(z => box(.94, .065, .012).translate(0, .642, z)),
  ...[-.4, .4].map(x => box(.022, .065, .025).translate(x, .697, -.235)),
  ...[-.51, .51].flatMap(x => [
    new THREE.TorusGeometry(.027, .006, 4, 16).rotateX(Math.PI / 2).translate(x, .779, -.25),
    new THREE.CylinderGeometry(.024, .024, .042, 16, 1, true).translate(x, .755, -.25)
  ])
]);

function taskChairGeometry() {
  const frame: THREE.BufferGeometry[] = [
    new THREE.CylinderGeometry(.055, .065, .065, 12).translate(0, .11, 0),
    new THREE.CylinderGeometry(.032, .035, .16, 12).translate(0, .175, 0),
    new THREE.CylinderGeometry(.019, .019, .12, 12).translate(0, .29, 0)
  ];
  const hardware: THREE.BufferGeometry[] = [
    new RoundedBoxGeometry(.455, .035, .43, 1, .015).translate(0, .41, -.025),
    box(.16, .07, .18).translate(0, .365, 0),
    new THREE.CylinderGeometry(.027, .027, .035, 10).rotateZ(Math.PI / 2).translate(.103, .363, .025),
    box(.12, .012, .014).translate(.15, .372, -.08),
    new RoundedBoxGeometry(.05, .018, .035, 1, .007).translate(.22, .372, -.08)
  ];
  // Five radial spokes, each ending in a fork and two independently modelled rubber wheels.
  for (let i = 0; i < 5; i++) {
    const angle = i * Math.PI * 2 / 5;
    const radial = (radius: number, y: number) => new THREE.Vector3(Math.sin(angle) * radius, y, Math.cos(angle) * radius);
    frame.push(strut(radial(.04, .125), radial(.285, .092), .038, .028));
    frame.push(box(.012, .06, .035).translate(0, .063, .295).rotateY(angle));
    frame.push(new THREE.CylinderGeometry(.008, .008, .052, 8).rotateZ(Math.PI / 2).translate(0, .033, .295).rotateY(angle));
    frame.push(new THREE.CylinderGeometry(.011, .011, .028, 8).translate(0, .099, .285).rotateY(angle));
    for (const x of [-.02, .02]) hardware.push(new THREE.CylinderGeometry(.032, .032, .018, 12)
      .rotateZ(Math.PI / 2).translate(x, .033, .295).rotateY(angle));
  }
  const backPoint = (x: number, t: number) => new THREE.Vector3(x, .53 + .47 * t,
    .205 + .065 * t * t - .025 * Math.sin(Math.PI * t) - .035 * (x / .23) ** 2);
  for (const side of [-1, 1]) {
    frame.push(box(.11, .025, .03).translate(side * .23, .412, .045));
    frame.push(box(.025, .24, .035).translate(side * .275, .532, .045));
    frame.push(strut(new THREE.Vector3(side * .12, .4, .16), new THREE.Vector3(side * .12, .55, .245), .025));
    frame.push(strut(new THREE.Vector3(side * .12, .55, .245), backPoint(side * .23, .5), .025));
    for (let segment = 0; segment < 6; segment++) frame.push(strut(backPoint(side * .23, segment / 6), backPoint(side * .23, (segment + 1) / 6), .024, .03));
  }
  for (const t of [0, 1]) for (let i = 0; i < 6; i++) frame.push(strut(backPoint(-.23 + i * .46 / 6, t), backPoint(-.23 + (i + 1) * .46 / 6, t), .024, .03));
  // Open woven strips follow the lumbar/shoulder curve; the gaps are real geometry.
  const positions: number[] = [], indices: number[] = [];
  function patch(x0: number, x1: number, t0: number, t1: number) {
    const start = positions.length / 3;
    for (const p of [backPoint(x0, t0), backPoint(x1, t0), backPoint(x1, t1), backPoint(x0, t1)]) positions.push(p.x, p.y, p.z);
    indices.push(start, start + 1, start + 2, start, start + 2, start + 3);
  }
  for (let row = 0; row < 12; row++) for (let col = 0; col < 6; col++) {
    const t = (row + .5) / 12; patch(-.218 + col * .436 / 6, -.218 + (col + 1) * .436 / 6, t - .018, t + .018);
  }
  for (let col = 0; col < 9; col++) for (let row = 0; row < 8; row++) {
    const x = -.2 + col * .05; patch(x - .0025, x + .0025, row / 8, (row + 1) / 8);
  }
  const mesh = new THREE.BufferGeometry(); mesh.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  mesh.setIndex(indices); mesh.computeVertexNormals();
  return { frame: join(frame), hardware: join(hardware), mesh,
    upholstery: join([
      new RoundedBoxGeometry(.48, .075, .46, 2, .03).translate(0, .455, -.025),
      ...[-.2775, .2775].map(x => new RoundedBoxGeometry(.065, .035, .23, 2, .015).translate(x, .66, -.025))
    ]) };
}
const chairGeo = taskChairGeometry();

const monitorGeo = join([
  new RoundedBoxGeometry(.59, .36, .018, 1, .007).translate(0, 1.12, -.213),
  ...[.95125, 1.28875].map(y => box(.59, .0225, .028).translate(0, y, -.19)),
  ...[-.285, .285].map(x => box(.02, .315, .028).translate(x, 1.12, -.19)),
  new RoundedBoxGeometry(.43, .02, .145, 1, .008).translate(-.03, .793, .09),
  new RoundedBoxGeometry(.058, .029, .095, 2, .014).translate(.30, .796, .09)
]);
const monitorMetalGeo = join([
  new RoundedBoxGeometry(.24, .018, .16, 1, .008).translate(0, .79, -.22),
  box(.032, .235, .032).translate(0, .916, -.235),
  box(.09, .075, .04).translate(0, 1.05, -.24),
  ...Array.from({ length: 4 }, (_, row) => Array.from({ length: 12 }, (_, col) =>
    box(.027, .006, .021).translate(-.215 + col * .033, .807, .045 + row * .026))).flat(),
  box(.18, .006, .017).translate(-.03, .807, .15),
  new THREE.CylinderGeometry(.007, .007, .006, 8).rotateZ(Math.PI / 2).translate(.30, .812, .064),
  ...Array.from({ length: 7 }, (_, i) => box(.035, .004, .003).translate(-.15 + i * .05, 1.235, -.223))
]);
const screenGeo = box(.55, .315, .004).translate(0, 1.12, -.178);

function serverRackGeometry() {
  const shell: THREE.BufferGeometry[] = [box(.98, .065, .78).translate(0, .12, 0), box(.98, .055, .78).translate(0, 2.0725, 0)];
  const panels: THREE.BufferGeometry[] = [], metal: THREE.BufferGeometry[] = [];
  for (const x of [-.465, .465]) {
    shell.push(box(.045, 1.925, .045).translate(x, 1.0825, -.365), box(.045, 1.925, .045).translate(x, 1.0825, .365));
    shell.push(box(.018, 1.75, .67).translate(x + Math.sign(x) * .01, 1.085, 0));
    for (const z of [-.30, .30]) {
      metal.push(new THREE.CylinderGeometry(.027, .034, .09, 10).translate(x, .045, z));
      metal.push(box(.024, 1.76, .035).translate(Math.sign(x) * .365, 1.085, z));
    }
    // Removable side-panel seams and flush service latches.
    panels.push(box(.004, .012, .65).translate(x + Math.sign(x) * .021, .79, 0));
    metal.push(box(.006, .07, .035).translate(x + Math.sign(x) * .023, 1.55, .21));
  }
  for (const z of [-.351, .351]) {
    for (const x of [-.41, .41]) panels.push(box(.035, 1.82, .025).translate(x, 1.09, z));
    for (const y of [.195, 1.985]) panels.push(box(.82, .035, .025).translate(0, y, z));
    for (let row = 0; row < 18; row++) panels.push(box(.785, .018, .012).translate(0, .28 + row * .094, z));
    for (let col = 0; col < 9; col++) panels.push(box(.009, 1.67, .008).translate(-.34 + col * .085, 1.08, z));
    metal.push(box(.018, .23, .022).translate(.387, 1.13, z + Math.sign(z) * .022));
    for (const y of [.44, 1.74]) metal.push(box(.019, .07, .025).translate(-.425, y, z));
  }
  for (let row = 0; row < 9; row++) {
    const y = .33 + row * .18;
    panels.push(box(.71, .12, .035).translate(0, y, .29));
    for (const x of [-.322, .322]) metal.push(box(.015, .065, .018).translate(x, y, .317));
    // Recessed equipment fronts are slotted, with rails visible through the door lattice.
    for (let slot = 0; slot < 7; slot++) metal.push(box(.035, .006, .003).translate(-.23 + slot * .067, y + .026, .309));
  }
  panels.push(box(.78, .4, .018).translate(0, .48, -.327));
  metal.push(box(.08, .045, .006).translate(.27, .48, -.339));
  return { shell: join(shell), panels: join(panels), metal: join(metal) };
}
const rackGeo = serverRackGeometry();
const screenMaterial=new THREE.MeshBasicMaterial({color:0xffffff});
const smokeGeo=join([new THREE.CylinderGeometry(0.09,0.105,0.04,14),new THREE.SphereGeometry(0.018,6,6).translate(0,-0.03,0)]);

export function buildFloor(b: BuildingCfg, floorIdx: number): FloorBuild {
  const plan=createInteriorPlan(b,floorIdx), prefix=plan.id, fid=floorIdx+1;
  const assetId = (suffix: string) => b.aliases?.[prefix + '-' + suffix] ?? prefix + '-' + suffix;
  const group=new THREE.Group(), interior=new THREE.Group(); group.add(interior);
  const reference = b.imports?.find(m => m.floor === floorIdx);
  const imported = reference && importedGeometry(reference, b.id);
  if (imported) {
    imported.position.y = 0.12;
    group.add(imported);
  }
  group.userData.interiorPlan=plan; group.userData.program=plan.title;
  const architecture=buildInteriorArchitecture(b,plan); interior.add(architecture.group);
  const assets: {info:AssetInfo;handle?:PropHandle}[]=[],instPicks:InstPick[]=[];
  const handles=new Map<string,PropHandle>();
  const makeInfo=(type:AssetInfo['type'],id:string,name:string,room?:PlannedRoom,meta:AssetInfo['meta']={}):AssetInfo=>({id,type,name,buildingId:b.id,buildingName:b.name,floorIdx,roomId:room?.id,roomName:room?.title,meta:{楼层用途:plan.title,...meta}});
  const register=(type:AssetInfo['type'],suffix:string,name:string,handle:PropHandle,room?:PlannedRoom,meta:AssetInfo['meta']={})=>{
    const id=assetId(suffix);handle.object.userData.pick={kind:'asset',id};handles.set(id,handle);assets.push({info:makeInfo(type,id,name,room,meta),handle});interior.add(handle.object);return id;
  };
  for(const door of architecture.doors)register('door',door.id,`${fid}F-${door.title}`,makeDoor(new THREE.Vector3(door.x,TOP,door.z),door.ry,door.width,2.1),plan.rooms.find(r=>r.id===door.roomId),{宽度:`${door.width}m`,门禁:'模拟授权'});

  const furniture=new THREE.Group();furniture.name='floor-furniture';
  const decor=new GeoMerger(),decorMaterials=new Map<string,THREE.Material>();
  const placements:FurniturePlacement[]=[],detailKinds=new Set<string>();
  const desks:{id:string;x:number;z:number;rotY:number;room:PlannedRoom;occupied:boolean}[]=[];
  const racks:{x:number;z:number;rotY:number}[]=[];
  const lightData:{id:string;x:number;z:number;room?:PlannedRoom}[]=[],smokeData:{id:string;x:number;z:number;room?:PlannedRoom}[]=[];
  function addGrid(room:PlannedRoom){
    const w=room.x1-room.x0,d=room.z1-room.z0;
    const nx=Math.max(1,Math.round(w/4.0)),nz=Math.max(1,Math.round(d/4.0));
    for(let ix=0;ix<nx;ix++)for(let iz=0;iz<nz;iz++)lightData.push({id:assetId(`L${lightData.length+1}`),x:room.x0+(ix+.5)*w/nx,z:room.z0+(iz+.5)*d/nz,room});
    const sx=Math.max(1,Math.round(w/6.0)),sz=Math.max(1,Math.round(d/6.0));
    for(let ix=0;ix<sx;ix++)for(let iz=0;iz<sz;iz++)smokeData.push({id:assetId(`S${smokeData.length+1}`),x:room.x0+(ix+.5)*w/sx+0.25,z:room.z0+(iz+.5)*d/sz+0.15,room});
  }
  for(const room of plan.rooms){
    const furnished=furnishRoom(room,plan.palette);
    placements.push(...furnished.placements);racks.push(...furnished.racks);detailKinds.add(room.kind);
    furnished.group.updateMatrixWorld(true);
    furnished.group.traverse(object=>{
      if(!(object instanceof THREE.Mesh))return;
      const material=object.material as THREE.Material;
      if(Array.isArray(material))throw new Error('Furniture must use one material per merged mesh');
      decorMaterials.set(material.uuid,material);decor.add(object.geometry,object.matrixWorld,material.uuid);
    });
    for(const p of furnished.workstations){const id=assetId(`D${String(desks.length+1).padStart(3,'0')}`);desks.push({...p,id,room,occupied:false});assets.push({info:makeInfo('desk',id,`${room.title}·工位${desks.length}`,room,{规格:'1.4×0.72m',工位号:id})});}
    addGrid(room);
    const side=room.door.side;
    const angle={north:Math.PI,south:0,east:Math.PI/2,west:-Math.PI/2}[side];
    const sx=room.door.x+(side==='east'?-.1:side==='west'?.1:.75),sz=room.door.z+(side==='south'?-.08:side==='north'?.08:0.75);
    register('sensor',`SE-${plan.rooms.indexOf(room)+1}`,`${room.title}·环境传感器`,makeSensor(new THREE.Vector3(sx,TOP,sz),angle),room,{类型:'温湿度 / CO₂'});
  }
  for(const mesh of decor.build(key=>decorMaterials.get(key)!)){mesh.name='interior-furniture-batch';mesh.castShadow=true;mesh.receiveShadow=true;furniture.add(mesh);}
  furniture.userData.detailKinds=[...detailKinds];interior.add(furniture);
  group.userData.furniturePlacements=placements;
  for(const corridor of plan.corridors){
    const length=corridor.x1-corridor.x0,depth=corridor.z1-corridor.z0;
    const n=Math.max(1,Math.round(Math.max(length,depth)/4));
    for(let i=0;i<n;i++){
      const x=length>depth?corridor.x0+(i+.5)*length/n:(corridor.x0+corridor.x1)/2;
      const z=length>depth?(corridor.z0+corridor.z1)/2:corridor.z0+(i+.5)*depth/n;
      if(!lightData.some(p=>Math.hypot(p.x-x,p.z-z)<1))lightData.push({id:assetId(`L${lightData.length+1}`),x,z});
    }
  }
  interior.add(buildContactShadows(placements), buildInteriorServices(b, plan, lightData));
  const dummy=new THREE.Object3D(),color=new THREE.Color();
  const meshInstances=(geometry:THREE.BufferGeometry,material:THREE.Material,points:{x:number;z:number;rotY?:number}[],y:number)=>{
    const mesh=new THREE.InstancedMesh(geometry,material,points.length);
    points.forEach((p,i)=>{dummy.position.set(p.x,y,p.z);dummy.rotation.set(0,p.rotY??0,0);dummy.scale.set(1,1,1);dummy.updateMatrix();mesh.setMatrixAt(i,dummy.matrix);});
    mesh.castShadow=true;mesh.receiveShadow=true;mesh.computeBoundingSphere();interior.add(mesh);return mesh;
  };
  const deskById=new Map(desks.map((d,i)=>[d.id,i]));
  const chairMeshes: THREE.InstancedMesh[] = [];
  let screenMesh:THREE.InstancedMesh|undefined;
  function refreshDesk(i:number,recalculateBounds=true){
    const d=desks[i];if(!screenMesh||!d)return;
    const offset=d.occupied?.50:.65;
    dummy.position.set(d.x+Math.sin(d.rotY)*offset,TOP,d.z+Math.cos(d.rotY)*offset);dummy.rotation.set(0,d.rotY,0);dummy.scale.set(1,1,1);dummy.updateMatrix();
    for (const mesh of chairMeshes) {
      mesh.setMatrixAt(i,dummy.matrix);mesh.instanceMatrix.needsUpdate=true;
      // InstancedMesh does not invalidate its cached culling/raycast bounds when an instance moves.
      if (recalculateBounds) { mesh.computeBoundingBox(); mesh.computeBoundingSphere(); }
    }
    screenMesh.setColorAt(i,color.setHex(d.occupied?0xffffff:0x718078));if(screenMesh.instanceColor)screenMesh.instanceColor.needsUpdate=true;
  }
  if(desks.length){
    const tableMat=furnishingMaterial('oak',plan.palette.timber);
    const deskMesh=meshInstances(deskGeo,tableMat,desks,TOP);deskMesh.name='interior-workstations';
    const deskUnderframe=meshInstances(deskFrameGeo,MAT.metal,desks,TOP);deskUnderframe.name='interior-workstation-underframes';
    const deskHardware=meshInstances(deskHardwareGeo,MAT.dark,desks,TOP);deskHardware.name='interior-workstation-cable-trays-grommets-feet';
    const upholstery=furnishingMaterial('fabric',plan.palette.fabric);
    const backMeshMaterial=new THREE.MeshStandardMaterial({color:new THREE.Color(plan.palette.fabric).multiplyScalar(.72),roughness:.96,side:THREE.DoubleSide});
    for (const [name, geometry, material] of [
      ['frame',chairGeo.frame,MAT.metal],['hardware',chairGeo.hardware,MAT.dark],
      ['upholstery',chairGeo.upholstery,upholstery],['mesh',chairGeo.mesh,backMeshMaterial]
    ] as const) {
      const mesh=meshInstances(geometry,material,desks,TOP);mesh.name=`interior-task-chair-${name}`;
      mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);chairMeshes.push(mesh);
    }
    meshInstances(monitorGeo,MAT.dark,desks,TOP).name='interior-workstation-monitor-input-shells';
    meshInstances(monitorMetalGeo,MAT.metal,desks,TOP).name='interior-workstation-monitor-stands-keys';
    screenMesh=meshInstances(screenGeo,monitorMaterial(),desks,TOP);screenMesh.name='interior-workstation-screens';screenMesh.castShadow=false;
    // Populate all chair transforms before calculating bounds once, avoiding a quadratic build.
    desks.forEach((_d,i)=>refreshDesk(i,false));
    for(const mesh of chairMeshes){mesh.computeBoundingBox();mesh.computeBoundingSphere();}
    for(const mesh of [deskMesh,deskUnderframe,deskHardware])instPicks.push({mesh,resolve:i=>desks[i]?.id??''});
  }
  const ceilY=b.floorH-0.25;
  const lampFrameGeometry = join([box(.66,.065,.03).translate(0,0,-.315),box(.66,.065,.03).translate(0,0,.315),box(.03,.065,.60).translate(-.315,0,0),box(.03,.065,.60).translate(.315,0,0)]);
  const lampFrame=meshInstances(lampFrameGeometry,MAT.metal,lightData,ceilY-.08);lampFrame.name='interior-light-frames';
  const lamps=meshInstances(box(.60,.045,.60),screenMaterial,lightData,ceilY-.115);lamps.name='interior-light-panels';lamps.castShadow=false;
  const lightById=new Map(lightData.map((p,i)=>[p.id,i]));
  lightData.forEach((p,i)=>{lamps.setColorAt(i,color.setHex(0xffedc8));assets.push({info:makeInfo('light',p.id,`${fid}F-照明灯 ${i+1}`,p.room,{型号:'LED 600×600 面板灯',功率:'36W'})});});
  instPicks.push({mesh:lamps,resolve:i=>lightData[i]?.id??''});
  const smoke=meshInstances(smokeGeo,screenMaterial,smokeData,ceilY-.13);smoke.name='interior-smoke-detectors';smoke.castShadow=false;
  const smokeById=new Map(smokeData.map((p,i)=>[p.id,i]));smokeData.forEach((p,i)=>{smoke.setColorAt(i,color.setHex(0xe9ece3));assets.push({info:makeInfo('smokeDetector',p.id,`${fid}F-烟感 ${i+1}`,p.room,{型号:'光电烟感（模拟）'})});});
  instPicks.push({mesh:smoke,resolve:i=>smokeData[i]?.id??''});

  let rackLED:THREE.InstancedMesh|undefined;
  if(racks.length){
    meshInstances(rackGeo.shell,MAT.rack,racks,TOP).name='interior-server-racks';
    meshInstances(rackGeo.panels,MAT.dark,racks,TOP).name='interior-rack-recessed-doors-service-panels';
    meshInstances(rackGeo.metal,MAT.metal,racks,TOP).name='interior-rack-rails-hardware-feet';
    rackLED=meshInstances(box(.06,.025,.012).translate(.31,1.84,.372),screenMaterial,racks,TOP);
    rackLED.name='interior-rack-status-lights';rackLED.castShadow=false;
    racks.forEach((_r,i)=>rackLED!.setColorAt(i,color.setHex(0x6eb991)));
  }
  // 选取房间门口两侧的实墙段安装消防装置，避免占用门洞与通道中线。
  const sites=plan.rooms.filter(r=>r.door.side==='north'||r.door.side==='south').map(r=>({x:r.x0+.65,z:r.door.z,side:r.door.side,room:r}));
  const fireSites=sites.slice(0,3);
  fireSites.forEach((p,i)=>{
    const intoCorridor=p.side==='south'?1:-1,ry=p.side==='south'?0:Math.PI;
    register('hydrant',`HY-${i+1}`,`${fid}F-消火栓`,makeHydrant(new THREE.Vector3(p.x,TOP,p.z+intoCorridor*.12),ry),p.room,{型号:'SN65W',水压:'0.80MPa（模拟）'});
    register('alarmPoint',`AP-${i+1}`,`${fid}F-手动报警按钮`,makeAlarmPoint(new THREE.Vector3(p.x+.6,TOP,p.z+intoCorridor*.14),ry),p.room,{回路:`AL${i+1}`});
    register('fireExtinguisher',`FE-${i+1}`,`${fid}F-灭火器`,makeFireExtinguisher(new THREE.Vector3(p.x-.4,TOP,p.z+intoCorridor*.23)),p.room,{型号:'MFZ/ABC4',压力:'正常（模拟）'});
  });
  const inX=b.w/2-.3;
  for(const [i,x] of [-inX+.6,plan.coreX-.6].entries()){
    register('exitSign',`EX-${i+1}`,`${fid}F-疏散指示`,makeExitSign(new THREE.Vector3(x,ceilY-2.45,plan.spine),i?Math.PI/2:-Math.PI/2),undefined,{电池续航:'90min（示例）'});
    register('cctv',`CC-${i+1}`,`${fid}F-走廊摄像头`,makeCCTV(new THREE.Vector3(x,Math.max(0,ceilY-3.15),plan.spine+.9),i?-Math.PI/2:Math.PI/2));
  }
  register('exitSign','EX-3',`${fid}F-电梯厅疏散指示`,makeExitSign(new THREE.Vector3(plan.coreX+1.5,ceilY-2.45,.3)),undefined,{电池续航:'90min（示例）'});
  register('cctv','CC-3',`${fid}F-电梯厅摄像头`,makeCCTV(new THREE.Vector3(plan.coreX+1.2,Math.max(0,ceilY-3.15),.6),0));

  const pointsById = new Map<string, { x: number; z: number }>();
  for (const desk of desks) pointsById.set(desk.id, desk);
  for (const light of lightData) pointsById.set(light.id, light);
  for (const detector of smokeData) pointsById.set(detector.id, detector);
  const markerPoints = assets.map(({ info, handle }) => {
    const point = pointsById.get(info.id) ?? handle?.object.position;
    if (!point) throw new Error(`楼层资产缺少状态标记位置：${info.id}`);
    return { id: info.id, x: point.x, z: point.z };
  });
  const statusIndex = new Map(markerPoints.map((point, index) => [point.id, index]));
  const statusById = new Map(markerPoints.map(point => [point.id, { status: 'unknown' } as AssetState]));
  const freshnessById = new Map(markerPoints.map(point => [point.id, { synced: false, stale: false } as AssetFreshness]));
  const statusCounts: FloorStatusSummary['counts'] = { unknown: markerPoints.length, online: 0, offline: 0, warning: 0, alarm: 0 };
  let staleCount = 0;
  const statusGeometry = new THREE.CircleGeometry(.22, 12).rotateX(-Math.PI / 2);
  const statusMesh = meshInstances(statusGeometry, new THREE.MeshBasicMaterial({
    color: 0xffffff, side: THREE.DoubleSide, depthTest: false, depthWrite: false, toneMapped: false
  }), markerPoints, TOP + .065);
  statusMesh.name = 'floor-status-markers';
  statusMesh.castShadow = false;
  statusMesh.receiveShadow = false;
  statusMesh.renderOrder = 4;
  statusMesh.raycast = () => {};
  statusMesh.userData.assetIds = markerPoints.map(point => point.id);
  statusMesh.visible = false;
  const freshnessGeometry = new THREE.TorusGeometry(.30, .035, 4, 16).rotateX(-Math.PI / 2);
  const freshnessMesh = meshInstances(freshnessGeometry, new THREE.MeshBasicMaterial({
    color: 0xe1a52f, side: THREE.DoubleSide, depthTest: false, depthWrite: false, toneMapped: false
  }), markerPoints, TOP + .07);
  freshnessMesh.name = 'floor-freshness-markers';
  freshnessMesh.castShadow = false;
  freshnessMesh.renderOrder = 5;
  freshnessMesh.raycast = () => {};
  freshnessMesh.userData.assetIds = markerPoints.map(point => point.id);
  freshnessMesh.visible = false;
  const markerColors: Record<AssetState['status'], number> = {
    unknown: 0x7d8780, online: 0x2f8a62, offline: 0x687178, warning: 0xe0a12f, alarm: 0xd64c3c
  };
  let statusLayerEnabled = false, exceptionsOnly = false;
  const abnormal = (status: AssetState['status']) => status === 'offline' || status === 'warning' || status === 'alarm';
  const updateMarker = (id: string) => {
    const index = statusIndex.get(id);
    if (index === undefined) return;
    const point = markerPoints[index];
    const state = statusById.get(id)!;
    const freshness = freshnessById.get(id)!;
    const isStale = freshness.synced && freshness.stale;
    const visible = statusLayerEnabled && (!exceptionsOnly || abnormal(state.status) || isStale);
    dummy.position.set(point.x, TOP + .065, point.z);
    dummy.rotation.set(0, 0, 0);
    dummy.scale.setScalar(visible ? 1 : 0);
    dummy.updateMatrix();
    statusMesh.setMatrixAt(index, dummy.matrix);
    statusMesh.setColorAt(index, color.setHex(markerColors[state.status]));
    dummy.position.y = TOP + .07;
    dummy.scale.setScalar(statusLayerEnabled && isStale ? 1 : 0);
    dummy.updateMatrix();
    freshnessMesh.setMatrixAt(index, dummy.matrix);
    statusMesh.instanceMatrix.needsUpdate = true;
    if (statusMesh.instanceColor) statusMesh.instanceColor.needsUpdate = true;
    freshnessMesh.instanceMatrix.needsUpdate = true;
  };
  const refreshMarkers = () => markerPoints.forEach(({ id }) => updateMarker(id));
  function applyStatusLayer(enabled: boolean, onlyExceptions: boolean) {
    statusLayerEnabled = enabled;
    exceptionsOnly = onlyExceptions;
    statusMesh.visible = enabled;
    freshnessMesh.visible = enabled;
    refreshMarkers();
  }
  function applyFreshness(id: string, freshness: AssetFreshness) {
    const previous = freshnessById.get(id);
    if (!previous) return;
    const wasStale = previous.synced && previous.stale;
    const isStale = freshness.synced && freshness.stale;
    if (wasStale !== isStale) staleCount += isStale ? 1 : -1;
    freshnessById.set(id, { ...freshness });
    updateMarker(id);
  }
  function statusSummary(): FloorStatusSummary {
    return { total: markerPoints.length, counts: { ...statusCounts }, stale: staleCount };
  }
  let active: boolean | undefined;
  let lighting = false;
  const lightOn = lightData.map(() => true);
  let enabledCount = lightOn.length;
  const pools = [-.30, 0, .30].map((fraction, zone) => {
    const light = new THREE.PointLight(0xffecd6, 0, Math.max(b.w, b.d) * .72, 2);
    light.name = 'interior-light-pool';
    light.position.set(b.w * fraction, Math.max(2.5, ceilY - .55), zone === 1 ? b.d * .15 : -b.d * .1);
    interior.add(light); return light;
  });
  // One reusable floor-edge frame marks the focused room; switching rooms only moves it.
  const roomFocus = new THREE.Group();
  roomFocus.name = 'room-focus-highlight';
  roomFocus.visible = false;
  const focusMaterial = new THREE.MeshBasicMaterial({
    color: 0x2f8a62, transparent: true, opacity: .85, depthTest: false, depthWrite: false, side: THREE.DoubleSide, toneMapped: false
  });
  const focusTintMaterial = new THREE.MeshBasicMaterial({
    color: 0x3f8f68, transparent: true, opacity: .1, depthWrite: false, side: THREE.DoubleSide, toneMapped: false
  });
  const focusGeometry = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
  const focusTint = new THREE.Mesh(focusGeometry, focusTintMaterial);
  focusTint.name = 'room-focus-tint';
  focusTint.raycast = () => {};
  focusTint.renderOrder = 2;
  roomFocus.add(focusTint);
  const focusEdges = (['north', 'south', 'west', 'east'] as const).map(side => {
    const edge = new THREE.Mesh(focusGeometry, focusMaterial);
    edge.name = `room-focus-edge-${side}`;
    edge.raycast = () => {};
    edge.renderOrder = 5;
    roomFocus.add(edge);
    return edge;
  });
  interior.add(roomFocus);
  function setRoomFocus(id?: string) {
    const room = id ? plan.rooms.find(entry => entry.id === id) : undefined;
    if (!room) { roomFocus.visible = false; return; }
    const w = room.x1 - room.x0, d = room.z1 - room.z0, width = Math.min(.16, w * .1, d * .1), y = TOP + .05;
    focusTint.scale.set(w, 1, d); focusTint.position.set((room.x0 + room.x1) / 2, TOP + .025, (room.z0 + room.z1) / 2);
    const [north, south, west, east] = focusEdges;
    north.scale.set(w, 1, width); north.position.set((room.x0 + room.x1) / 2, y, room.z0 + width / 2);
    south.scale.set(w, 1, width); south.position.set((room.x0 + room.x1) / 2, y, room.z1 - width / 2);
    west.scale.set(width, 1, d); west.position.set(room.x0 + width / 2, y, (room.z0 + room.z1) / 2);
    east.scale.set(width, 1, d); east.position.set(room.x1 - width / 2, y, (room.z0 + room.z1) / 2);
    roomFocus.visible = true;
  }
  const roomLabels: THREE.Object3D[] = [];
  interior.traverse(object => { if (object.name.startsWith('room-label-')) roomLabels.push(object); });
  let roomLabelsVisible = true;
  function setRoomLabelsVisible(visible: boolean) {
    if (roomLabelsVisible === visible) return;
    roomLabelsVisible = visible;
    for (const label of roomLabels) label.visible = visible;
  }
  const updateLightPools = () => {
    const ratio = enabledCount / Math.max(1, lightOn.length);
    pools.forEach(light => { light.intensity = lighting ? 23 * ratio : 0; });
  };
  function applyState(id:string,state:AssetState){
    const previous = statusById.get(id);
    if (!previous) return;
    if (previous.status !== state.status) {
      statusCounts[previous.status]--;
      statusCounts[state.status]++;
    }
    statusById.set(id, { ...state });
    updateMarker(id);
    const handle=handles.get(id);if(handle){handle.applyState(state);return;}
    const li=lightById.get(id);
    if(li!==undefined){
      const on=state.on??true;
      if(lightOn[li]===on)return;
      lightOn[li]=on;enabledCount+=on?1:-1;
      lamps.setColorAt(li,color.setHex(on?0xffedc8:0x38413e));
      if(lamps.instanceColor)lamps.instanceColor.needsUpdate=true;
      if(lighting)updateLightPools();
      return;
    }
    const di=deskById.get(id);if(di!==undefined){desks[di].occupied=state.occupied??false;refreshDesk(di);return;}
    const si=smokeById.get(id);if(si!==undefined){smoke.setColorAt(si,color.setHex(state.status==='alarm'?0xe95a46:state.status==='offline'?0x808781:0xe9ece3));if(smoke.instanceColor)smoke.instanceColor.needsUpdate=true;}
  }
  let ledTimer=0;
  function update(dt:number,time:number,env:PropEnv){for(const h of handles.values())h.tick?.(dt,time,env);if(rackLED){ledTimer+=dt;if(ledTimer>.5){ledTimer=0;for(let i=0;i<racks.length;i++)rackLED.setColorAt(i,color.setHex((i+Math.floor(time*2))%5===0?0x456e6d:0x6eb991));if(rackLED.instanceColor)rackLED.instanceColor.needsUpdate=true;}}}
  function setActive(on:boolean, lightPools=on){
    // 即使已停用，也要收回此后直接触发的演示；共享材质和常驻楼层保留。
    if(!on)for(const handle of handles.values())handle.cancelDemo?.();
    const nextLighting=on&&lightPools;
    if(active===on&&lighting===nextLighting)return;
    if(active!==on){interior.visible=on;architecture.setCutaway(on);}
    active=on;lighting=nextLighting;
    pools.forEach(light=>{light.visible=lighting;});
    updateLightPools();
  }
  function dispose() {
    const shared = new Set([
      'interior-workstations',
      'interior-workstation-underframes',
      'interior-workstation-cable-trays-grommets-feet',
      'interior-workstation-monitor-input-shells',
      'interior-workstation-monitor-stands-keys',
      'interior-workstation-screens',
      'interior-task-chair-frame',
      'interior-task-chair-hardware',
      'interior-task-chair-upholstery',
      'interior-task-chair-mesh',
      'interior-server-racks',
      'interior-rack-recessed-doors-service-panels',
      'interior-rack-rails-hardware-feet',
      'interior-smoke-detectors',
      'interior-contact-shadows'
    ]);
    const geometries = new Set<THREE.BufferGeometry>();
    const materials = new Set<THREE.Material>();
    const textures = new Set<THREE.Texture>();
    const ownMaterials = (object: THREE.Mesh | THREE.Line) => {
      const value = object.material as THREE.Material | THREE.Material[];
      return Array.isArray(value) ? value : [value];
    };
    group.traverse(object => {
      if (object instanceof THREE.Sprite) {
        const spriteMaterial = object.material;
        if (spriteMaterial.map) textures.add(spriteMaterial.map);
        materials.add(spriteMaterial);
      }
      if (object instanceof THREE.Mesh || object instanceof THREE.Line || object instanceof THREE.Points) {
        if (!shared.has(object.name)) geometries.add(object.geometry);
      }
      if (object.name === 'interior-task-chair-mesh')
        ownMaterials(object as THREE.Mesh).forEach(material => materials.add(material));
      if (object.parent?.name === 'room-focus-highlight')
        ownMaterials(object as THREE.Mesh).forEach(material => materials.add(material));
    });
    imported?.traverse(object => {
      if (!(object instanceof THREE.Mesh || object instanceof THREE.Line)) return;
      geometries.add(object.geometry);
      ownMaterials(object).forEach(material => materials.add(material));
    });
    materials.add(statusMesh.material);
    materials.add(freshnessMesh.material);
    materials.add(focusMaterial);
    materials.add(focusTintMaterial);
    for (const geometry of geometries) geometry.dispose();
    for (const texture of textures) texture.dispose();
    for (const material of materials) material.dispose();
    group.clear();
  }
  return {group,interior,imported,assets,instPicks,shaftDoors:architecture.shaftDoors,shaftStops:architecture.shaftStops,setActive,setRoomLabelsVisible,setRoomFocus,applyState,applyFreshness,setStatusLayer:applyStatusLayer,statusSummary,update,dispose};
}
