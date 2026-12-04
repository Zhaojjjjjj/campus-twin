/** Deterministic, metre-scale interior finishes; all images are generated locally. */
import * as THREE from 'three';

export type InteriorFinish = 'limestone' | 'carpet' | 'oak' | 'epoxy' | 'raised';
type FurnishingKind = 'oak' | 'fabric' | 'plaster';
type SourceKind = InteriorFinish | 'furniture-oak' | 'fabric' | 'plaster';
type TextureSet = { map: THREE.CanvasTexture; bumpMap: THREE.CanvasTexture; roughnessMap: THREE.CanvasTexture };
type Sample = { r: number; g: number; b: number; height: number; roughness: number };
type Shader = (x: number, y: number, u: number, v: number, sample: Sample) => void;

const SIZE = 512;
const TAU = Math.PI * 2;
const sourceCache = new Map<SourceKind, TextureSet>();
const repeatCache = new Map<string, TextureSet>();
const floorCache = new Map<string, THREE.MeshStandardMaterial>();
const furnitureCache = new Map<string, THREE.MeshStandardMaterial>();
let screenMaterial: THREE.MeshBasicMaterial | undefined;

// Texture cycles contain whole panels/planks, rather than stretching one tile per room.
const finishes: Record<InteriorFinish, { cycle: number; tint: number; roughness: number; bump: number; metalness: number }> = {
  limestone: { cycle: 1.8, tint: 0xdcd7cb, roughness: 0.84, bump: 0.0008, metalness: 0 },
  carpet: { cycle: 1.2, tint: 0xaaa69a, roughness: 0.99, bump: 0.0018, metalness: 0 },
  oak: { cycle: 1.8, tint: 0xc5a375, roughness: 0.69, bump: 0.0007, metalness: 0 },
  epoxy: { cycle: 1.2, tint: 0xaebbb0, roughness: 0.72, bump: 0.00025, metalness: 0 },
  raised: { cycle: 1.2, tint: 0xb9bfba, roughness: 0.82, bump: 0.00065, metalness: 0.035 },
};

function fract(value: number): number { return value - Math.floor(value); }
function clampByte(value: number): number { return Math.max(0, Math.min(255, Math.round(value))); }
function smooth(low: number, high: number, value: number): number {
  const t = Math.max(0, Math.min(1, (value - low) / (high - low)));
  return t * t * (3 - 2 * t);
}

/** Integer hashing also makes each pixel independent of material creation order. */
function hash(x: number, y: number, seed: number): number {
  let h = Math.imul(x + 1, 374761393) ^ Math.imul(y + 1, 668265263) ^ seed;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Periodic smooth noise: continuous at the image boundary, including broad mottling. */
function noise(columns: number, rows: number, seed: number): (u: number, v: number) => number {
  const grid = new Float32Array(columns * rows);
  for (let y = 0; y < rows; y++) for (let x = 0; x < columns; x++) {
    grid[y * columns + x] = hash(x, y, seed) * 2 - 1;
  }
  return (u, v) => {
    const x = fract(u) * columns, y = fract(v) * rows;
    const ix = Math.floor(x), iy = Math.floor(y);
    const tx = x - ix, ty = y - iy;
    const sx = tx * tx * (3 - 2 * tx), sy = ty * ty * (3 - 2 * ty);
    const nx = (ix + 1) % columns, ny = (iy + 1) % rows;
    const a = grid[iy * columns + ix], b = grid[iy * columns + nx];
    const c = grid[ny * columns + ix], d = grid[ny * columns + nx];
    return a + (b - a) * sx + (c - a + (d - c - b + a) * sx) * sy;
  };
}

function canvas(width: number, height = width): { image: HTMLCanvasElement; ctx: CanvasRenderingContext2D } {
  const image = document.createElement('canvas');
  image.width = width;
  image.height = height;
  const ctx = image.getContext('2d');
  if (!ctx) throw new Error('Interior materials require a 2D canvas context.');
  return { image, ctx };
}

function texture(image: HTMLCanvasElement, name: string, color: boolean): THREE.CanvasTexture {
  const result = new THREE.CanvasTexture(image);
  result.name = name;
  result.colorSpace = color ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  result.wrapS = result.wrapT = THREE.RepeatWrapping;
  result.anisotropy = 8;
  result.magFilter = THREE.LinearFilter;
  result.minFilter = THREE.LinearMipmapLinearFilter;
  return result;
}

/** Color is a light, nearly neutral albedo variation; material.color supplies the target tint.
 * Height and roughness are independently authored linear data, never copies of the color map.
 */
function bake(name: SourceKind, size: number, shader: Shader): TextureSet {
  const color = canvas(size), bump = canvas(size), rough = canvas(size);
  const colorPixels = color.ctx.createImageData(size, size);
  const bumpPixels = bump.ctx.createImageData(size, size);
  const roughPixels = rough.ctx.createImageData(size, size);
  const sample: Sample = { r: 245, g: 245, b: 245, height: 128, roughness: 240 };
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    shader(x, y, (x + 0.5) / size, (y + 0.5) / size, sample);
    const index = (y * size + x) * 4;
    colorPixels.data[index] = clampByte(sample.r);
    colorPixels.data[index + 1] = clampByte(sample.g);
    colorPixels.data[index + 2] = clampByte(sample.b);
    colorPixels.data[index + 3] = 255;
    const height = clampByte(sample.height), roughness = clampByte(sample.roughness);
    for (let channel = 0; channel < 3; channel++) {
      bumpPixels.data[index + channel] = height;
      roughPixels.data[index + channel] = roughness;
    }
    bumpPixels.data[index + 3] = roughPixels.data[index + 3] = 255;
  }
  color.ctx.putImageData(colorPixels, 0, 0);
  bump.ctx.putImageData(bumpPixels, 0, 0);
  rough.ctx.putImageData(roughPixels, 0, 0);
  return {
    map: texture(color.image, `interior-${name}-color`, true),
    bumpMap: texture(bump.image, `interior-${name}-height`, false),
    roughnessMap: texture(rough.image, `interior-${name}-roughness`, false),
  };
}

