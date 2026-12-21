/** Hybrid Photo-to-Floor synthesizer: optional Vision API (OpenAI-compatible / Gemini) with deterministic offline pixel & palette analysis fallback. */
import type { BuildingCfg } from '../config/campus';
import type { FloorProgram, InteriorPalette, RoomKind } from './interior-plan';

export type PhotoAnalysisSource = 'vision-api' | 'local-offline';

export interface VisionEndpointConfig {
  provider: 'openai-compatible' | 'gemini';
  url: string;
  apiKey: string;
  model: string;
}

export interface PhotoSampleStats {
  avgLuma: number;
  warmRatio: number;
  coolRatio: number;
  satAvg: number;
  edgeVertical: number;
  edgeHorizontal: number;
  topRgb: [number, number, number];
  bottomRgb: [number, number, number];
  midRgb: [number, number, number];
  timberRgb: [number, number, number];
  accentRgb: [number, number, number];
}

export interface PhotoFloorDraft {
  source: PhotoAnalysisSource;
  confidenceNote: string;
  program: FloorProgram;
  photoCount: number;
}

export const ROOM_KIND_OPTIONS: ReadonlyArray<{ kind: RoomKind; label: string }> = [
  { kind: 'work', label: '开放办公区' },
  { kind: 'meeting', label: '会议室' },
  { kind: 'studio', label: '协作工作室' },
  { kind: 'executive', label: '管理办公室' },
  { kind: 'reception', label: '接待前厅' },
  { kind: 'exhibition', label: '展示空间' },
  { kind: 'cafe', label: '咖啡茶歇' },
  { kind: 'lounge', label: '休闲会客' },
  { kind: 'dining', label: '餐饮空间' },
  { kind: 'library', label: '阅览档案' },
  { kind: 'training', label: '培训教室' },
  { kind: 'seminar', label: '研讨交流' },
  { kind: 'auditorium', label: '报告厅' },
  { kind: 'lab', label: '实验测试' },
  { kind: 'workshop', label: '创客工坊' },
  { kind: 'rack', label: '机房机柜' },
  { kind: 'noc', label: '监控指挥厅' },
  { kind: 'utility', label: '设备辅助间' }
];

const VALID_ROOM_KINDS = new Set<RoomKind>(ROOM_KIND_OPTIONS.map(o => o.kind));
const ANCHOR_KINDS = new Set<RoomKind>(['exhibition', 'auditorium', 'noc', 'library', 'lounge']);
const CUSTOM_FLOORS_KEY = 'campus-twin:custom-floors:v1';
const VISION_ENDPOINT_KEY = 'campus-twin:vision-endpoint:v1';

const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
const rgbToHex = (r: number, g: number, b: number): number =>
  ((clamp(Math.round(r), 0, 255) << 16) | (clamp(Math.round(g), 0, 255) << 8) | clamp(Math.round(b), 0, 255));

export function hexToCss(hex: number): string {
  return `#${(hex & 0xffffff).toString(16).padStart(6, '0')}`;
}

export function parseColorHex(input: unknown): number | undefined {
  if (typeof input === 'number' && Number.isInteger(input) && input >= 0 && input <= 0xffffff) return input;
  if (typeof input === 'string') {
    const clean = input.trim().replace(/^#/, '');
    if (/^[0-9a-fA-F]{6}$/.test(clean)) return Number.parseInt(clean, 16);
  }
  return undefined;
}

function rgbToHsl(r: number, g: number, b: number): [number, number, number] {
  const rn = r / 255, gn = g / 255, bn = b / 255;
  const max = Math.max(rn, gn, bn), min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h = 0;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h * 60, s, l];
}

function hslToRgb(h: number, s: number, l: number): [number, number, number] {
  const hn = ((h % 360) + 360) % 360 / 360;
  const sn = clamp(s, 0, 1);
  const ln = clamp(l, 0, 1);
  if (sn === 0) {
    const v = Math.round(ln * 255);
    return [v, v, v];
  }
  const q = ln < 0.5 ? ln * (1 + sn) : ln + sn - ln * sn;
  const p = 2 * ln - q;
  const hue2rgb = (t: number) => {
    const tt = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    if (tt < 1 / 6) return p + (q - p) * 6 * tt;
    if (tt < 1 / 2) return q;
    if (tt < 2 / 3) return p + (q - p) * (2 / 3 - tt) * 6;
    return p;
  };
  return [Math.round(hue2rgb(hn + 1 / 3) * 255), Math.round(hue2rgb(hn) * 255), Math.round(hue2rgb(hn - 1 / 3) * 255)];
}

