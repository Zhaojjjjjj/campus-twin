import type { AssetInfo } from './data/types';

export type SpatialTarget =
  | { kind: 'overview' }
  | { kind: 'room'; id: string }
  | { kind: 'asset'; id: string };

export interface SpatialViewV1 {
  version: 1;
  level: 'campus' | 'building' | 'floor';
  buildingId?: string;
  floorIdx?: number;
  target: SpatialTarget;
  view: 'perspective' | 'top';
  exploded: boolean;
  timeMinutes: number;
}

export interface SpatialAsset {
  id: string;
  type: AssetInfo['type'];
  buildingId: string;
  floorIdx: number;
}

export interface SpatialCatalog {
  buildings: readonly { id: string; floors: number }[];
  assets: ReadonlyMap<string, SpatialAsset>;
  hasRoom(buildingId: string, floorIdx: number, id: string): boolean;
  /** A finite 1-based floor from current telemetry, when available. */
  elevatorFloor?(id: string): number | undefined;
}

export interface SpatialViewResult {
  view: SpatialViewV1;
  warning?: string;
}

const defaultView = (): SpatialViewV1 => ({
  version: 1, level: 'campus', target: { kind: 'overview' },
  view: 'perspective', exploded: false, timeMinutes: 600
});

const record = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);

const buildingAt = (catalog: SpatialCatalog, id: string | undefined) =>
  id === undefined ? undefined : catalog.buildings.find(building => building.id === id);

const validFloor = (building: { floors: number }, floorIdx: number): boolean =>
  Number.isInteger(floorIdx) && floorIdx >= 0 && floorIdx < building.floors;

function parentBuilding(catalog: SpatialCatalog, id: string | undefined): SpatialViewV1 {
  const building = buildingAt(catalog, id);
  return building
    ? { ...defaultView(), level: 'building', buildingId: building.id }
    : defaultView();
}

function parentFloor(catalog: SpatialCatalog, buildingId: string | undefined, floorIdx: number | undefined): SpatialViewV1 {
  const building = buildingAt(catalog, buildingId);
  if (!building) return defaultView();
  if (floorIdx === undefined || !validFloor(building, floorIdx)) return parentBuilding(catalog, building.id);
  return { ...defaultView(), level: 'floor', buildingId: building.id, floorIdx };
}

function normalizeAssetTarget(
  view: SpatialViewV1,
  catalog: SpatialCatalog,
  requestedBuilding: { id: string; floors: number },
  requestedFloor?: number
): SpatialViewResult {
  if (view.target.kind !== 'asset') return { view };
  const asset = catalog.assets.get(view.target.id);
  if (!asset) return { view: requestedFloor === undefined ? parentBuilding(catalog, requestedBuilding.id) : parentFloor(catalog, requestedBuilding.id, requestedFloor), warning: '设备不存在，已显示上级空间。' };
  const assetBuilding = buildingAt(catalog, asset.buildingId);
  if (!assetBuilding || !validFloor(assetBuilding, asset.floorIdx)) {
    return { view: parentFloor(catalog, requestedBuilding.id, requestedFloor), warning: '设备空间信息无效，已显示该楼层总览。' };
  }
  if (asset.type !== 'elevator') {
    const conflict = requestedBuilding.id !== asset.buildingId || requestedFloor !== asset.floorIdx;
    return {
      view: { ...view, level: 'floor', buildingId: asset.buildingId, floorIdx: asset.floorIdx },
      ...(conflict ? { warning: '已按设备登记位置调整楼栋和楼层。' } : {})
    };
  }
  const explicitFloor = requestedBuilding.id === asset.buildingId && requestedFloor !== undefined ? requestedFloor : undefined;
  const telemeteredFloor = catalog.elevatorFloor?.(asset.id);
  const telemetryValid = typeof telemeteredFloor === 'number' && Number.isInteger(telemeteredFloor) && telemeteredFloor >= 1 && telemeteredFloor <= assetBuilding.floors;
  const floorIdx = explicitFloor ?? (telemetryValid ? telemeteredFloor! - 1 : 0);
  const needsHint = explicitFloor === undefined && !telemetryValid;
  const conflict = requestedBuilding.id !== asset.buildingId;
  return {
    view: { ...view, level: 'floor', buildingId: asset.buildingId, floorIdx },
    ...(needsHint || conflict ? { warning: needsHint
      ? '电梯楼层尚未同步，已定位到1F厅门。'
      : '已按电梯登记楼栋定位，并选择当前有效厅门。' } : {})
  };
}