function edgeDistance(coordinate: number, divisions: number, size = SIZE): number {
  const local = fract(coordinate * divisions);
  return Math.min(local, 1 - local) * size / divisions;
}

function limestoneSources(): TextureSet {
  const cloud = noise(7, 7, 201), mineral = noise(48, 48, 202), relief = noise(96, 96, 203);
  return bake('limestone', SIZE, (x, y, u, v, out) => {
    // 900 x 600 mm slabs, with a thin, slightly warmer grout rather than dark outlines.
    const slabX = Math.floor(u * 2), slabY = Math.floor(v * 3);
    const slabTone = (hash(slabX, slabY, 204) - 0.5) * 6;
    const grain = hash(x, y, 205) - 0.5;
    const pore = Math.max(0, hash(x, y, 206) - 0.988) / 0.012;
    const seam = 1 - smooth(0.15, 0.9, Math.min(edgeDistance(u, 2), edgeDistance(v, 3)));
    const c = 244 + cloud(u, v) * 4.8 + mineral(u, v) * 2.8 + slabTone + grain * 4 - pore * 16;
    out.r = c - seam * 13;
    out.g = c - 0.7 - seam * 13;
    out.b = c - 2 - seam * 14;
    out.height = 136 + relief(u, v) * 9 + grain * 5 - pore * 22 - seam * 52;
    out.roughness = 230 + mineral(u, v) * 9 + hash(x, y, 207) * 8 + seam * 12;
  });
}

function carpetSources(): TextureSet {
  const fleck = noise(64, 64, 311), nap = noise(12, 12, 312);
  return bake('carpet', SIZE, (x, y, u, v, out) => {
    const tileX = Math.floor(u * 2), tileY = Math.floor(v * 2);
    const localX = fract(u * 2) * SIZE / 2, localY = fract(v * 2) * SIZE / 2;
    const turned = (tileX + tileY) % 2 === 1;
    const across = turned ? localY : localX, along = turned ? localX : localY;
    // Tight loops with alternating pile direction. The seam is only a nap change.
    const warp = Math.sin(across * TAU / 3.2), weft = Math.sin(along * TAU / 4);
    const weave = warp * 0.7 + weft * 0.3 + warp * weft * 0.25;
    const fiber = hash(x, y, 313) - 0.5;
    const tileTone = (hash(tileX, tileY, 314) - 0.5) * 3;
    const seam = 1 - smooth(0, 0.85, Math.min(edgeDistance(u, 2), edgeDistance(v, 2)));
    const c = 241 + tileTone + weave * 3.5 + fiber * 9 + fleck(u, v) * 3 + nap(u, v) * 2 - seam * 1.8;
    out.r = c + 0.5;
    out.g = c;
    out.b = c - 1;
    out.height = 128 + weave * 24 + fiber * 25 + fleck(u, v) * 8 - seam * 6;
    out.roughness = 247 + weft * 3 + (hash(x, y, 315) - 0.5) * 9;
  });
}