function constrainColor(rgb: [number, number, number], sMin: number, sMax: number, lMin: number, lMax: number): number {
  const [h, s, l] = rgbToHsl(rgb[0], rgb[1], rgb[2]);
  const [r, g, b] = hslToRgb(h, clamp(s, sMin, sMax), clamp(l, lMin, lMax));
  return rgbToHex(r, g, b);
}

/** Pure pixel statistics extractor (runs identically in browser Canvas or Node unit tests). */
export function analyzePixelsToStats(rgba: Uint8ClampedArray, width: number, height: number): PhotoSampleStats {
  const w = Math.max(1, Math.trunc(width));
  const h = Math.max(1, Math.trunc(height));
  let totalLuma = 0, totalSat = 0, warmCount = 0, coolCount = 0;
  let topR = 0, topG = 0, topB = 0, topN = 0;
  let midR = 0, midG = 0, midB = 0, midN = 0;
  let botR = 0, botG = 0, botB = 0, botN = 0;
  let timR = 0, timG = 0, timB = 0, timN = 0;
  let accR = 0, accG = 0, accB = 0, accW = 0;
  let edgeV = 0, edgeH = 0, edgeN = 0;

  const lumaAt = (x: number, y: number): number => {
    const idx = (y * w + x) * 4;
    return (0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2]) / 255;
  };

  const count = w * h;
  for (let y = 0; y < h; y++) {
    const ny = y / h;
    for (let x = 0; x < w; x++) {
      const idx = (y * w + x) * 4;
      const r = rgba[idx], g = rgba[idx + 1], b = rgba[idx + 2];
      const luma = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
      const [hue, sat, lit] = rgbToHsl(r, g, b);
      totalLuma += luma;
      totalSat += sat;
      if (r - b > 14) warmCount++;
      else if (b - r > 12) coolCount++;

      if (ny < 0.3) { topR += r; topG += g; topB += b; topN++; }
      else if (ny > 0.7) { botR += r; botG += g; botB += b; botN++; }
      else { midR += r; midG += g; midB += b; midN++; }

      if (hue >= 18 && hue <= 48 && sat >= 0.16 && lit >= 0.22 && lit <= 0.76) {
        timR += r; timG += g; timB += b; timN++;
      }
      if (sat >= 0.22 && lit >= 0.18 && lit <= 0.75) {
        const weight = sat * sat;
        accR += r * weight; accG += g * weight; accB += b * weight; accW += weight;
      }

      if (x + 1 < w && y + 1 < h) {
        const l0 = luma;
        const lx = lumaAt(x + 1, y);
        const ly = lumaAt(x, y + 1);
        edgeV += Math.abs(lx - l0); // vertical boundary has strong horizontal gradient
        edgeH += Math.abs(ly - l0); // horizontal boundary has strong vertical gradient
        edgeN++;
      }
    }
  }

  const avg = (r: number, g: number, b: number, n: number, fb: [number, number, number]): [number, number, number] =>
    n > 0 ? [r / n, g / n, b / n] : fb;

  return {
    avgLuma: totalLuma / Math.max(1, count),
    warmRatio: warmCount / Math.max(1, count),
    coolRatio: coolCount / Math.max(1, count),
    satAvg: totalSat / Math.max(1, count),
    edgeVertical: edgeN > 0 ? edgeV / edgeN : 0,
    edgeHorizontal: edgeN > 0 ? edgeH / edgeN : 0,
    topRgb: avg(topR, topG, topB, topN, [238, 236, 228]),
    bottomRgb: avg(botR, botG, botB, botN, [212, 214, 206]),
    midRgb: avg(midR, midG, midB, midN, [140, 156, 148]),
    timberRgb: avg(timR, timG, timB, timN, [185, 154, 114]),
    accentRgb: accW > 0 ? [accR / accW, accG / accW, accB / accW] : [62, 106, 90]
  };
}

