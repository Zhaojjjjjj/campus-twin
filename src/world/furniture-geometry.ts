/** Shared metre-scale shells. Curvature is modelled, not painted on a flat box. */
import * as THREE from 'three';

/** Closed curved backrest, with its lower edge at y=0 and concavity facing -Z. */
export function curvedBackGeometry(width = 0.48, height = 0.34, thickness = 0.035, bow = 0.055, segments = 12): THREE.BufferGeometry {
  if (width <= 0 || height <= 0 || thickness <= 0 || bow < 0 || segments < 2 || !Number.isInteger(segments)) throw new Error('Invalid backrest dimensions');
  const positions: number[] = [], indices: number[] = [], uvs: number[] = [];
  for (let i = 0; i <= segments; i++) {
    const u = i / segments, x = (u - 0.5) * width;
    const z = -bow * Math.pow(2 * u - 1, 2);
    // Front/bottom, front/top, back/bottom, back/top at each station.
    positions.push(x, 0, z - thickness / 2, x, height, z - thickness / 2,
      x, 0, z + thickness / 2, x, height, z + thickness / 2);
    uvs.push(u, 0, u, 1, u, 0, u, 1);
    if (i < segments) {
      const a = i * 4, b = a + 4;
      indices.push(a, a + 1, b, b, a + 1, b + 1,
        a + 2, b + 2, a + 3, b + 2, b + 3, a + 3,
        a, b, a + 2, b, b + 2, a + 2,
        a + 1, a + 3, b + 1, b + 1, a + 3, b + 3);
    }
  }
  indices.push(0, 2, 1, 1, 2, 3);
  const end = segments * 4;
  indices.push(end, end + 1, end + 2, end + 1, end + 3, end + 2);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  g.setIndex(indices);
  // Preserve crisp shell edges; the 12 small facets resolve its shallow curve.
  const result = g.toNonIndexed();
  result.computeVertexNormals();
  result.computeBoundingBox();
  g.dispose();
  return result;
}