function oakSources(planks: boolean): TextureSet {
  const fibers = noise(16, 256, planks ? 421 : 422);
  const finish = noise(12, 24, 423);
  const offsets = [0, 0.37, 0.73, 0.19, 0.61, 0.46, 0.87, 0.28, 0.54, 0.08];
  return bake(planks ? 'oak' : 'furniture-oak', SIZE, (x, y, u, v, out) => {
    // Ten 180 mm courses per 1.8 m cycle; end joints stagger at 0.9 / 1.8 m.
    const row = planks ? Math.min(9, Math.floor(v * 10)) : 0;
    const across = planks ? fract(v * 10) : v;
    const lengths = row % 3 === 0 ? 1 : 2;
    const along = u * lengths + offsets[row];
    const board = Math.floor(along) % lengths;
    const phase = hash(row, 0, 424) * TAU;
    const drift = Math.sin(u * TAU + phase) * 0.045 + Math.sin(u * TAU * 3 + phase) * 0.012;
    const grainCoordinate = across + drift;
    const latewood = Math.sin(grainCoordinate * TAU * (planks ? 8 : 24) + phase);
    const fine = Math.sin(grainCoordinate * TAU * (planks ? 19 : 107) + Math.sin(u * TAU * 2 + phase) * 0.45);
    const pores = Math.max(0, fibers(u, v) - 0.28);
    const dust = hash(x, y, 425) - 0.5;
    const boardTone = planks ? (hash(board, row, 426) - 0.5) * 9 : 0;
    const edge = planks ? Math.min(edgeDistance(v, 10), Math.min(fract(along), 1 - fract(along)) * SIZE / lengths) : SIZE;
    const joint = 1 - smooth(0.05, 0.65, edge);
    const c = 240 + boardTone + latewood * 3.2 + fine * 1.7 + dust * 2.5 - pores * 12 - joint * 18;
    out.r = c + 2;
    out.g = c;
    out.b = c - 3 - latewood * 0.7;
    out.height = 137 + fine * 6 + fibers(u, v) * 10 - pores * 20 - joint * 45;
    out.roughness = 224 + finish(u, v) * 13 + latewood * 4 + dust * 6 + joint * 19;
  });
}

function epoxySources(): TextureSet {
  const cloud = noise(9, 9, 531), aggregate = noise(100, 100, 532);
  return bake('epoxy', SIZE, (x, y, u, v, out) => {
    const dust = hash(x, y, 533) - 0.5;
    const chip = Math.max(0, hash(x, y, 534) - 0.965) / 0.035;
    const c = 244 + cloud(u, v) * 1.8 + aggregate(u, v) * 2.2 + dust * 3 - chip * 7;
    out.r = c - 0.5;
    out.g = c + 0.5;
    out.b = c;
    out.height = 128 + aggregate(u, v) * 6 + dust * 6 - chip * 3;
    out.roughness = 225 + cloud(u, v) * 6 + (hash(x, y, 535) - 0.5) * 14 + chip * 7;
  });
}

function raisedSources(): TextureSet {
  const finish = noise(22, 22, 641);
  return bake('raised', SIZE, (x, y, u, v, out) => {
    const panelX = Math.floor(u * 2), panelY = Math.floor(v * 2);
    const px = fract(u * 2) * SIZE / 2, py = fract(v * 2) * SIZE / 2;
    const ex = Math.min(px, SIZE / 2 - px), ey = Math.min(py, SIZE / 2 - py);
    const joint = 1 - smooth(0.15, 1, Math.min(ex, ey));
    // Four small, flush fasteners per 600 mm panel, 19 mm from its corners.
    const dx = ex - 8, dy = ey - 8;
    const screw = 1 - smooth(1.1, 1.85, Math.hypot(dx, dy));
    const slot = screw * (1 - smooth(0.2, 0.65, Math.abs(dy))) * (1 - smooth(0.8, 1.4, Math.abs(dx)));
    const grain = hash(x, y, 642) - 0.5;
    const tone = (hash(panelX, panelY, 643) - 0.5) * 3;
    const c = 244 + tone + finish(u, v) * 1.8 + grain * 6 - joint * 18 - screw * 13 - slot * 22;
    out.r = c;
    out.g = c + 0.4;
    out.b = c;
    out.height = 136 + grain * 8 + finish(u, v) * 3 - joint * 42 - screw * 9 - slot * 24;
    out.roughness = 235 + (hash(x, y, 644) - 0.5) * 10 + joint * 12 - screw * 55 + slot * 20;
  });
}