function inferPrimaryRoom(stats: PhotoSampleStats): { kind: RoomKind; title: string; weight: number } {
  // Low-luma cool environments with dense vertical lines strongly match server racks / NOC rooms.
  if (stats.avgLuma < 0.36 && stats.coolRatio >= 0.25) {
    return stats.edgeVertical > stats.edgeHorizontal * 1.15
      ? { kind: 'rack', title: '实景机房区', weight: 1.7 }
      : { kind: 'noc', title: '监控调度厅', weight: 1.5 };
  }
  // Very dark warm spaces often indicate auditorium / screening / presentation halls.
  if (stats.avgLuma < 0.34 && stats.warmRatio >= 0.25) {
    return { kind: 'auditorium', title: '多功能报告厅', weight: 1.6 };
  }
  // Bright cool spaces -> laboratory or clean technical meeting space.
  if (stats.coolRatio > stats.warmRatio + 0.12 && stats.avgLuma >= 0.45) {
    return stats.edgeHorizontal >= stats.edgeVertical
      ? { kind: 'lab', title: '测试实验室', weight: 1.5 }
      : { kind: 'meeting', title: '透明会议室', weight: 1.3 };
  }
  // Warm high-saturation spaces -> hospitality / lounge / cafe / exhibition.
  if (stats.warmRatio >= 0.42 && stats.satAvg >= 0.24) {
    if (stats.avgLuma >= 0.56) return { kind: 'exhibition', title: '主题展示区', weight: 1.5 };
    return stats.warmRatio >= 0.58
      ? { kind: 'cafe', title: '咖啡茶歇区', weight: 1.3 }
      : { kind: 'lounge', title: '会客休闲区', weight: 1.4 };
  }
  // Balanced warm-neutral daylight office spaces.
  if (stats.edgeVertical > stats.edgeHorizontal * 1.1) {
    return { kind: 'studio', title: '协作工作室', weight: 1.5 };
  }
  return { kind: 'work', title: '开放办公区', weight: 1.8 };
}