function normalizeTarget(view: SpatialViewV1, catalog: SpatialCatalog): SpatialViewResult {
  if (view.level === 'campus') return { view: { ...view, buildingId: undefined, floorIdx: undefined, target: { kind: 'overview' }, exploded: false } };
  const building = buildingAt(catalog, view.buildingId);
  if (!building) return { view: defaultView(), warning: '链接中的楼栋不存在，已回到园区总览。' };
  if (view.level === 'building') {
    if (view.target.kind === 'room') return { view: parentBuilding(catalog, building.id), warning: '房间目标需要楼层，已回到楼栋总览。' };
    if (view.target.kind === 'asset') return normalizeAssetTarget(view, catalog, building);
    return { view: { ...view, buildingId: building.id, floorIdx: undefined } };
  }
  if (view.floorIdx === undefined || !validFloor(building, view.floorIdx)) {
    return { view: parentBuilding(catalog, building.id), warning: '链接中的楼层无效，已回到楼栋总览。' };
  }
  if (view.target.kind === 'room') {
    if (catalog.hasRoom(building.id, view.floorIdx, view.target.id)) return { view: { ...view, buildingId: building.id } };
    return { view: parentFloor(catalog, building.id, view.floorIdx), warning: '房间不存在，已显示该楼层总览。' };
  }
  if (view.target.kind === 'asset') return normalizeAssetTarget(view, catalog, building, view.floorIdx);
  return { view: { ...view, buildingId: building.id } };
}

/** Normalize untrusted URL/bookmark state to a registered semantic parent. */
export function normalizeSpatialView(input: unknown, catalog: SpatialCatalog): SpatialViewResult {
  if (!record(input)) return { view: defaultView(), warning: '空间链接格式无效，已回到园区总览。' };
  if (input.version !== 1) return { view: defaultView(), warning: '空间视图版本无法识别，已回到园区总览。' };
  const warnings: string[] = [];
  let level = input.level;
  if (!['campus', 'building', 'floor'].includes(level as string)) {
    level = 'campus'; warnings.push('空间层级无效，已回到园区总览。');
  }
  let buildingId = typeof input.buildingId === 'string' ? input.buildingId : undefined;
  let floorIdx = typeof input.floorIdx === 'number' && Number.isInteger(input.floorIdx) ? input.floorIdx : undefined;
  let target: SpatialTarget = { kind: 'overview' };
  if (record(input.target)) {
    if (input.target.kind === 'room' && typeof input.target.id === 'string' && input.target.id.length <= 160) target = { kind: 'room', id: input.target.id };
    else if (input.target.kind === 'asset' && typeof input.target.id === 'string' && input.target.id.length <= 160) target = { kind: 'asset', id: input.target.id };
    else if (input.target.kind !== 'overview') warnings.push('空间目标无效，已显示上级空间。');
  } else if (input.target !== undefined) warnings.push('空间目标格式无效，已显示上级空间。');
  const view: SpatialViewV1 = {
    version: 1,
    level: level as SpatialViewV1['level'],
    ...(buildingId !== undefined ? { buildingId } : {}),
    ...(floorIdx !== undefined ? { floorIdx } : {}),
    target,
    view: input.view === 'top' ? 'top' : 'perspective',
    exploded: input.exploded === true,
    timeMinutes: typeof input.timeMinutes === 'number' && Number.isFinite(input.timeMinutes)
      ? Math.round(Math.max(0, Math.min(1440, input.timeMinutes))) : 600
  };
  if (input.view !== undefined && input.view !== 'top' && input.view !== 'perspective') warnings.push('视角无效，已使用透视视角。');
  if (input.timeMinutes !== undefined && (typeof input.timeMinutes !== 'number' || !Number.isFinite(input.timeMinutes) || input.timeMinutes < 0 || input.timeMinutes > 1440)) warnings.push('场景时间无效，已使用安全时间。');
  if (view.level === 'campus') {
    if (input.buildingId !== undefined || input.floorIdx !== undefined || target.kind !== 'overview' || input.exploded === true) warnings.push('园区总览不支持楼栋、楼层或设备目标。');
    view.buildingId = undefined; view.floorIdx = undefined; view.target = { kind: 'overview' }; view.exploded = false;
  } else if (!buildingAt(catalog, buildingId)) {
    warnings.push('楼栋不存在，已回到园区总览。');
    Object.assign(view, defaultView());
  } else if (view.level === 'building') {
    view.floorIdx = undefined;
  } else if (floorIdx === undefined || !validFloor(buildingAt(catalog, buildingId)!, floorIdx)) {
    warnings.push('楼层无效，已回到楼栋总览。');
    // Change only spatial scope; the normalized projection and time remain valid.
    Object.assign(view, { level: 'building', floorIdx: undefined, target: { kind: 'overview' }, exploded: false });
  }
  if (view.level !== 'building' && view.exploded) {
    view.exploded = false;
    warnings.push('仅楼栋总览支持楼层展开，已关闭展开状态。');
  }
  const resolved = normalizeTarget(view, catalog);
  // An invalid target changes spatial scope, not a valid time or projection choice.
  resolved.view.view = view.view;
  resolved.view.timeMinutes = view.timeMinutes;
  if (resolved.view.level !== 'building' && resolved.view.exploded) {
    resolved.view.exploded = false;
    warnings.push('设备定位不支持楼层展开，已关闭展开状态。');
  }
  if (resolved.warning) warnings.push(resolved.warning);
  return warnings.length ? { view: resolved.view, warning: warnings.join(' ') } : { view: resolved.view };
}

