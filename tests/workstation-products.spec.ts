import { test, expect } from '@playwright/test';
import * as THREE from 'three';
import { CAMPUS } from '../src/config/campus';
import { buildFloor, type FloorBuild } from '../src/world/floor';
import type { AssetState } from '../src/data/types';

// Geometry tests run in Node; Canvas2D calls retain pixel buffers but do not render or upload textures.
const documentDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'document');
test.beforeAll(() => {
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    createElement: (tag: string) => {
      if (tag !== 'canvas') throw new Error(`Unexpected DOM dependency: ${tag}`);
      const context = { measureText: (text: string) => ({ width: text.length * 20 }),
        createImageData: (width: number, height: number) => ({ width, height, data: new Uint8ClampedArray(width * height * 4) }),
        putImageData() {}, createLinearGradient: () => ({ addColorStop() {} }),
        fillRect() {}, strokeRect() {}, beginPath() {}, roundRect() {}, fill() {}, stroke() {}, fillText() {} };
      return { width: 1, height: 1, getContext: () => context };
    }
  } });
});
test.afterAll(() => {
  if (documentDescriptor) Object.defineProperty(globalThis, 'document', documentDescriptor);
  else Reflect.deleteProperty(globalThis, 'document');
});

function batch(floor: FloorBuild, name: string): THREE.InstancedMesh {
  const mesh = floor.interior.getObjectByName(name);
  expect(mesh, name).toBeInstanceOf(THREE.InstancedMesh);
  return mesh as THREE.InstancedMesh;
}
function instanceMatrix(mesh: THREE.InstancedMesh, index: number): THREE.Matrix4 {
  const matrix = new THREE.Matrix4(); mesh.getMatrixAt(index, matrix); return matrix;
}
function bounds(mesh: THREE.InstancedMesh): THREE.Box3 {
  mesh.geometry.computeBoundingBox(); return mesh.geometry.boundingBox!.clone();
}
function vertices(mesh: THREE.InstancedMesh): THREE.Vector3[] {
  const attribute = mesh.geometry.getAttribute('position');
  return Array.from({ length: attribute.count }, (_, index) => new THREE.Vector3().fromBufferAttribute(attribute, index));
}
function chairBatches(floor: FloorBuild): THREE.InstancedMesh[] {
  return floor.interior.children.filter((object): object is THREE.InstancedMesh =>
    object instanceof THREE.InstancedMesh && object.name.startsWith('interior-task-chair-'));
}
function cast(mesh: THREE.InstancedMesh, origin: THREE.Vector3, direction: THREE.Vector3, far = Infinity): THREE.Intersection[] {
  // Inspect the actual shared product geometry in product-local coordinates.
  const product = new THREE.Mesh(mesh.geometry, mesh.material);
  return new THREE.Raycaster(origin, direction, 0, far).intersectObject(product);
}
function expectCurrentBounds(mesh: THREE.InstancedMesh): void {
  mesh.geometry.computeBoundingBox(); mesh.geometry.computeBoundingSphere();
  const box = new THREE.Box3(), sphere = new THREE.Sphere();
  for (let i = 0; i < mesh.count; i++) {
    const matrix = instanceMatrix(mesh, i);
    box.union(mesh.geometry.boundingBox!.clone().applyMatrix4(matrix));
    sphere.union(mesh.geometry.boundingSphere!.clone().applyMatrix4(matrix));
  }
  expect(mesh.boundingSphere!.center.distanceTo(sphere.center), mesh.name).toBeLessThan(1e-5);
  expect(mesh.boundingSphere!.radius, mesh.name).toBeCloseTo(sphere.radius, 5);
  expect(mesh.boundingBox, mesh.name).not.toBeNull();
  expect(mesh.boundingBox!.min.distanceTo(box.min), mesh.name).toBeLessThan(1e-5);
  expect(mesh.boundingBox!.max.distanceTo(box.max), mesh.name).toBeLessThan(1e-5);
}