const COMPLEMENT_RECIPES: Record<RoomKind, Array<{ kind: RoomKind; title: string; weight: number }>> = {
  work: [
    { kind: 'meeting', title: '项目会议室', weight: 1.2 },
    { kind: 'studio', title: '小组协作间', weight: 1.2 },
    { kind: 'lounge', title: '茶歇交流区', weight: 1.0 }
  ],
  studio: [
    { kind: 'work', title: '研发办公区', weight: 1.6 },
    { kind: 'seminar', title: '方案评审室', weight: 1.2 },
    { kind: 'cafe', title: '创意茶歇区', weight: 0.9 }
  ],
  meeting: [
    { kind: 'work', title: '团队办公区', weight: 1.7 },
    { kind: 'lounge', title: '会前等候区', weight: 1.1 },
    { kind: 'executive', title: '洽谈室', weight: 1.0 }
  ],
  rack: [
    { kind: 'noc', title: '值守监控室', weight: 1.3 },
    { kind: 'utility', title: '配电辅助间', weight: 1.0 },
    { kind: 'workshop', title: '设备检修间', weight: 1.1 }
  ],
  noc: [
    { kind: 'work', title: '调度支持区', weight: 1.4 },
    { kind: 'meeting', title: '交接会议室', weight: 1.1 },
    { kind: 'utility', title: '备品工具间', weight: 1.0 }
  ],
  lab: [
    { kind: 'work', title: '研发办公区', weight: 1.5 },
    { kind: 'workshop', title: '样机装配间', weight: 1.2 },
    { kind: 'utility', title: '样品准备间', weight: 0.9 }
  ],
  exhibition: [
    { kind: 'reception', title: '接待前厅', weight: 1.3 },
    { kind: 'meeting', title: '访客洽谈室', weight: 1.1 },
    { kind: 'cafe', title: '咖啡会客区', weight: 1.2 }
  ],
  cafe: [
    { kind: 'lounge', title: '休闲会客区', weight: 1.3 },
    { kind: 'work', title: '共享办公区', weight: 1.6 },
    { kind: 'meeting', title: '轻会议室', weight: 1.1 }
  ],
  lounge: [
    { kind: 'work', title: '开放办公区', weight: 1.6 },
    { kind: 'meeting', title: '商务会议室', weight: 1.2 },
    { kind: 'cafe', title: '茶水接待区', weight: 1.0 }
  ],
  auditorium: [
    { kind: 'reception', title: '签到前厅', weight: 1.2 },
    { kind: 'lounge', title: '嘉宾休息室', weight: 1.1 },
    { kind: 'seminar', title: '分会场研讨室', weight: 1.2 }
  ],
  reception: [
    { kind: 'exhibition', title: '品牌展廊', weight: 1.4 },
    { kind: 'meeting', title: '洽谈室', weight: 1.1 },
    { kind: 'lounge', title: '访客休息区', weight: 1.1 }
  ],
  library: [
    { kind: 'work', title: '安静办公区', weight: 1.5 },
    { kind: 'seminar', title: '专题研讨室', weight: 1.2 },
    { kind: 'lounge', title: '阅读休闲区', weight: 1.0 }
  ],
  training: [
    { kind: 'seminar', title: '分组讨论室', weight: 1.2 },
    { kind: 'meeting', title: '讲师准备室', weight: 1.0 },
    { kind: 'lounge', title: '课间休息区', weight: 1.0 }
  ],
  executive: [
    { kind: 'meeting', title: '行政会议室', weight: 1.4 },
    { kind: 'work', title: '秘书办公区', weight: 1.2 },
    { kind: 'lounge', title: '商务会客厅', weight: 1.3 }
  ],
  workshop: [
    { kind: 'lab', title: '测试验证室', weight: 1.4 },
    { kind: 'utility', title: '工具零件间', weight: 1.0 },
    { kind: 'studio', title: '设计协作间', weight: 1.2 }
  ],
  utility: [
    { kind: 'workshop', title: '运维工坊', weight: 1.3 },
    { kind: 'work', title: '工程师办公区', weight: 1.4 },
    { kind: 'lab', title: '系统测试间', weight: 1.2 }
  ],
  dining: [
    { kind: 'cafe', title: '饮品吧台区', weight: 1.2 },
    { kind: 'lounge', title: '餐叙休闲区', weight: 1.3 },
    { kind: 'meeting', title: '交流包间', weight: 1.0 }
  ],
  seminar: [
    { kind: 'training', title: '培训教室', weight: 1.5 },
    { kind: 'meeting', title: '小组会议室', weight: 1.1 },
    { kind: 'lounge', title: '交流茶歇区', weight: 1.0 }
  ]
};

export function buildPaletteFromStats(statsList: readonly PhotoSampleStats[]): InteriorPalette {
  const n = Math.max(1, statsList.length);
  const avgRgb = (pick: (s: PhotoSampleStats) => [number, number, number]): [number, number, number] => {
    let r = 0, g = 0, b = 0;
    for (const s of statsList) { const c = pick(s); r += c[0]; g += c[1]; b += c[2]; }
    return [r / n, g / n, b / n];
  };
  return {
    wall: constrainColor(avgRgb(s => s.topRgb), 0.03, 0.14, 0.90, 0.95),
    floor: constrainColor(avgRgb(s => s.bottomRgb), 0.04, 0.16, 0.80, 0.89),
    fabric: constrainColor(avgRgb(s => s.midRgb), 0.10, 0.28, 0.50, 0.64),
    timber: constrainColor(avgRgb(s => s.timberRgb), 0.22, 0.42, 0.50, 0.64),
    accent: constrainColor(avgRgb(s => s.accentRgb), 0.24, 0.46, 0.34, 0.48)
  };
}

