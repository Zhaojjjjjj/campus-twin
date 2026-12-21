/** Declarative Campus IR v1 schema, validator, compiler and exporter for data-driven spatial onboarding. */
import type { BuildingCfg, CampusCfg, DataSrcCfg } from './campus';
import {
  FLOOR_PROGRAMS,
  registerFloorPrograms,
  type FloorProgram,
  type InteriorPalette,
  type RoomKind
} from '../world/interior-plan';

export interface CampusIRRecipe {
  kind: RoomKind;
  title: string;
  weight?: number;
}

export interface CampusIRFloorProgram {
  title: string;
  brief: string;
  palette: InteriorPalette;
  spine: number;
  north: CampusIRRecipe[];
  south: CampusIRRecipe[];
  anchor?: CampusIRRecipe & { width: number };
}

export interface CampusIRBuilding extends BuildingCfg {
  floorPrograms?: CampusIRFloorProgram[];
}

export interface CampusIRExternalModel {
  buildingId: string;
  url: string;
  format: 'gltf' | 'glb';
  scale?: [number, number, number];
  offset?: [number, number, number];
}

export interface CampusIR {
  version: 1;
  campus: {
    name: string;
    width: number;
    depth: number;
  };
  buildings: CampusIRBuilding[];
  externalModels?: CampusIRExternalModel[];
  dataSource?: DataSrcCfg;
}

export interface CompiledCampusIR {
  campus: CampusCfg;
  floorPrograms: Record<string, FloorProgram[]>;
  externalModels: CampusIRExternalModel[];
  dataSource?: DataSrcCfg;
}

export type CampusIRValidation =
  | { ok: true; value: CampusIR }
  | { ok: false; errors: string[] };

const BUILDING_KINDS = new Set<BuildingCfg['kind']>(['office', 'datacenter', 'lab', 'hall']);
const ROOM_KINDS = new Set<RoomKind>([
  'reception', 'exhibition', 'cafe', 'lounge', 'work', 'meeting', 'studio', 'library',
  'training', 'executive', 'lab', 'workshop', 'rack', 'noc', 'utility', 'auditorium',
  'dining', 'seminar'
]);
const SAFE_ID = /^[A-Za-z0-9_-]{1,32}$/;
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;

function isObj(v: unknown): v is Record<string, unknown> {
  return Boolean(v && typeof v === 'object' && !Array.isArray(v));
}

function isNonEmptyStr(v: unknown, max = 160): v is string {
  return typeof v === 'string' && v.trim().length > 0 && v.length <= max && !CONTROL_CHARS.test(v);
}

function isPosNum(v: unknown, max = 100_000): v is number {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 && v <= max;
}