function angularClusters(points: THREE.Vector3[]): THREE.Vector3[][] {
  const angle = (p: THREE.Vector3) => (Math.atan2(p.x, p.z) + 2 * Math.PI) % (2 * Math.PI);
  const sorted = [...points].sort((a, b) => angle(a) - angle(b));
  const groups: THREE.Vector3[][] = [];
  sorted.forEach((point, index) => {
    if (!index || angle(point) - angle(sorted[index - 1]) > .4) groups.push([]);
    groups[groups.length - 1].push(point);
  });
  if (groups.length > 1 && angle(sorted[0]) + 2 * Math.PI - angle(sorted[sorted.length - 1]) < .4) groups[0].push(...groups.pop()!);
  return groups;
}

test('chair has five equally spaced twin-wheel casters and five load-bearing radial spokes', () => {
  const floor = buildFloor(CAMPUS.buildings[0], 1);
  const hardware = batch(floor, 'interior-task-chair-hardware');
  const frame = batch(floor, 'interior-task-chair-frame');
  const wheels = vertices(hardware).filter(p => p.y < .07);
  const casters = angularClusters(wheels);
  expect(casters).toHaveLength(5);
  const angles = casters.map(points => {
    const center = new THREE.Box3().setFromPoints(points).getCenter(new THREE.Vector3());
    const angle = Math.atan2(center.x, center.z);
    expect(Math.hypot(center.x, center.z)).toBeCloseTo(.295, 4);
    const height = new THREE.Box3().setFromPoints(points);
    expect(height.min.y).toBeLessThan(.004); expect(height.max.y).toBeGreaterThan(.062);
    // Two separated rubber wheel bands per caster, rather than five solid blocks.
    const tangents = points.map(p => p.x * Math.cos(angle) - p.z * Math.sin(angle));
    expect(Math.min(...tangents)).toBeCloseTo(-.029, 4);
    expect(Math.max(...tangents)).toBeCloseTo(.029, 4);
    expect(tangents.every(value => Math.abs(value) > .0109)).toBe(true);
    const spokeHit = cast(frame, new THREE.Vector3(Math.sin(angle) * .18, .2, Math.cos(angle) * .18), new THREE.Vector3(0, -1, 0));
    expect(spokeHit.length).toBeGreaterThan(0);
    expect(spokeHit[0].point.y).toBeGreaterThan(.09); expect(spokeHit[0].point.y).toBeLessThan(.15);
    const between = angle + Math.PI / 5;
    expect(cast(frame, new THREE.Vector3(Math.sin(between) * .18, .2, Math.cos(between) * .18), new THREE.Vector3(0, -1, 0))).toHaveLength(0);
    return (angle + 2 * Math.PI) % (2 * Math.PI);
  }).sort((a, b) => a - b);
  angles.forEach((angle, index) => expect((angles[(index + 1) % 5] - angle + 2 * Math.PI) % (2 * Math.PI)).toBeCloseTo(2 * Math.PI / 5, 4));
});