/** Synthesize a balanced, valid FloorProgram from 1..4 real photo pixel statistics. */
export function synthesizeFloorFromStats(
  statsList: readonly PhotoSampleStats[],
  building: BuildingCfg,
  fallbackReason?: string
): PhotoFloorDraft {
  const safeStats = statsList.length ? statsList : [{
    avgLuma: 0.58, warmRatio: 0.35, coolRatio: 0.15, satAvg: 0.18, edgeVertical: 0.05, edgeHorizontal: 0.05,
    topRgb: [238, 236, 228] as [number, number, number],
    bottomRgb: [215, 218, 210] as [number, number, number],
    midRgb: [138, 154, 144] as [number, number, number],
    timberRgb: [185, 154, 114] as [number, number, number],
    accentRgb: [58, 108, 86] as [number, number, number]
  }];

  const palette = buildPaletteFromStats(safeStats);
  const inferred = safeStats.map((s, idx) => {
    const base = inferPrimaryRoom(s);
    const suffix = safeStats.length > 1 ? ` ${idx + 1}` : '';
    return { kind: base.kind, title: `${base.title}${suffix}`, weight: base.weight };
  });

  const lead = inferred[0];
  const extras = COMPLEMENT_RECIPES[lead.kind] ?? COMPLEMENT_RECIPES.work;
  const pool = [...inferred];
  for (const extra of extras) {
    if (pool.length >= 4) break;
    pool.push({ ...extra });
  }

  let anchor: FloorProgram['anchor'];
  const rest = [...pool];
  if (ANCHOR_KINDS.has(lead.kind) && building.w >= 30) {
    const first = rest.shift()!;
    const maxAnchorW = Math.max(6.2, Math.min(10.5, building.w * 0.26));
    anchor = { ...first, width: Number(maxAnchorW.toFixed(1)) };
  }
  while (rest.length < 4) {
    const fallback = extras[rest.length % extras.length];
    rest.push({ kind: fallback.kind, title: `${fallback.title}`, weight: fallback.weight });
  }

  const mid = Math.ceil(rest.length / 2);
  const north = rest.slice(0, mid);
  const south = rest.slice(mid);
  const kindLabel = ROOM_KIND_OPTIONS.find(o => o.kind === lead.kind)?.label ?? '定制空间';
  const program: FloorProgram = {
    title: `实景生成 · ${kindLabel}`,
    brief: [...(anchor ? [anchor.title] : []), ...north.slice(0, 2).map(r => r.title), ...south.slice(0, 1).map(r => r.title)].join(' / '),
    palette,
    spine: 0,
    ...(anchor ? { anchor } : {}),
    north,
    south
  };

  return {
    source: 'local-offline',
    confidenceNote: fallbackReason
      ? `视觉 API 调用失败（${fallbackReason}），已自动降级为本地离线分析 · 可在下方微调`
      : `本地离线分析（${safeStats.length} 张实景照提取色卡与空间特征）· 可在下方按实景微调`,
    program,
    photoCount: safeStats.length
  };
}

function sanitizeRecipe(raw: unknown): { kind: RoomKind; title: string; weight: number } | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const kind = typeof r.kind === 'string' && VALID_ROOM_KINDS.has(r.kind as RoomKind) ? (r.kind as RoomKind) : 'work';
  const fallbackTitle = ROOM_KIND_OPTIONS.find(o => o.kind === kind)?.label ?? '功能空间';
  const title = typeof r.title === 'string' && r.title.trim().length > 0
    ? r.title.trim().slice(0, 32)
    : fallbackTitle;
  const rawWeight = typeof r.weight === 'number' && Number.isFinite(r.weight) ? r.weight : 1.2;
  return { kind, title, weight: clamp(rawWeight, 0.6, 3.0) };
}