function isSafeModelUrl(v: unknown): v is string {
  if (!isNonEmptyStr(v, 512)) return false;
  if (v.startsWith('/') && !v.startsWith('//') && !/\s/.test(v)) return true;
  if (v.startsWith('./') && !/\s/.test(v)) return true;
  try {
    const parsed = new URL(v);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function validatePalette(raw: unknown, path: string, errors: string[]): InteriorPalette | null {
  if (!isObj(raw)) { errors.push(`${path}: palette 必须是对象`); return null; }
  const keys = ['accent', 'fabric', 'timber', 'floor', 'wall'] as const;
  const out = {} as InteriorPalette;
  for (const k of keys) {
    const val = raw[k];
    if (typeof val !== 'number' || !Number.isInteger(val) || val < 0 || val > 0xffffff) {
      errors.push(`${path}.${k}: 必须是 0x000000..0xffffff 的颜色整数`);
      return null;
    }
    out[k] = val;
  }
  return out;
}

function validateRecipe(raw: unknown, path: string, errors: string[]): { kind: RoomKind; title: string; weight: number } | null {
  if (!isObj(raw)) { errors.push(`${path}: 房间配置必须是对象`); return null; }
  if (typeof raw.kind !== 'string' || !ROOM_KINDS.has(raw.kind as RoomKind)) {
    errors.push(`${path}.kind: 无效的房间类型`);
    return null;
  }
  if (!isNonEmptyStr(raw.title, 80)) {
    errors.push(`${path}.title: 必须是非空字符串`);
    return null;
  }
  const weight = raw.weight === undefined ? 1 : raw.weight;
  if (!isPosNum(weight, 100)) {
    errors.push(`${path}.weight: 必须是正数`);
    return null;
  }
  return { kind: raw.kind as RoomKind, title: raw.title.trim(), weight };
}

function validateFloorProgram(raw: unknown, path: string, errors: string[]): CampusIRFloorProgram | null {
  if (!isObj(raw)) { errors.push(`${path}: 楼层方案必须是对象`); return null; }
  if (!isNonEmptyStr(raw.title, 100)) errors.push(`${path}.title: 必须是非空字符串`);
  if (!isNonEmptyStr(raw.brief, 160)) errors.push(`${path}.brief: 必须是非空字符串`);
  const palette = validatePalette(raw.palette, `${path}.palette`, errors);
  if (typeof raw.spine !== 'number' || !Number.isFinite(raw.spine) || Math.abs(raw.spine) > 20) {
    errors.push(`${path}.spine: 必须是有限数值`);
  }
  if (!Array.isArray(raw.north) || raw.north.length === 0) errors.push(`${path}.north: 至少包含一个房间`);
  if (!Array.isArray(raw.south) || raw.south.length === 0) errors.push(`${path}.south: 至少包含一个房间`);
  const north = Array.isArray(raw.north)
    ? raw.north.map((item, i) => validateRecipe(item, `${path}.north[${i}]`, errors)).filter(Boolean) as { kind: RoomKind; title: string; weight: number }[]
    : [];
  const south = Array.isArray(raw.south)
    ? raw.south.map((item, i) => validateRecipe(item, `${path}.south[${i}]`, errors)).filter(Boolean) as { kind: RoomKind; title: string; weight: number }[]
    : [];
  let anchor: (CampusIRRecipe & { width: number }) | undefined;
  if (raw.anchor !== undefined) {
    const base = validateRecipe(raw.anchor, `${path}.anchor`, errors);
    const width = isObj(raw.anchor) ? raw.anchor.width : undefined;
    if (!isPosNum(width, 100)) errors.push(`${path}.anchor.width: 必须是正数`);
    else if (base) anchor = { ...base, width };
  }
  if (!palette || !isNonEmptyStr(raw.title, 100) || !isNonEmptyStr(raw.brief, 160) || typeof raw.spine !== 'number') return null;
  return {
    title: raw.title.trim(),
    brief: raw.brief.trim(),
    palette,
    spine: raw.spine,
    north,
    south,
    ...(anchor ? { anchor } : {})
  };
}

export function validateCampusIR(input: unknown): CampusIRValidation {
  const errors: string[] = [];
  if (!isObj(input)) return { ok: false, errors: ['Campus IR 根节点必须是对象'] };
  if (input.version !== 1) errors.push('version 必须为 1');

  if (!isObj(input.campus)) {
    errors.push('campus 必须是对象');
  } else {
    if (!isNonEmptyStr(input.campus.name, 100)) errors.push('campus.name 必须是非空字符串');
    if (!isPosNum(input.campus.width, 10_000)) errors.push('campus.width 必须是正数');
    if (!isPosNum(input.campus.depth, 10_000)) errors.push('campus.depth 必须是正数');
  }

  const seenIds = new Set<string>();
  const buildings: CampusIRBuilding[] = [];
  if (!Array.isArray(input.buildings) || input.buildings.length === 0) {
    errors.push('buildings 必须是非空数组');
  } else {
    input.buildings.forEach((b, idx) => {
      const path = `buildings[${idx}]`;
      if (!isObj(b)) { errors.push(`${path}: 必须是对象`); return; }
      if (typeof b.id !== 'string' || !SAFE_ID.test(b.id)) errors.push(`${path}.id: 必须是 1-32 位字母数字下划线`);
      else if (seenIds.has(b.id)) errors.push(`${path}.id: 楼栋 ID "${b.id}" 重复`);
      else seenIds.add(b.id);
      if (!isNonEmptyStr(b.name, 100)) errors.push(`${path}.name: 必须是非空字符串`);
      if (!isNonEmptyStr(b.desc, 160)) errors.push(`${path}.desc: 必须是非空字符串`);
      if (typeof b.x !== 'number' || !Number.isFinite(b.x)) errors.push(`${path}.x: 必须是有限数值`);
      if (typeof b.z !== 'number' || !Number.isFinite(b.z)) errors.push(`${path}.z: 必须是有限数值`);
      if (!isPosNum(b.w, 500)) errors.push(`${path}.w: 必须是正数`);
      if (!isPosNum(b.d, 500)) errors.push(`${path}.d: 必须是正数`);
      if (typeof b.floors !== 'number' || !Number.isInteger(b.floors) || b.floors < 1 || b.floors > 50) {
        errors.push(`${path}.floors: 必须是 1..50 的整数`);
      }
      if (!isPosNum(b.floorH, 30)) errors.push(`${path}.floorH: 必须是正数`);
      if (typeof b.kind !== 'string' || !BUILDING_KINDS.has(b.kind as BuildingCfg['kind'])) {
        errors.push(`${path}.kind: 无效的楼栋类型`);
      }
      let floorPrograms: CampusIRFloorProgram[] | undefined;
      if (b.floorPrograms !== undefined) {
        if (!Array.isArray(b.floorPrograms) || (typeof b.floors === 'number' && b.floorPrograms.length !== b.floors)) {
          errors.push(`${path}.floorPrograms: 数量必须与 floors 一致`);
        } else {
          floorPrograms = b.floorPrograms
            .map((fp, fi) => validateFloorProgram(fp, `${path}.floorPrograms[${fi}]`, errors))
            .filter(Boolean) as CampusIRFloorProgram[];
        }
      }
      if (errors.length === 0) {
        buildings.push({
          id: b.id as string,
          name: (b.name as string).trim(),
          desc: (b.desc as string).trim(),
          x: b.x as number,
          z: b.z as number,
          w: b.w as number,
          d: b.d as number,
          floors: b.floors as number,
          floorH: b.floorH as number,
          kind: b.kind as BuildingCfg['kind'],
          ...(floorPrograms ? { floorPrograms } : {})
        });
      }
    });
  }

  const externalModels: CampusIRExternalModel[] = [];
  if (input.externalModels !== undefined) {
    if (!Array.isArray(input.externalModels)) {
      errors.push('externalModels 必须是数组');
    } else {
      input.externalModels.forEach((m, idx) => {
        const path = `externalModels[${idx}]`;
        if (!isObj(m)) { errors.push(`${path}: 必须是对象`); return; }
        if (typeof m.buildingId !== 'string' || !seenIds.has(m.buildingId)) errors.push(`${path}.buildingId: 未引用已注册楼栋`);
        if (!isSafeModelUrl(m.url)) errors.push(`${path}.url: 必须是安全的相对路径或 HTTP(S) 地址`);
        if (m.format !== 'gltf' && m.format !== 'glb') errors.push(`${path}.format: 仅支持 gltf 或 glb`);
        const vec3 = (val: unknown, label: string): [number, number, number] | undefined => {
          if (val === undefined) return undefined;
          if (!Array.isArray(val) || val.length !== 3 || !val.every(n => typeof n === 'number' && Number.isFinite(n))) {
            errors.push(`${path}.${label}: 必须是长度为 3 的有限数值数组`);
            return undefined;
          }
          return [val[0], val[1], val[2]];
        };
        const scale = vec3(m.scale, 'scale');
        const offset = vec3(m.offset, 'offset');
        if (errors.length === 0) {
          externalModels.push({
            buildingId: m.buildingId as string,
            url: m.url as string,
            format: m.format as 'gltf' | 'glb',
            ...(scale ? { scale } : {}),
            ...(offset ? { offset } : {})
          });
        }
      });
    }
  }

  let dataSource: DataSrcCfg | undefined;
  if (input.dataSource !== undefined) {
    if (!isObj(input.dataSource) || !['mock', 'ws', 'rest'].includes(input.dataSource.mode as string)) {
      errors.push('dataSource.mode 必须是 mock / ws / rest');
    } else {
      dataSource = {
        mode: input.dataSource.mode as DataSrcCfg['mode'],
        ...(typeof input.dataSource.wsUrl === 'string' ? { wsUrl: input.dataSource.wsUrl } : {}),
        ...(typeof input.dataSource.restUrl === 'string' ? { restUrl: input.dataSource.restUrl } : {}),
        ...(typeof input.dataSource.restPollMs === 'number' && Number.isFinite(input.dataSource.restPollMs) && input.dataSource.restPollMs > 0
          ? { restPollMs: Math.round(input.dataSource.restPollMs) }
          : {})
      };
    }
  }

  if (errors.length > 0) return { ok: false, errors };
  const c = input.campus as Record<string, unknown>;
  return {
    ok: true,
    value: {
      version: 1,
      campus: {
        name: (c.name as string).trim(),
        width: c.width as number,
        depth: c.depth as number
      },
      buildings,
      ...(externalModels.length ? { externalModels } : {}),
      ...(dataSource ? { dataSource } : {})
    }
  };
}

export function compileCampusIR(ir: CampusIR): CompiledCampusIR {
  const floorPrograms: Record<string, FloorProgram[]> = {};
  const buildings: BuildingCfg[] = ir.buildings.map(({ floorPrograms: custom, ...cfg }) => {
    if (custom) {
      floorPrograms[cfg.id] = custom.map(fp => ({
        title: fp.title,
        brief: fp.brief,
        palette: { ...fp.palette },
        spine: fp.spine,
        north: fp.north.map(r => ({ kind: r.kind, title: r.title, weight: r.weight ?? 1 })),
        south: fp.south.map(r => ({ kind: r.kind, title: r.title, weight: r.weight ?? 1 })),
        ...(fp.anchor ? { anchor: { kind: fp.anchor.kind, title: fp.anchor.title, weight: fp.anchor.weight ?? 1, width: fp.anchor.width } } : {})
      }));
    }
    return cfg;
  });

  return {
    campus: {
      name: ir.campus.name,
      width: ir.campus.width,
      depth: ir.campus.depth,
      buildings
    },
    floorPrograms,
    externalModels: ir.externalModels ?? [],
    dataSource: ir.dataSource
  };
}

export function applyCampusIR(ir: CampusIR): CompiledCampusIR {
  const compiled = compileCampusIR(ir);
  for (const [buildingId, programs] of Object.entries(compiled.floorPrograms)) {
    registerFloorPrograms(buildingId, programs);
  }
  return compiled;
}

export function exportCampusIR(
  campus: CampusCfg,
  programs: Record<string, FloorProgram[]> = FLOOR_PROGRAMS,
  dataSource?: DataSrcCfg
): CampusIR {
  return {
    version: 1,
    campus: {
      name: campus.name,
      width: campus.width,
      depth: campus.depth
    },
    buildings: campus.buildings.map(b => ({
      ...b,
      ...(programs[b.id] ? {
        floorPrograms: programs[b.id].map(fp => ({
          title: fp.title,
          brief: fp.brief,
          palette: { ...fp.palette },
          spine: fp.spine,
          north: fp.north.map(r => ({ kind: r.kind, title: r.title, weight: r.weight })),
          south: fp.south.map(r => ({ kind: r.kind, title: r.title, weight: r.weight })),
          ...(fp.anchor ? { anchor: { ...fp.anchor } } : {})
        }))
      } : {})
    })),
    ...(dataSource ? { dataSource: { ...dataSource } } : {})
  };
}