test('timber desktop keeps its dimensions while metal supports, cable tray and through-grommets are separate', () => {
  const floor = buildFloor(CAMPUS.buildings[0], 1);
  const top = batch(floor, 'interior-workstations'), frame = batch(floor, 'interior-workstation-underframes');
  const hardware = batch(floor, 'interior-workstation-cable-trays-grommets-feet');
  const topBounds = bounds(top), size = topBounds.getSize(new THREE.Vector3());
  expect(size.x).toBeCloseTo(1.4, 5); expect(size.z).toBeCloseTo(.72, 5); expect(size.y).toBeCloseTo(.05, 5);
  expect(topBounds.min.y).toBeCloseTo(.73, 5); expect(topBounds.max.y).toBeCloseTo(.78, 5);
  expect(top.material).not.toBe(frame.material); expect(top.material).not.toBe(hardware.material);
  expect((frame.material as THREE.MeshStandardMaterial).metalness).toBeGreaterThan(.3);
  expect(bounds(frame).max.y).toBeCloseTo(topBounds.min.y, 5);
  expect(bounds(frame).min.y).toBeGreaterThan(.02); expect(bounds(hardware).min.y).toBeCloseTo(0, 5);
  expect(cast(top, new THREE.Vector3(0, 2, 0), new THREE.Vector3(0, -1, 0)).length).toBeGreaterThan(0);
  for (const x of [-.51, .51]) expect(cast(top, new THREE.Vector3(x, 2, -.25), new THREE.Vector3(0, -1, 0))).toHaveLength(0);
  const tray = vertices(hardware).filter(p => Math.abs(p.x) <= .48 && p.y > .59 && p.y < .73);
  expect(new THREE.Box3().setFromPoints(tray).getSize(new THREE.Vector3()).x).toBeCloseTo(.94, 4);
  const pick = floor.instPicks.find(pick => pick.mesh === top)!;
  const center = new THREE.Vector3(0, .78, 0).applyMatrix4(instanceMatrix(top, 0));
  const hit = new THREE.Raycaster(center.clone().add(new THREE.Vector3(0, 1, 0)), new THREE.Vector3(0, -1, 0)).intersectObject(top)[0];
  expect(pick.resolve(hit.instanceId!)).toBe('A-F2-D001');
  const deskPicks = floor.instPicks.filter(candidate => candidate.resolve(0) === pick.resolve(0));
  const transform = instanceMatrix(top, 0), direction = new THREE.Vector3(0, 0, -1).transformDirection(transform);
  for (const height of [.3, .014]) {
    const origin = new THREE.Vector3(.62, height, .5).applyMatrix4(transform);
    const legHit = new THREE.Raycaster(origin, direction, 0, .6).intersectObjects(deskPicks.map(candidate => candidate.mesh))[0];
    expect(legHit, `desk frame/feet remain selectable at ${height}m`).toBeDefined();
    expect(deskPicks.find(candidate => candidate.mesh === legHit.object)!.resolve(legHit.instanceId!)).toBe(pick.resolve(0));
  }
});

test('ergonomic back has lumbar curvature and actual open mesh, with seat and arm pads separated from structure', () => {
  const floor = buildFloor(CAMPUS.buildings[0], 1);
  const mesh = batch(floor, 'interior-task-chair-mesh'), upholstery = batch(floor, 'interior-task-chair-upholstery');
  const frame = batch(floor, 'interior-task-chair-frame'), back = vertices(mesh);
  expect(new Set([mesh.material, upholstery.material, frame.material]).size).toBe(3);
  const central = back.filter(p => Math.abs(p.x) < .004);
  expect(Math.max(...central.map(p => p.z)) - Math.min(...central.map(p => p.z))).toBeGreaterThan(.065);
  const y = .53 + .47 * (6.5 / 12);
  expect(cast(mesh, new THREE.Vector3(.025, y, -.2), new THREE.Vector3(0, 0, 1)).length).toBeGreaterThan(0);
  expect(cast(mesh, new THREE.Vector3(.025, .765, -.2), new THREE.Vector3(0, 0, 1))).toHaveLength(0);
  const pads = vertices(upholstery), seat = pads.filter(p => p.y < .5), arms = pads.filter(p => p.y > .6);
  expect(new THREE.Box3().setFromPoints(seat).getSize(new THREE.Vector3()).x).toBeCloseTo(.48, 5);
  expect(new THREE.Box3().setFromPoints(arms).getSize(new THREE.Vector3()).x).toBeCloseTo(.62, 5);
  expect(bounds(frame).max.y).toBeGreaterThan(1);
});