export function sanitizeFloorProgram(raw: unknown, building: BuildingCfg, fallbackPalette?: InteriorPalette): FloorProgram | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const obj = raw as Record<string, unknown>;
  const basePalette: InteriorPalette = fallbackPalette ?? {
    accent: 0x386c56, fabric: 0x839a87, timber: 0xb99b72, floor: 0xdadfd4, wall: 0xf0eee4
  };
  const palObj = obj.palette && typeof obj.palette === 'object' ? (obj.palette as Record<string, unknown>) : {};
  const palette: InteriorPalette = {
    accent: parseColorHex(palObj.accent) ?? basePalette.accent,
    fabric: parseColorHex(palObj.fabric) ?? basePalette.fabric,
    timber: parseColorHex(palObj.timber) ?? basePalette.timber,
    floor: parseColorHex(palObj.floor) ?? basePalette.floor,
    wall: parseColorHex(palObj.wall) ?? basePalette.wall
  };
  const north = Array.isArray(obj.north) ? obj.north.map(sanitizeRecipe).filter(Boolean) as FloorProgram['north'] : [];
  const south = Array.isArray(obj.south) ? obj.south.map(sanitizeRecipe).filter(Boolean) as FloorProgram['south'] : [];
  if (!north.length || !south.length) return null;

  let anchor: FloorProgram['anchor'];
  if (obj.anchor && typeof obj.anchor === 'object') {
    const base = sanitizeRecipe(obj.anchor);
    const widthVal = (obj.anchor as Record<string, unknown>).width;
    const maxW = Math.max(6.0, Math.min(12.0, building.w * 0.30));
    if (base && building.w >= 26) {
      const w = typeof widthVal === 'number' && Number.isFinite(widthVal) ? clamp(widthVal, 5.5, maxW) : Math.min(8.5, maxW);
      anchor = { ...base, width: Number(w.toFixed(1)) };
    }
  }
  const spineRaw = typeof obj.spine === 'number' && Number.isFinite(obj.spine) ? obj.spine : 0;
  const maxSpine = Math.max(0.8, building.d * 0.12);
  const title = typeof obj.title === 'string' && obj.title.trim() ? obj.title.trim().slice(0, 48) : '实景定制楼层';
  const brief = typeof obj.brief === 'string' && obj.brief.trim()
    ? obj.brief.trim().slice(0, 80)
    : [...north.slice(0, 2), ...south.slice(0, 2)].map(r => r.title).join(' / ');

  return {
    title,
    brief,
    palette,
    spine: Number(clamp(spineRaw, -maxSpine, maxSpine).toFixed(2)),
    ...(anchor ? { anchor } : {}),
    north: north.slice(0, 5),
    south: south.slice(0, 5)
  };
}

export function parseVisionFloorResponse(
  rawText: string,
  building: BuildingCfg,
  fallbackPalette?: InteriorPalette
): FloorProgram | null {
  const cleaned = rawText.trim().replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/i, '');
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch {
    const match = cleaned.match(/\{[\s\S]*\}/);
    if (!match) return null;
    try { parsed = JSON.parse(match[0]); } catch { return null; }
  }
  return sanitizeFloorProgram(parsed, building, fallbackPalette);
}

const VISION_SYSTEM_PROMPT = `你是建筑空间与室内数字孪生设计师。根据用户上传的 1~4 张真实室内照片，推断该楼层的空间功能组合与材质配色，并严格仅输出合法 JSON（不要 markdown 包裹）：
{
  "title": "楼层主题名（6-14个中文字）",
  "brief": "简短空间概览（用 / 分隔）",
  "spine": 0,
  "palette": { "wall": "#f0eee4", "floor": "#dadfd4", "timber": "#b99b72", "fabric": "#839a87", "accent": "#386c56" },
  "anchor": { "kind": "exhibition", "title": "可选主空间", "weight": 1, "width": 8.2 },
  "north": [ { "kind": "work", "title": "房间中文名", "weight": 1.6 }, { "kind": "meeting", "title": "会议室", "weight": 1.1 } ],
  "south": [ { "kind": "studio", "title": "协作区", "weight": 1.4 }, { "kind": "lounge", "title": "休息区", "weight": 1.1 } ]
}
约束：
1. kind 只能取自：${ROOM_KIND_OPTIONS.map(o => o.kind).join(', ')}。
2. north 与 south 各包含 2~3 个房间；若无需大型锚点空间可省略 anchor。
3. palette 颜色保持明亮雅致的建筑沙盘质感（wall 明亮浅色，floor 柔和中浅色）。`;

async function loadImageSource(file: Blob): Promise<{ source: CanvasImageSource; width: number; height: number; cleanup(): void }> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file);
      return { source: bitmap, width: bitmap.width, height: bitmap.height, cleanup: () => bitmap.close?.() };
    } catch {
      // Fallback to HTMLImageElement decoding below.
    }
  }
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Image decode failed'));
      el.src = url;
    });
    return {
      source: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      cleanup: () => URL.revokeObjectURL(url)
    };
  } catch (err) {
    URL.revokeObjectURL(url);
    throw err;
  }
}

