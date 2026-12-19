/** Canvas 文字精灵：楼栋名、楼层号、房间名标签 */
import * as THREE from 'three';

export interface LabelOpts {
  /** 世界高度（米） */
  height?: number;
  fg?: string;
  bg?: string;
  border?: string;
  fontPx?: number;
  bold?: boolean;
  depthTest?: boolean;
}

interface CachedLabel {
  texture: THREE.CanvasTexture;
  material: THREE.SpriteMaterial;
  aspect: number;
}

const labelCache = new Map<string, CachedLabel>();

export function makeLabel(text: string, opts: LabelOpts = {}): THREE.Sprite {
  const {
    height = 3,
    fg = '#3c5346',
    bg = 'rgba(248, 248, 238, 0.94)',
    border = 'rgba(97, 126, 104, 0.26)',
    fontPx = 42,
    bold = true,
    depthTest = true
  } = opts;

  const key = `${text}\0${fg}\0${bg}\0${border}\0${fontPx}\0${bold}\0${depthTest}`;
  let entry = labelCache.get(key);
  if (!entry) {
    const pad = 18;
    const font = `${bold ? '600 ' : ''}${fontPx}px "PingFang SC", "Microsoft YaHei", sans-serif`;
    const c = document.createElement('canvas');
    const ctx = c.getContext('2d')!;
    ctx.font = font;
    const w = Math.ceil(ctx.measureText(text).width) + pad * 2;
    const h = fontPx + pad * 2;
    c.width = w;
    c.height = h;
    const ctx2 = c.getContext('2d')!;
    ctx2.font = font;

    const r = 14;
    ctx2.fillStyle = bg;
    ctx2.strokeStyle = border;
    ctx2.lineWidth = 3;
    ctx2.beginPath();
    ctx2.roundRect(2, 2, w - 4, h - 4, r);
    ctx2.fill();
    ctx2.stroke();

    ctx2.fillStyle = fg;
    ctx2.textAlign = 'center';
    ctx2.textBaseline = 'middle';
    ctx2.fillText(text, w / 2, h / 2 + 2);

    const texture = new THREE.CanvasTexture(c);
    texture.colorSpace = THREE.SRGBColorSpace;
    texture.anisotropy = 4;
    const material = new THREE.SpriteMaterial({
      map: texture,
      transparent: true,
      depthWrite: false,
      depthTest,
      toneMapped: false
    });
    entry = { texture, material, aspect: w / h };
    labelCache.set(key, entry);
  }

  const sprite = new THREE.Sprite(entry.material);
  sprite.scale.set(height * entry.aspect, height, 1);
  sprite.renderOrder = 10;
  return sprite;
}