test('occupancy moves every chair material batch, changes screens and refreshes instance bounds', () => {
  const floor = buildFloor(CAMPUS.buildings[0], 1);
  const deskPick = floor.instPicks.find(pick => pick.resolve(0).includes('-D001'))!;
  const desk = deskPick.mesh as THREE.InstancedMesh, chairs = chairBatches(floor);
  const screen = batch(floor, 'interior-workstation-screens');
  const screenBefore = new THREE.Color(); screen.getColorAt(0, screenBefore);
  const neighborColor = new THREE.Color(); screen.getColorAt(1, neighborColor);
  expect(desk.count).toBeGreaterThan(1); expect(chairs).toHaveLength(4);
  const before = chairs.map(mesh => ({ matrix: instanceMatrix(mesh, 0), neighbor: instanceMatrix(mesh, 1), version: mesh.instanceMatrix.version }));
  const deskBefore = instanceMatrix(desk, 0), screenMatrix = instanceMatrix(screen, 0);
  const toward = new THREE.Vector3(0, 0, -1).transformDirection(deskBefore).multiplyScalar(.15);
  floor.applyState(deskPick.resolve(0), { occupied: true } as AssetState);
  chairs.forEach((mesh, index) => {
    const previous = before[index];
    const moved = new THREE.Vector3().setFromMatrixPosition(instanceMatrix(mesh, 0)).sub(new THREE.Vector3().setFromMatrixPosition(previous.matrix));
    expect(moved.distanceTo(toward), mesh.name).toBeLessThan(1e-5);
    expect(instanceMatrix(mesh, 1).elements, mesh.name).toEqual(previous.neighbor.elements);
    expect(mesh.instanceMatrix.version, mesh.name).toBeGreaterThan(previous.version);
    expectCurrentBounds(mesh);
  });
  const occupiedColor = new THREE.Color(); screen.getColorAt(0, occupiedColor);
  const unchangedColor = new THREE.Color(); screen.getColorAt(1, unchangedColor);
  expect(occupiedColor.equals(screenBefore)).toBe(false); expect(unchangedColor.equals(neighborColor)).toBe(true);
  expect(instanceMatrix(desk, 0).elements).toEqual(deskBefore.elements);
  expect(instanceMatrix(screen, 0).elements).toEqual(screenMatrix.elements);
  floor.applyState(deskPick.resolve(0), { occupied: false } as AssetState);
  chairs.forEach((mesh, index) => {
    expect(instanceMatrix(mesh, 0).elements, mesh.name).toEqual(before[index].matrix.elements); expectCurrentBounds(mesh);
  });
  const restored = new THREE.Color(); screen.getColorAt(0, restored); expect(restored.equals(screenBefore)).toBe(true);
  // Exercise every instance through both directions, including rotated workstations.
  for (const occupied of [false, true, false]) {
    for (let i = 0; i < desk.count; i++) {
      floor.applyState(deskPick.resolve(i), { occupied } as AssetState);
      const relative = instanceMatrix(desk, i).invert().multiply(instanceMatrix(chairs[0], i));
      expect(new THREE.Vector3().setFromMatrixPosition(relative).distanceTo(new THREE.Vector3(0, 0, occupied ? .5 : .65))).toBeLessThan(1e-5);
      for (const mesh of chairs) expect(instanceMatrix(mesh, i).elements).toEqual(instanceMatrix(chairs[0], i).elements);
    }
    for (const mesh of chairs) expectCurrentBounds(mesh);
  }
});

