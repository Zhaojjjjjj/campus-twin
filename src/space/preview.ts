import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { CAMPUS } from '../config/campus';
import { getModelAssets } from '../data/modelCatalog';
import { FLOOR_PROGRAMS } from '../world/interior-plan';
import { buildFloor } from '../world/floor';
import { buildFacade } from '../world/facade';
import type { BuildingCfg } from '../config/campus';
import type { AssetInfo } from '../data/types';

export async function generateCatalog(b: BuildingCfg, progress: (n: number) => void) {
  const assets: AssetInfo[] = [];
  const original = CAMPUS.buildings.find((item) => item.id === b.id);
  const rows = original && getModelAssets().filter((a) => a.buildingId === b.id && a.type !== 'elevator');
  const rawIds = new Map(Object.entries(original?.aliases ?? {}).map(([raw, stable]) => [stable, raw]));
  for (let i = 0; i < b.floors; i++) {
    progress(i + 1);
    await new Promise((resolve) => setTimeout(resolve, 0));
    const previous = original && (original.programs ?? FLOOR_PROGRAMS[b.id])?.[i];
    if (
      rows &&
      original &&
      original.w === b.w &&
      original.d === b.d &&
      original.floorH === b.floorH &&
      original.kind === b.kind &&
      JSON.stringify(previous) === JSON.stringify(b.programs?.[i])
    ) {
      // Unchanged floors already have a catalog built from this exact layout.
      for (const point of rows.filter((a) => a.floorIdx === i)) {
        assets.push({ ...point, id: rawIds.get(point.id) ?? point.id, buildingName: b.name });
      }
      continue;
    }
    const floor = buildFloor(b, i);
    assets.push(...floor.assets.map((a) => a.info));
  }
  for (const shaft of [1, 2]) {
    const id = b.id + '-EL' + shaft;
    assets.push({
      id,
      buildingId: b.id,
      buildingName: b.name,
      floorIdx: 0,
      type: 'elevator',
      name: b.id + '座 电梯' + shaft,
      meta: {
        品牌: 'FastLift',
        载重: '1000kg',
        层站: b.floors + '层' + b.floors + '站',
        编号: id,
        floors: b.floors,
        floorH: b.floorH,
      },
    });
  }
  return assets;
}
export function previewRenderer(canvas: HTMLCanvasElement) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(devicePixelRatio, 1.5));
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#eef0e7');
  const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 1200);
  const orbit = new OrbitControls(camera, canvas);
  orbit.maxPolarAngle = Math.PI * 0.48;
  scene.add(new THREE.HemisphereLight(0xffffff, 0xa6ad98, 2));
  const sun = new THREE.DirectionalLight(0xfff9e7, 3);
  sun.position.set(50, 90, 40);
  scene.add(sun);
  let model: THREE.Group;
  const render = () => renderer.render(scene, camera);
  orbit.addEventListener('change', render);
  const resize = () => {
    renderer.setSize(canvas.clientWidth, canvas.clientHeight, false);
    camera.aspect = canvas.clientWidth / Math.max(1, canvas.clientHeight);
    camera.updateProjectionMatrix();
    render();
  };
  new ResizeObserver(resize).observe(canvas);
  return (b: BuildingCfg, floor?: number) => {
    if (model) {
      scene.remove(model);
      model.traverse((o) => {
        if (o instanceof THREE.Mesh || o instanceof THREE.Line) {
          o.geometry.dispose();
          if (o.parent?.name.startsWith('imported-') || o instanceof THREE.BoxHelper)
            (Array.isArray(o.material) ? o.material : [o.material]).forEach((m) => m.dispose());
        }
        if (o instanceof THREE.Sprite) {
          o.material.map?.dispose();
          o.material.dispose();
        }
      });
    }
    if (floor === undefined) model = buildFacade(b).group;
    else {
      const f = buildFloor(b, floor);
      f.setActive(true, false);
      model = f.group;
    }
    scene.add(model);
    const imported = b.imports?.find((m) => m.floor === (floor ?? null));
    const bounds = imported && new THREE.Box3().setFromObject(model);
    const extent = bounds?.getSize(new THREE.Vector3());
    const height = extent ? extent.y : floor === undefined ? b.floorH * b.floors : 4;
    const size = Math.max(extent?.x ?? b.w, extent?.z ?? b.d, height, 1);
    camera.far = Math.max(1200, size * 8);
    const center = bounds ? bounds.getCenter(new THREE.Vector3()) : new THREE.Vector3(0, height * 0.45, 0);
    orbit.target.copy(center);
    camera.position.set(size * 1.05, size * (floor === undefined ? 0.85 : 1.4), size * 1.1).add(center);
    orbit.update();
    resize();
  };
}
