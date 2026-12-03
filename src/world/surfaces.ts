/** 小幅、米制重复的程序化材质；不依赖网络贴图，色图与凹凸图分离。 */
import * as THREE from 'three';
import { Rng } from '../core/rng';

type SurfaceKind = 'paving' | 'asphalt' | 'interior' | 'technical';
const cache = new Map<string, THREE.MeshStandardMaterial>();

export function surfaceMaterial(kind: SurfaceKind, width: number, depth: number): THREE.MeshStandardMaterial {
  const key = `${kind}:${width}:${depth}`;
  const existing = cache.get(key);
  if (existing) return existing;
  const canvas = document.createElement('canvas');
  const bump = document.createElement('canvas');
  canvas.width = canvas.height = bump.width = bump.height = 256;
  const ctx = canvas.getContext('2d')!, relief = bump.getContext('2d')!;
  const asphalt = kind === 'asphalt';
  const technical = kind === 'technical';
  const rng = new Rng(asphalt ? 823 : 1947);
  ctx.fillStyle = asphalt ? '#7d8883' : technical ? '#a6afa6' : kind === 'interior' ? '#e4e1d6' : '#dcd9cc';
  ctx.fillRect(0, 0, 256, 256);
  relief.fillStyle = '#b8b8b8';
  relief.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 10500; i++) {
    const x = rng.int(0, 255), y = rng.int(0, 255);
    ctx.fillStyle = rng.chance(0.5) ? 'rgba(45,56,47,.045)' : 'rgba(255,253,235,.075)';
    ctx.fillRect(x, y, 1, 1);
    relief.fillStyle = rng.chance(0.5) ? '#ababab' : '#c3c3c3';
    relief.fillRect(x, y, 1, 1);
  }
  if (!asphalt) {
    // 纹理边缘本身是接缝，重复后没有双缝或明显黑网格。
    ctx.strokeStyle = technical ? 'rgba(52,68,60,.16)' : 'rgba(105,109,92,.14)';
    ctx.lineWidth = kind === 'interior' ? 1 : 1.5;
    ctx.strokeRect(0.5, 0.5, 255, 255);
    relief.strokeStyle = '#707070';
    relief.lineWidth = 2;
    relief.strokeRect(0.5, 0.5, 255, 255);
  }
  const map = new THREE.CanvasTexture(canvas), bumpMap = new THREE.CanvasTexture(bump);
  map.colorSpace = THREE.SRGBColorSpace;
  const tile = asphalt ? 3 : kind === 'interior' || technical ? 1.2 : 1.6;
  for (const texture of [map, bumpMap]) {
    texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
    texture.repeat.set(width / tile, depth / tile);
    texture.anisotropy = 8;
  }
  const material = new THREE.MeshStandardMaterial({
    map, bumpMap, roughness: asphalt ? 0.96 : technical ? 0.72 : 0.86,
    bumpScale: asphalt ? 0.012 : 0.007, metalness: technical ? 0.06 : 0
  });
  material.name = `surface-${kind}`;
  cache.set(key, material);
  return material;
}

/** 可平铺微波纹凹凸图，保持水面轮廓稳定且不做昂贵屏幕空间反射。 */
export function waterBump(): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 128;
  const ctx = canvas.getContext('2d')!;
  const image = ctx.createImageData(128, 128);
  for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) {
    const u = x / 128 * Math.PI * 2, v = y / 128 * Math.PI * 2;
    const value = 128 + 23 * Math.sin(u * 3 + Math.sin(v * 2)) + 12 * Math.cos(v * 5 - u * 2);
    const i = (y * 128 + x) * 4;
    image.data[i] = image.data[i + 1] = image.data[i + 2] = value;
    image.data[i + 3] = 255;
  }
  ctx.putImageData(image, 0, 0);
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(3, 3);
  return texture;
}