function fabricSources(): TextureSet {
  const dye = noise(16, 16, 751);
  return bake('fabric', 256, (x, y, u, v, out) => {
    // Two repeats on upholstery: small warp/weft bundles, without painted coarse stripes.
    const warp = Math.cos(TAU * u * 64), weft = Math.cos(TAU * v * 64);
    const over = ((Math.floor(x / 2) + Math.floor(y / 2)) % 2) * 2 - 1;
    const weave = warp * 0.5 + weft * 0.5 + warp * weft * over * 0.24;
    const fuzz = hash(x, y, 752) - 0.5;
    const c = 243 + weave * 4 + dye(u, v) * 2.5 + fuzz * 6;
    out.r = c;
    out.g = c;
    out.b = c - 0.5;
    out.height = 128 + weave * 29 + fuzz * 15;
    out.roughness = 249 + warp * weft * 3 + (hash(x, y, 753) - 0.5) * 7;
  });
}

function plasterSources(): TextureSet {
  const trowel = noise(10, 10, 861), relief = noise(90, 90, 862);
  return bake('plaster', 256, (x, y, u, v, out) => {
    const dust = hash(x, y, 863) - 0.5;
    const c = 248 + trowel(u, v) * 1.5 + dust * 2.5;
    out.r = c;
    out.g = c - 0.3;
    out.b = c - 0.8;
    out.height = 128 + relief(u, v) * 14 + dust * 10;
    out.roughness = 246 + trowel(u, v) * 5 + (hash(x, y, 864) - 0.5) * 7;
  });
}

/** At most eight source sets (24 canvases), regardless of room count, dimensions or tint. */
function sources(kind: SourceKind): TextureSet {
  const existing = sourceCache.get(kind);
  if (existing) return existing;
  let result: TextureSet;
  switch (kind) {
    case 'limestone': result = limestoneSources(); break;
    case 'carpet': result = carpetSources(); break;
    case 'oak': result = oakSources(true); break;
    case 'epoxy': result = epoxySources(); break;
    case 'raised': result = raisedSources(); break;
    case 'furniture-oak': result = oakSources(false); break;
    case 'fabric': result = fabricSources(); break;
    case 'plaster': result = plasterSources(); break;
  }
  sourceCache.set(kind, result);
  return result;
}

/** Texture.clone() shares Source/image; only the UV transform varies per room size.
 * Matching sampler settings and colorSpace also allow Three to reuse the GPU upload.
 * Different tints with matching dimensions reuse these very same texture objects.
 */
function repeating(kind: SourceKind, x: number, y: number): TextureSet {
  const key = `${kind}:${x}:${y}`;
  const existing = repeatCache.get(key);
  if (existing) return existing;
  const base = sources(kind);
  const clone = (original: THREE.CanvasTexture): THREE.CanvasTexture => {
    const result = original.clone();
    result.repeat.set(x, y);
    return result;
  };
  const result = { map: clone(base.map), bumpMap: clone(base.bumpMap), roughnessMap: clone(base.roughnessMap) };
  repeatCache.set(key, result);
  return result;
}

/** width/depth are metres on the top face's ordinary 0..1 UVs (box or plane). */
export function interiorFinish(kind: InteriorFinish, width: number, depth: number, tint?: number): THREE.MeshStandardMaterial {
  if (!Number.isFinite(width) || !Number.isFinite(depth) || width <= 0 || depth <= 0) {
    throw new RangeError('Interior finish width and depth must be positive, finite metres.');
  }
  const finish = finishes[kind];
  const color = tint ?? finish.tint;
  const key = `${kind}:${width}:${depth}:${color}`;
  const existing = floorCache.get(key);
  if (existing) return existing;
  const material = new THREE.MeshStandardMaterial({
    ...(typeof document === 'undefined' ? {} : repeating(kind, width / finish.cycle, depth / finish.cycle)),
    color, roughness: finish.roughness, metalness: finish.metalness,
    bumpScale: finish.bump, opacity: 1,
  });
  material.name = `interior-finish-${kind}`;
  floorCache.set(key, material);
  return material;
}

/** Furniture uses continuous timber veneer / upholstery / paint, without floor joints. */
export function furnishingMaterial(kind: 'oak' | 'fabric' | 'plaster', tint: number): THREE.MeshStandardMaterial {
  const key = `${kind}:${tint}`;
  const existing = furnitureCache.get(key);
  if (existing) return existing;
  const source: SourceKind = kind === 'oak' ? 'furniture-oak' : kind;
  const repeat = kind === 'oak' ? 1 : 2;
  const roughness: Record<FurnishingKind, number> = { oak: 0.67, fabric: 0.99, plaster: 0.97 };
  const bump: Record<FurnishingKind, number> = { oak: 0.00055, fabric: 0.0009, plaster: 0.00035 };
  const material = new THREE.MeshStandardMaterial({
    ...(typeof document === 'undefined' ? {} : repeating(source, repeat, repeat)), color: tint,
    roughness: roughness[kind], bumpScale: bump[kind], metalness: 0, opacity: 1,
  });
  material.name = `interior-furnishing-${kind}`;
  furnitureCache.set(key, material);
  return material;
}