async function compressImageForAnalysis(file: Blob): Promise<{ dataUrl: string; base64: string; stats: PhotoSampleStats }> {
  const loaded = await loadImageSource(file);
  try {
    // 1. Small sample canvas for instant local pixel analysis
    const sw = Math.min(160, Math.max(16, loaded.width));
    const sh = Math.min(120, Math.max(16, Math.round(loaded.height * (sw / Math.max(1, loaded.width)))));
    const sampleCanvas = document.createElement('canvas');
    sampleCanvas.width = sw;
    sampleCanvas.height = sh;
    const sctx = sampleCanvas.getContext('2d')!;
    sctx.drawImage(loaded.source, 0, 0, sw, sh);
    const imgData = sctx.getImageData(0, 0, sw, sh);
    const stats = analyzePixelsToStats(imgData.data, sw, sh);

    // 2. Compressed JPEG (<= 1024px) for optional Vision API upload
    const scale = Math.min(1, 1024 / Math.max(loaded.width, loaded.height));
    const cw = Math.max(32, Math.round(loaded.width * scale));
    const ch = Math.max(32, Math.round(loaded.height * scale));
    const outCanvas = document.createElement('canvas');
    outCanvas.width = cw;
    outCanvas.height = ch;
    const octx = outCanvas.getContext('2d')!;
    octx.drawImage(loaded.source, 0, 0, cw, ch);
    const dataUrl = outCanvas.toDataURL('image/jpeg', 0.82);
    const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    return { dataUrl, base64, stats };
  } finally {
    loaded.cleanup();
  }
}

async function callVisionApi(
  images: Array<{ dataUrl: string; base64: string }>,
  building: BuildingCfg,
  floorIdx: number,
  endpoint: VisionEndpointConfig
): Promise<string> {
  const userText = `当前楼栋：${building.name}（平面尺寸 ${building.w}m × ${building.d}m，第 ${floorIdx + 1}F）。请根据这 ${images.length} 张实景照片生成该层空间布局 JSON。`;

  if (endpoint.provider === 'gemini') {
    const url = endpoint.url.includes('key=') ? endpoint.url : `${endpoint.url}${endpoint.url.includes('?') ? '&' : '?'}key=${encodeURIComponent(endpoint.apiKey)}`;
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{
          parts: [
            { text: `${VISION_SYSTEM_PROMPT}\n\n${userText}` },
            ...images.map(img => ({ inline_data: { mime_type: 'image/jpeg', data: img.base64 } }))
          ]
        }],
        generationConfig: { responseMimeType: 'application/json' }
      })
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json() as { candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }> };
    const text = data.candidates?.[0]?.content?.parts?.[0]?.text;
    if (!text) throw new Error('模型未返回内容');
    return text;
  }

  const res = await fetch(endpoint.url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...(endpoint.apiKey ? { Authorization: `Bearer ${endpoint.apiKey}` } : {})
    },
    body: JSON.stringify({
      model: endpoint.model,
      response_format: { type: 'json_object' },
      messages: [
        { role: 'system', content: VISION_SYSTEM_PROMPT },
        {
          role: 'user',
          content: [
            { type: 'text', text: userText },
            ...images.map(img => ({ type: 'image_url', image_url: { url: img.dataUrl } }))
          ]
        }
      ]
    })
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json() as { choices?: Array<{ message?: { content?: string } }> };
  const text = data.choices?.[0]?.message?.content;
  if (!text) throw new Error('模型未返回内容');
  return text;
}