function parseSegment(segment: string): string {
  return decodeURIComponent(segment);
}

/** Decode a compact, versioned hash. Floor numbers in URLs are 1-based. */
export function decodeSpatialHash(hash: string, catalog: SpatialCatalog): SpatialViewResult {
  const source = hash.startsWith('#') ? hash.slice(1) : hash;
  const split = source.indexOf('?');
  const path = split < 0 ? source : source.slice(0, split);
  const queryText = split < 0 ? '' : source.slice(split + 1);
  const fallback = (warning: string): SpatialViewResult => ({ view: defaultView(), warning });
  let segments: string[];
  try { segments = path.split('/').map(parseSegment); }
  catch { return fallback('链接编码无效，已回到园区总览。'); }
  if (segments[0] !== 'v1') return fallback('链接版本无法识别，已回到园区总览。');
  let route: Pick<SpatialViewV1, 'level' | 'buildingId' | 'floorIdx'>;
  if (segments.length === 2 && segments[1] === 'campus') route = { level: 'campus' };
  else if (segments.length === 3 && segments[1] === 'building') route = { level: 'building', buildingId: segments[2] };
  else if (segments.length === 4 && segments[1] === 'floor') {
    const floorNumber = Number(segments[3]);
    route = { level: 'floor', buildingId: segments[2], floorIdx: floorNumber - 1 };
  } else return fallback('链接空间路径无效，已回到园区总览。');

  const warnings: string[] = [];
  const params = new URLSearchParams(queryText);
  const allowed = new Set(['view', 'exploded', 'time', 'room', 'asset']);
  if ([...params.keys()].some(key => !allowed.has(key))) warnings.push('链接包含未知参数，已忽略。');
  const values: Record<string, string> = {};
  let duplicate = false;
  for (const key of allowed) {
    const all = params.getAll(key);
    if (all.length > 1) { duplicate = true; warnings.push('链接参数重复，已使用安全默认值。'); }
    else if (all.length === 1) values[key] = all[0];
  }
  const view = values.view === undefined || values.view === 'perspective' || values.view === 'top' ? values.view ?? 'perspective' : 'perspective';
  if (values.view !== undefined && values.view !== 'perspective' && values.view !== 'top') warnings.push('链接视角无效，已使用透视视角。');
  const parsedTime = values.time === undefined ? 600 : Number(values.time);
  const time = Number.isFinite(parsedTime) ? Math.round(Math.max(0, Math.min(1440, parsedTime))) : 600;
  if (values.time !== undefined && time !== parsedTime) warnings.push('链接时间无效，已调整为安全时间。');
  const explodedValid = values.exploded === undefined || values.exploded === '1' || values.exploded === '0';
  if (!explodedValid) warnings.push('楼层展开参数无效，已关闭展开。');
  const invalidTarget = duplicate || (!!values.room && !!values.asset);
  if (!!values.room && !!values.asset) warnings.push('链接不能同时指定房间和设备，已显示该层总览。');
  const target: SpatialTarget = invalidTarget ? { kind: 'overview' }
    : values.room ? { kind: 'room', id: values.room }
      : values.asset ? { kind: 'asset', id: values.asset } : { kind: 'overview' };
  const parsed: SpatialViewV1 = {
    version: 1, level: route.level,
    ...(route.buildingId !== undefined ? { buildingId: route.buildingId } : {}),
    ...(route.floorIdx !== undefined ? { floorIdx: route.floorIdx } : {}),
    target, view,
    exploded: explodedValid && values.exploded === '1',
    timeMinutes: time
  };
  const normalized = normalizeSpatialView(parsed, catalog);
  if (normalized.warning) warnings.push(normalized.warning);
  return warnings.length ? { view: normalized.view, warning: warnings.join(' ') } : { view: normalized.view };
}

/** Canonical order makes links and history deduplication deterministic. */
export function encodeSpatialHash(view: SpatialViewV1): string {
  const route = view.level === 'campus' ? 'v1/campus'
    : view.level === 'building' ? `v1/building/${encodeURIComponent(view.buildingId ?? '')}`
      : `v1/floor/${encodeURIComponent(view.buildingId ?? '')}/${(view.floorIdx ?? 0) + 1}`;
  const params = new URLSearchParams();
  if (view.target.kind === 'room') params.set('room', view.target.id);
  else if (view.target.kind === 'asset') params.set('asset', view.target.id);
  if (view.view === 'top') params.set('view', 'top');
  if (view.level === 'building' && view.exploded) params.set('exploded', '1');
  params.set('time', String(view.timeMinutes));
  return `#${route}?${params.toString()}`;
}

/** Replace only the fragment; nested deployment paths and existing query parameters survive. */
export function withSpatialHash(href: string, view: SpatialViewV1): string {
  return `${href.split('#', 1)[0]}${encodeSpatialHash(view)}`;
}
