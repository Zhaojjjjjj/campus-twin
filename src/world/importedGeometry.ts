import * as THREE from 'three';
import type { IfcComponent, ImportedModel } from '../../shared/space-model.mjs';

export function componentBounds(mesh: THREE.Mesh, component: IfcComponent) {
  const positions = mesh.geometry.getAttribute('position');
  const bounds = new THREE.Box3(),
    vertex = new THREE.Vector3();
  mesh.updateWorldMatrix(true, false);
  const end = (component.firstTriangle + component.triangleCount) * 3;
  for (let index = component.firstTriangle * 3; index < end; index++)
    bounds.expandByPoint(vertex.fromBufferAttribute(positions, index).applyMatrix4(mesh.matrixWorld));
  return bounds;
}

export function importedGeometry(model: ImportedModel, buildingId: string) {
  const group = new THREE.Group();
  group.name = 'imported-' + model.format + '-' + model.fileName;
  if (model.placement) {
    group.position.set(model.placement.x, model.placement.elevation ?? 0, model.placement.z);
    group.rotation.y = THREE.MathUtils.degToRad(model.placement.angle);
  }
  function geometry(values: number[]) {
    const geometry = new THREE.BufferGeometry();
    geometry.setAttribute('position', new THREE.Float32BufferAttribute(values, 3));
    return geometry;
  }
  if (model.faces.length) {
    const surface = geometry(model.faces);
    surface.computeVertexNormals();
    const mesh = new THREE.Mesh(
      surface,
      new THREE.MeshStandardMaterial({
        color: 0xd3d7c8,
        roughness: 0.8,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      }),
    );
    const components = model.components;
    if (components?.length) {
      mesh.userData.ifcPick = (triangle: number) => {
        let lo = 0,
          hi = components.length - 1;
        while (lo <= hi) {
          const mid = (lo + hi) >>> 1,
            c = components[mid];
          if (triangle < c.firstTriangle) hi = mid - 1;
          else if (triangle >= c.firstTriangle + c.triangleCount) lo = mid + 1;
          else return { kind: 'building', id: buildingId, component: c };
        }
      };
    }
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  }
  if (model.lines.length) {
    const lines = new THREE.LineSegments(
      geometry(model.lines),
      new THREE.LineBasicMaterial({
        color: 0x235d63,
        depthTest: model.floor === null,
      }),
    );
    if (model.floor !== null) lines.renderOrder = 6;
    group.add(lines);
  }
  return group;
}