export async function analyzePhotosForFloor(
  files: readonly Blob[],
  building: BuildingCfg,
  floorIdx: number,
  endpoint?: VisionEndpointConfig | null
): Promise<PhotoFloorDraft> {
  const limited = files.slice(0, 4);
  const processed = await Promise.all(limited.map(compressImageForAnalysis));
  const statsList = processed.map(p => p.stats);
  const localPalette = buildPaletteFromStats(statsList);

  if (endpoint?.url?.trim() && endpoint?.apiKey?.trim()) {
    try {
      const raw = await callVisionApi(processed, building, floorIdx, endpoint);
      const parsed = parseVisionFloorResponse(raw, building, localPalette);
      if (parsed) {
        return {
          source: 'vision-api',
          confidenceNote: `视觉模型已识别（${endpoint.model || endpoint.provider}，共 ${limited.length} 张实景照）· 可继续微调`,
          program: parsed,
          photoCount: limited.length
        };
      }
      return synthesizeFloorFromStats(statsList, building, '返回 JSON 结构无效');
    } catch (err) {
      const reason = err instanceof Error ? err.message : '网络请求失败';
      return synthesizeFloorFromStats(statsList, building, reason);
    }
  }

  return synthesizeFloorFromStats(statsList, building);
}

export function customFloorKey(buildingId: string, floorIdx: number): string {
  return `${buildingId}:${floorIdx}`;
}

export function loadSavedCustomFloors(buildings: readonly BuildingCfg[], storage: Storage | undefined = globalThis.localStorage): Map<string, FloorProgram> {
  const out = new Map<string, FloorProgram>();
  if (!storage) return out;
  try {
    const raw = storage.getItem(CUSTOM_FLOORS_KEY);
    if (!raw) return out;
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return out;
    const byId = new Map(buildings.map(b => [b.id, b]));
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      const [buildingId, floorStr] = key.split(':');
      const floorIdx = Number(floorStr);
      const b = byId.get(buildingId);
      if (!b || !Number.isInteger(floorIdx) || floorIdx < 0 || floorIdx >= b.floors) continue;
      const sanitized = sanitizeFloorProgram(value, b);
      if (sanitized) out.set(key, sanitized);
    }
  } catch {
    // Ignore corrupt or blocked storage cleanly.
  }
  return out;
}

export function saveCustomFloor(
  buildingId: string,
  floorIdx: number,
  program: FloorProgram,
  storage: Storage | undefined = globalThis.localStorage
): boolean {
  if (!storage) return false;
  try {
    const raw = storage.getItem(CUSTOM_FLOORS_KEY);
    const data: Record<string, FloorProgram> = raw ? (JSON.parse(raw) as Record<string, FloorProgram>) : {};
    data[customFloorKey(buildingId, floorIdx)] = program;
    storage.setItem(CUSTOM_FLOORS_KEY, JSON.stringify(data));
    return true;
  } catch {
    return false;
  }
}

export function removeSavedCustomFloor(
  buildingId: string,
  floorIdx: number,
  storage: Storage | undefined = globalThis.localStorage
): boolean {
  if (!storage) return false;
  try {
    const raw = storage.getItem(CUSTOM_FLOORS_KEY);
    if (!raw) return true;
    const data = JSON.parse(raw) as Record<string, FloorProgram>;
    delete data[customFloorKey(buildingId, floorIdx)];
    if (Object.keys(data).length === 0) storage.removeItem(CUSTOM_FLOORS_KEY);
    else storage.setItem(CUSTOM_FLOORS_KEY, JSON.stringify(data));
    return true;
  } catch {
    return false;
  }
}

export function loadVisionEndpoint(storage: Storage | undefined = globalThis.localStorage): VisionEndpointConfig | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(VISION_ENDPOINT_KEY);
    if (!raw) return null;
    const obj = JSON.parse(raw) as Record<string, unknown>;
    if (!obj || typeof obj !== 'object') return null;
    const provider = obj.provider === 'gemini' ? 'gemini' : 'openai-compatible';
    const url = typeof obj.url === 'string' ? obj.url.trim() : '';
    const apiKey = typeof obj.apiKey === 'string' ? obj.apiKey.trim() : '';
    const model = typeof obj.model === 'string' ? obj.model.trim() : '';
    if (!url) return null;
    return { provider, url, apiKey, model };
  } catch {
    return null;
  }
}

export function saveVisionEndpoint(config: VisionEndpointConfig | null, storage: Storage | undefined = globalThis.localStorage): boolean {
  if (!storage) return false;
  try {
    if (!config || !config.url.trim()) {
      storage.removeItem(VISION_ENDPOINT_KEY);
      return true;
    }
    storage.setItem(VISION_ENDPOINT_KEY, JSON.stringify(config));
    return true;
  } catch {
    return false;
  }
}