test('all station parts stay inside the reserved 1.65 by 2.04m footprint and share prototypes across floors', () => {
  const first = buildFloor(CAMPUS.buildings[0], 1), second = buildFloor(CAMPUS.buildings[0], 2);
  for (const floor of [first, second]) {
    const top = batch(floor, 'interior-workstations');
    const products = floor.interior.children.filter((object): object is THREE.InstancedMesh => object instanceof THREE.InstancedMesh &&
      (object === top || object.name.startsWith('interior-workstation-') || object.name.startsWith('interior-task-chair-')));
    expect(products).toHaveLength(10);
    const deskId = floor.instPicks.find(pick => pick.mesh === top)!.resolve(0);
    for (const occupied of [false, true]) {
      floor.applyState(deskId, { occupied } as AssetState);
      for (const product of products) {
        expect(product.count).toBe(top.count); expect(Array.isArray(product.material)).toBe(false);
        expect(product.geometry).toBe(batch(first, product.name).geometry);
        const relative = instanceMatrix(top, 0).invert().multiply(instanceMatrix(product, 0));
        const actual = bounds(product).applyMatrix4(relative);
        expect(actual.min.x, product.name).toBeGreaterThanOrEqual(-.825);
        expect(actual.max.x, product.name).toBeLessThanOrEqual(.825);
        expect(actual.min.z, product.name).toBeGreaterThanOrEqual(-1.02);
        expect(actual.max.z, product.name).toBeLessThanOrEqual(1.02);
        expect(actual.min.y, product.name).toBeGreaterThanOrEqual(-1e-5);
      }
    }
    const monitor = batch(floor, 'interior-workstation-monitor-input-shells'), screen = batch(floor, 'interior-workstation-screens');
    expect(bounds(screen).max.x).toBeLessThan(bounds(monitor).max.x);
    expect(bounds(screen).max.y).toBeLessThan(bounds(monitor).max.y);
    expect(bounds(screen).max.z).toBeGreaterThan(-.18);
    const input = vertices(batch(floor, 'interior-workstation-monitor-stands-keys')).filter(p => p.z > 0);
    expect(input.length).toBeGreaterThan(48 * 24);
    expect(input.every(p => p.y > .78)).toBe(true);
  }
});

test('rack enclosure has recessed open doors, four rails and feet within its original metre-scale reservation', () => {
  const floor = buildFloor(CAMPUS.buildings[1], 1);
  const shell = batch(floor, 'interior-server-racks');
  const doors = batch(floor, 'interior-rack-recessed-doors-service-panels');
  const hardware = batch(floor, 'interior-rack-rails-hardware-feet');
  const led = batch(floor, 'interior-rack-status-lights');
  expect(shell.count).toBeGreaterThan(5);
  expect(new Set([shell.material, doors.material, hardware.material]).size).toBe(3);
  for (const mesh of [shell, doors, hardware, led]) {
    expect(mesh.count).toBe(shell.count);
    const actual = bounds(mesh);
    expect(actual.min.x).toBeGreaterThanOrEqual(-.5); expect(actual.max.x).toBeLessThanOrEqual(.5);
    expect(actual.min.z).toBeGreaterThanOrEqual(-.4); expect(actual.max.z).toBeLessThanOrEqual(.4);
    expect(actual.min.y).toBeGreaterThanOrEqual(-1e-5); expect(actual.max.y).toBeLessThanOrEqual(2.10001);
  }
  expect(bounds(doors).max.z).toBeLessThan(bounds(shell).max.z - .02);
  const direction = new THREE.Vector3(0, 0, -1);
  expect(cast(shell, new THREE.Vector3(0, 1.15, 1), direction)).toHaveLength(0);
  expect(cast(doors, new THREE.Vector3(.04, 1.15, .6), direction, .265)).toHaveLength(0);
  expect(cast(doors, new THREE.Vector3(.34, 1.15, .6), direction, .265).length).toBeGreaterThan(0);
  for (const x of [-.365, .365]) {
    const rails = cast(hardware, new THREE.Vector3(x, 1, .6), direction);
    expect(rails.some(hit => hit.point.z > .28 && hit.point.z < .33)).toBe(true);
    expect(rails.some(hit => hit.point.z < -.28 && hit.point.z > -.33)).toBe(true);
  }
  const feet = vertices(hardware).filter(p => p.y < .091);
  for (const x of [-1, 1]) for (const z of [-1, 1]) expect(feet.some(p => p.x * x > .43 && p.z * z > .26)).toBe(true);
  expect(bounds(hardware).min.y).toBeCloseTo(0, 5);
});