/** A generic local desktop illustration, with no telemetry, metrics, dates or live data. */
export function monitorMaterial(): THREE.MeshBasicMaterial {
  if (screenMaterial) return screenMaterial;
  // Geometry-only tooling has no DOM and never uploads a rendered material.
  if (typeof document === 'undefined') return new THREE.MeshBasicMaterial({ color: 0x91a69a });
  const { image, ctx } = canvas(512, 320);
  const background = ctx.createLinearGradient(0, 0, 512, 320);
  background.addColorStop(0, '#778e85');
  background.addColorStop(1, '#a7b5a6');
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, 512, 320);
  // Desktop menu and small launcher; intentionally no fabricated labels or readings.
  ctx.fillStyle = '#d6ded6';
  ctx.fillRect(0, 0, 512, 19);
  ctx.fillStyle = '#51645b';
  ctx.fillRect(12, 6, 7, 7);
  ctx.fillRect(28, 8, 36, 3);
  for (let i = 0; i < 3; i++) ctx.fillRect(76 + i * 30, 8, 20, 3);
  ctx.fillStyle = '#63796f';
  ctx.fillRect(173, 297, 166, 18);
  for (let i = 0; i < 6; i++) {
    ctx.fillStyle = i === 1 ? '#e0d8c1' : '#b9c7bb';
    ctx.fillRect(185 + i * 25, 301, 11, 10);
  }
  // One document window, crisp toolbar, navigation pane and neutral writing surface.
  ctx.fillStyle = 'rgba(32,49,41,0.16)';
  ctx.fillRect(49, 42, 423, 243);
  ctx.fillStyle = '#e0e5df';
  ctx.fillRect(44, 36, 423, 243);
  ctx.fillStyle = '#b7c5bc';
  ctx.fillRect(44, 36, 423, 24);
  for (let i = 0; i < 3; i++) {
    ctx.fillStyle = ['#899f90', '#c2c7ab', '#d0d6c8'][i];
    ctx.fillRect(53 + i * 12, 44, 6, 6);
  }
  ctx.font = '10px sans-serif';
  ctx.fillStyle = '#415b4c';
  ctx.fillText('Workspace', 209, 52);
  ctx.fillStyle = '#cbd4cb';
  ctx.fillRect(44, 60, 91, 219);
  ctx.fillStyle = '#b4c3b6';
  ctx.fillRect(49, 75, 81, 18);
  ctx.fillStyle = '#4d6557';
  ctx.fillText('Notes', 63, 87);
  ctx.fillText('Files', 63, 111);
  for (let i = 0; i < 4; i++) {
    ctx.fillStyle = '#94aa99';
    ctx.fillRect(56, 129 + i * 21, 6, 7);
    ctx.fillStyle = '#a0b0a1';
    ctx.fillRect(69, 131 + i * 21, 40 + i % 2 * 11, 3);
  }
  ctx.fillStyle = '#eff0e8';
  ctx.fillRect(135, 60, 332, 24);
  for (let i = 0; i < 7; i++) {
    ctx.fillStyle = i === 0 ? '#718b79' : '#a2b1a3';
    ctx.fillRect(148 + i * 19, 68, 7, 7);
  }
  ctx.fillStyle = '#bdc9bc';
  ctx.fillRect(316, 66, 131, 11);
  ctx.fillStyle = '#dde2d9';
  ctx.fillRect(135, 84, 332, 195);
  ctx.fillStyle = '#f1f0e7';
  ctx.fillRect(163, 99, 277, 168);
  ctx.fillStyle = '#718876';
  ctx.fillRect(185, 120, 91, 6);
  for (let paragraph = 0; paragraph < 3; paragraph++) {
    for (let line = 0; line < 4; line++) {
      ctx.fillStyle = line === 3 ? '#c4cdc0' : '#b3bfae';
      const length = line === 3 ? 123 + paragraph * 17 : 222 - (line + paragraph) % 3 * 12;
      ctx.fillRect(185, 140 + paragraph * 37 + line * 6, length, 2);
    }
  }
  const map = texture(image, 'interior-monitor-desktop-color', true);
  screenMaterial = new THREE.MeshBasicMaterial({ map, color: 0xffffff, opacity: 1, toneMapped: false });
  screenMaterial.name = 'interior-monitor-screen';
  return screenMaterial;
}
