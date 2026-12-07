/** 装配建筑沙盘、设备状态与空间工作台。数据协议和资产 ID 保持兼容。 */
import * as THREE from 'three';
import { createEngine } from './core/engine';
import { initPicking } from './core/interact';
import { CAMPUS, DATA_SOURCE } from './config/campus';
import { buildCampus } from './world/campus';
import { buildBuilding, type BuildingBuild } from './world/building';
import type { PropHandle } from './world/props';
import { store } from './data/store';
import { MockTwinSource } from './data/mockSource';
import { RestTwinSource, WsTwinSource, UnavailableTwinSource } from './data/remoteSource';
import { compileAssetMapping, type CompiledAssetMapping } from './data/assetMapping';
import { ASSET_TYPE_NAME, floorLabel, type AssetInfo, type AssetState, type CommandReceipt, type SourceHealth, type TwinSource } from './data/types';
import { createHud } from './ui/hud';
import { createWorkspace } from './ui/workspace';
import { ViewBookmarks } from './data/bookmarks';
import { renderDetail, type DetailButton } from './ui/detail';
import type { InteriorPlan, PlannedRoom } from './world/interior-plan';
import { decodeSpatialHash, encodeSpatialHash, normalizeSpatialView, withSpatialHash, type SpatialCatalog, type SpatialViewV1 } from './navigation';

const canvas = document.getElementById('scene') as HTMLCanvasElement;
const engine = (() => {
  try { return createEngine(canvas); }
  catch (error) {
    (document.getElementById('webgl-error') as HTMLElement).hidden = false;
    console.error('无法创建园区三维场景', error);
    throw error;
  }
})();
const campus = buildCampus();
engine.scene.add(campus.group);
const buildings = CAMPUS.buildings.map(buildBuilding);
const handles = new Map<string, PropHandle>();
for (const building of buildings) {
  engine.scene.add(building.group);
  for (const floor of building.floors) {
    for (const asset of floor.assets) {
      store.register(asset.info);
      if (asset.handle) handles.set(asset.info.id, asset.handle);
      store.on(asset.info.id, state => building.applyState(asset.info.id, state));
    }
    for (const pick of floor.instPicks) {
      pick.mesh.userData.pick = { kind: 'asset', id: '', resolve: pick.resolve };
    }
  }
}

let mode: 'campus' | 'building' | 'floor' = 'campus';
let currentBuilding: BuildingBuild | null = null;
let currentFloor = -1;
let view: 'perspective' | 'top' = 'perspective';
let currentRoom = '';
let exploded = false;
let selectedId: string | null = null;
let locatedSelection = false;
let unsubscribeDetail: (() => void) | null = null;
let refreshDetail: (() => void) | null = null;
let hoverBuildingId: string | null = null;
let lastBuildingNavigation = -Infinity;
let timeMinutes = 600;
let appliedHash = '';
const spatialCatalog: SpatialCatalog = {
  buildings: CAMPUS.buildings,
  assets: store.assets,
  hasRoom(buildingId, floorIdx, id) {
    const building = buildings.find(b => b.cfg.id === buildingId);
    const plan = building?.floors[floorIdx]?.group.userData.interiorPlan as InteriorPlan | undefined;
    return Boolean(plan?.rooms.some(room => room.id === id));
  },
  elevatorFloor: id => store.elevatorTel.get(id)?.floor
};
const selection = new THREE.Box3Helper(new THREE.Box3(), 0x678b69);
selection.name = 'asset-selection';
selection.visible = false;
engine.scene.add(selection);

function formatTime(hour: number) {
  const minutes = Math.round(hour * 60);
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

const hud = createHud(document.getElementById('ui') as HTMLElement, {
  onBuilding: openBuilding,
  onFloor: enterFloor,
  onRoom: focusRoom,
  onWorkspace(section) { workspace.open(section); },
  onHome: goCampus,
  onBuildingLevel: goBuildingLevel,
  onAlarm() {
    const report = (receipt: CommandReceipt | void) => {
      if (receipt?.status === 'failed') store.applyEvent({ kind: 'log', text: `演练未启动：${receipt.reason || '请求失败，结果未确认'}` });
    };
    try {
      const result = store.injectAlarm(!store.drillActive);
      if (result && typeof (result as Promise<CommandReceipt>).then === 'function') {
        void Promise.resolve(result).then(report, error => report({ status: 'failed', reason: error instanceof Error ? error.message : '请求失败，结果未确认' }));
      } else report(result as CommandReceipt | void);
    } catch (error) { report({ status: 'failed', reason: error instanceof Error ? error.message : '请求失败，结果未确认' }); }
  },
  onExplode: toggleExploded,
  onTime(hour) { applySpatialView({ ...captureSpatialView(), timeMinutes: Math.round(hour * 60) }, 'replace', .75, true); },
  onView(next) { applySpatialView({ ...captureSpatialView(), view: next }, 'push', .75, true); },
  onReset() {
    const next = captureSpatialView();
    if (next.target.kind === 'room') next.target = { kind: 'overview' };
    applySpatialView({ ...next, view: 'perspective' }, 'push', .75, true);
  },
  onZoom(factor) {
    const target = engine.controls.target.clone();
    const offset = engine.camera.position.clone().sub(target);
    const distance = THREE.MathUtils.clamp(offset.length() * factor, engine.controls.minDistance, engine.controls.maxDistance);
    engine.flyTo(target.clone().add(offset.normalize().multiplyScalar(distance)), target, 0.35);
  }
});
hud.setBuildings(CAMPUS.buildings.map(b => ({ id: b.id, name: b.name, desc: b.desc, floors: b.floors })));
hud.setContext('campus');
hud.setView('perspective');
hud.setClock('10:00');
const workspace = createWorkspace(document.getElementById('ui') as HTMLElement, {
  buildings: CAMPUS.buildings,
  assets: store.assets,
  getState: id => store.getState(id),
  getFreshness: id => store.getFreshness(id),
  getHealth: () => store.sourceHealth,
  onState: cb => store.onAny(() => cb()),
  onFreshness: cb => store.onFreshness(cb),
  onHealth: cb => store.onHealth(cb),
  bookmarks: new ViewBookmarks(spatialCatalog),
  events: store.events,
  getView: () => normalizeSpatialView(captureSpatialView(true), spatialCatalog).view,
  locateAsset: showAssetDetail,
  applyView: next => { applySpatialView(next); },
  beforeOpen: () => hud.prepareWorkspace(),
  onOriginChange: () => refreshDetail?.()
});
// Coalesce snapshot work, but deliver every ticker transition in order.
const presentedEvents = new Set<string>();
// Bound temporary ID bookkeeping even during a synchronous burst before the next frame.
const presentedEventBudget = (store.assets.size * 2 + 202) * 2;
let eventSummaryFrame = 0;
function refreshEventSummary() {
  const active = store.events.active;
  const retained = [...active, ...store.events.history];
  presentedEvents.clear();
  for (const item of retained) presentedEvents.add(item.id);
  hud.setEventSummary(active.length, retained.filter(item => !item.read).length);
}
store.events.onChange(record => {
  hud.updateEvent(record, !presentedEvents.has(record.id));
  presentedEvents.add(record.id);
  if (presentedEvents.size > presentedEventBudget) refreshEventSummary();
  if (eventSummaryFrame) return;
  eventSummaryFrame = requestAnimationFrame(() => {
    eventSummaryFrame = 0;
    refreshEventSummary();
  });
});
store.onAlarm(on => hud.alarm(on));
let compiledAssetMapping: CompiledAssetMapping | undefined;
let sourceConfigError: string | undefined;
if (DATA_SOURCE.assetMapping !== undefined) {
  if (DATA_SOURCE.mode === 'mock') {
    sourceConfigError = '资产映射只能用于 WebSocket 或 REST，不支持模拟数据源';
  } else {
    const compiled = compileAssetMapping(DATA_SOURCE.assetMapping, store.assets);
    if (!compiled.ok) sourceConfigError = compiled.reason;
    else compiledAssetMapping = compiled.value;
  }
}
const sourceOptions = compiledAssetMapping ? { mapping: compiledAssetMapping } : undefined;
let source: TwinSource;
if (sourceConfigError) {
  source = new UnavailableTwinSource('unknown', sourceConfigError);
} else if (DATA_SOURCE.mode === 'ws') {
  source = DATA_SOURCE.wsUrl
    ? new WsTwinSource(DATA_SOURCE.wsUrl, sourceOptions)
    : new UnavailableTwinSource('ws', '配置错误：未设置 WebSocket 地址');
} else if (DATA_SOURCE.mode === 'rest') {
  source = DATA_SOURCE.restUrl
    ? new RestTwinSource(DATA_SOURCE.restUrl, DATA_SOURCE.restPollMs, undefined, sourceOptions)
    : new UnavailableTwinSource('rest', '配置错误：未设置 REST 地址');
} else {
  source = new MockTwinSource();
}
const sourcePresentationKey = (health: SourceHealth) => JSON.stringify([
  store.sourceLabel, health.kind, health.status, health.error,
  store.sourceCapabilities.readOnly, store.sourceCapabilities.reason
]);
let sourcePresentation = '';
store.onHealth(health => {
  const key = sourcePresentationKey(health);
  if (key === sourcePresentation) return;
  sourcePresentation = key;
  hud.setSource(store.sourceLabel, health);
  hud.alarm(store.alarmActive);
});
store.bindSource(source);
source.start();
hud.setSource(store.sourceLabel, store.sourceHealth);
window.addEventListener('pagehide', () => source.stop());
window.addEventListener('pageshow', event => { if (event.persisted) source.start(); });

// 构图以真实可见包围盒和视口比例为准，不把模型裁在窗口边缘。
function frame(box: THREE.Box3, duration = 1.0, samples?: THREE.Vector3[]) {
  const center = box.getCenter(new THREE.Vector3());
  const direction = view === 'top' ? new THREE.Vector3(0, 1, 0.002) : mode === 'floor' ? new THREE.Vector3(-0.92, 1.3, 1.25) : new THREE.Vector3(1.05, 1.25, 1.3);
  direction.normalize();
  const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), direction).normalize();
  const up = new THREE.Vector3().crossVectors(direction, right).normalize();
  const tan = Math.tan(THREE.MathUtils.degToRad(engine.camera.fov / 2));
  const aspect = Math.max(0.35, engine.camera.aspect);
  const fraction = mode === 'campus' ? 0.90 : 0.8;
  const points = samples ?? [];
  if (!samples) for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) points.push(new THREE.Vector3(x, y, z));
  let distance = 20;
  for (const point of points) {
    const corner = point.clone().sub(center);
    const depth = corner.dot(direction);
    distance = Math.max(distance,
      depth + Math.abs(corner.dot(right)) / (tan * aspect * fraction),
      depth + Math.abs(corner.dot(up)) / (tan * fraction));
  }
  engine.flyTo(center.clone().add(direction.multiplyScalar(distance * 1.04)), center, duration);
}

function clearRoomFocus() {
  setRoomLabels(true);
  currentRoom = '';
  hud.setRoom('');
}
function resetView(duration = 1.0) {
  engine.scene.updateMatrixWorld(true);
  if (selectedId) {
    const bounds = selection.visible ? selection.box : assetBounds(selectedId, locatedSelection);
    if (bounds) { frame(bounds.clone().expandByScalar(1.7), duration); return; }
  }
  if (currentRoom) { frameRoom(currentRoom, duration); return; }
  if (mode === 'floor' && currentBuilding) {
    const b = currentBuilding.cfg;
    const y = currentFloor * b.floorH;
    frame(new THREE.Box3(
      new THREE.Vector3(b.x - b.w / 2 - 1.5, y, b.z - b.d / 2 - 1.5),
      new THREE.Vector3(b.x + b.w / 2 + 1.5, y + b.floorH, b.z + b.d / 2 + 1.5)
    ), duration);
  } else if (mode === 'building' && currentBuilding) {
    const b = currentBuilding.cfg;
    const height = b.floors * b.floorH + (exploded ? (b.floors - 1) * b.floorH : 0) + 3;
    frame(new THREE.Box3(
      new THREE.Vector3(b.x - b.w / 2 - 5, 0, b.z - b.d / 2 - 5),
      new THREE.Vector3(b.x + b.w / 2 + 5, height, b.z + b.d / 2 + 5)
    ), duration);
  } else {
    const points: THREE.Vector3[] = [];
    for (const x of [-CAMPUS.width / 2 - 4, CAMPUS.width / 2 + 4]) for (const z of [-CAMPUS.depth / 2 - 4, CAMPUS.depth / 2 + 4]) points.push(new THREE.Vector3(x, -1.4, z));
    for (const b of CAMPUS.buildings) {
      for (const x of [b.x - b.w / 2 - 1, b.x + b.w / 2 + 1]) for (const z of [b.z - b.d / 2 - 1, b.z + b.d / 2 + 1]) for (const y of [0, b.floors * b.floorH + 5]) points.push(new THREE.Vector3(x, y, z));
    }
    frame(new THREE.Box3(new THREE.Vector3(-CAMPUS.width / 2 - 4, -1.4, -CAMPUS.depth / 2 - 4),
      new THREE.Vector3(CAMPUS.width / 2 + 4, 34, CAMPUS.depth / 2 + 4)), duration, points);
  }
}

function setRoomLabels(visible: boolean) {
  currentBuilding?.floors[currentFloor]?.setRoomLabelsVisible(visible);
}
function focusRoom(id: string) {
  if (mode !== 'floor') return;
  applySpatialView({ ...captureSpatialView(), target: id ? { kind: 'room', id } : { kind: 'overview' } });
}
function frameRoom(id: string, duration = .75) {
  if (mode !== 'floor' || !currentBuilding) return;
  const plan = currentBuilding.floors[currentFloor].group.userData.interiorPlan as InteriorPlan;
  const room = plan.rooms.find((entry: PlannedRoom) => entry.id === id);
  if (!room) return;
  const b = currentBuilding.cfg;
  const look = new THREE.Vector3(b.x + (room.x0 + room.x1) / 2, currentFloor * b.floorH + 1, b.z + (room.z0 + room.z1) / 2);
  const span = Math.max(room.x1 - room.x0, room.z1 - room.z0);
  const distance = Math.max(12, span * 1.55, span / Math.max(.5, engine.camera.aspect));
  const direction = view === 'top' ? new THREE.Vector3(0, 1, .002) : new THREE.Vector3(-.92, .8, 1.18);
  engine.flyTo(look.clone().add(direction.normalize().multiplyScalar(distance)), look, duration);
}

function syncScene() {
  engine.setInteriorLighting(mode === 'floor');
  campus.group.visible = mode === 'campus';
  for (const b of buildings) {
    b.group.visible = mode === 'campus' || b === currentBuilding;
    b.setHighlighted(b.cfg.id === hoverBuildingId || b === currentBuilding);
  }
  hud.setContext(mode, currentBuilding?.cfg.id, currentFloor < 0 ? undefined : currentFloor);
  hud.setExploded(exploded);
  hud.tooltip(null);
}
function captureSpatialView(includePicked = false): SpatialViewV1 {
  return {
    version: 1, level: mode,
    ...(currentBuilding ? { buildingId: currentBuilding.cfg.id } : {}),
    ...(mode === 'floor' ? { floorIdx: currentFloor } : {}),
    // Ordinary picks are transient; display controls must not turn them into navigation.
    target: selectedId && (locatedSelection || includePicked) ? { kind: 'asset', id: selectedId } : currentRoom ? { kind: 'room', id: currentRoom } : { kind: 'overview' },
    view, exploded, timeMinutes
  };
}

/** All semantic navigation shares one scene transition and one history boundary. */
function applySpatialView(input: unknown, historyMode: 'push' | 'replace' | 'replay' = 'push', duration = .75, retainPickedSelection = false) {
  const result = normalizeSpatialView(input, spatialCatalog);
  const next = result.view;
  const previous = captureSpatialView();
  if (historyMode === 'replay') workspace.clearOrigin();
  const spaceChanged = next.level !== mode || next.buildingId !== currentBuilding?.cfg.id || next.floorIdx !== (mode === 'floor' ? currentFloor : undefined);
  const targetChanged = JSON.stringify(next.target) !== JSON.stringify(previous.target);
  if (spaceChanged || targetChanged || (selectedId && !locatedSelection && !retainPickedSelection)) {
    clearRoomFocus();
    clearSelection();
  }
  if (spaceChanged) {
    currentBuilding?.setMode('campus');
    currentBuilding = buildings.find(b => b.cfg.id === next.buildingId) ?? null;
    mode = next.level;
    currentFloor = next.floorIdx ?? -1;
    currentBuilding?.setMode(mode, mode === 'floor' ? currentFloor : undefined);
  }
  view = next.view;
  exploded = next.exploded;
  currentBuilding?.setExplodeTarget(exploded ? 1 : 0);
  timeMinutes = next.timeMinutes;
  engine.setTimeOfDay(timeMinutes / 60);
  hud.setClock(formatTime(timeMinutes / 60));
  hud.setView(view);
  if (spaceChanged) syncScene();
  hud.setExploded(exploded);
  if (next.target.kind === 'room') {
    currentRoom = next.target.id;
    hud.setRoom(currentRoom);
    setRoomLabels(false);
  } else if (next.target.kind === 'asset' && (spaceChanged || targetChanged || !selectedId)) {
    mountAssetDetail(next.target.id, assetBounds(next.target.id, true), true);
  }
  const onlyTime = !spaceChanged && !targetChanged && previous.view === view && previous.exploded === exploded;
  if (!onlyTime || !appliedHash || historyMode !== 'replace') resetView(duration);
  const hash = encodeSpatialHash(next);
  if (historyMode !== 'replay' && location.hash !== hash) {
    history[historyMode === 'push' ? 'pushState' : 'replaceState'](null, '', withSpatialHash(location.href, next));
  }
  appliedHash = hash;
  hud.notice(result.warning);
  return result;
}
function enterBuilding(id: string) {
  if (!buildings.some(b => b.cfg.id === id)) return;
  applySpatialView({ ...captureSpatialView(), level: 'building', buildingId: id, floorIdx: undefined, target: { kind: 'overview' }, exploded: false });
}
function openBuilding(id: string) {
  lastBuildingNavigation = performance.now();
  if (mode === 'building' && currentBuilding?.cfg.id === id) enterFloor(0);
  else enterBuilding(id);
}
function enterFloor(index: number) {
  if (!currentBuilding || !Number.isInteger(index) || index < 0 || index >= currentBuilding.cfg.floors) return;
  applySpatialView({ ...captureSpatialView(), level: 'floor', floorIdx: index, target: { kind: 'overview' }, exploded: false });
}
function goBuildingLevel() { if (currentBuilding) enterBuilding(currentBuilding.cfg.id); }
function goCampus() {
  applySpatialView({ ...captureSpatialView(), level: 'campus', buildingId: undefined, floorIdx: undefined, target: { kind: 'overview' }, exploded: false });
}
function toggleExploded() {
  if (mode === 'building') applySpatialView({ ...captureSpatialView(), exploded: !exploded }, 'push', .75, true);
}
function closeAssetDetail() {
  if (!locatedSelection) { clearSelection(); return; }
  applySpatialView({ ...captureSpatialView(), target: { kind: 'overview' } });
}
function showAssetDetail(id: string) {
  const info = store.assets.get(id);
  if (!info) return;
  const explicitFloor = mode === 'floor' && currentBuilding?.cfg.id === info.buildingId;
  applySpatialView({ ...captureSpatialView(), level: explicitFloor ? 'floor' : 'building', buildingId: info.buildingId,
    floorIdx: explicitFloor ? currentFloor : undefined, target: { kind: 'asset', id }, exploded: false });
}

function clearSelection() {
  refreshDetail = null;
  workspace.clearOrigin();
  selectedId = null;
  locatedSelection = false;
  unsubscribeDetail?.();
  unsubscribeDetail = null;
  selection.visible = false;
  hud.hideDetail();
}
function detailButtons(info: AssetInfo, state: AssetState | undefined): DetailButton[] {
  const id = info.id;
  switch (info.type) {
    case 'light': return [{ label: state?.on ? '关灯' : '开灯', kind: 'primary', run: () => store.command({ type: 'light.toggle', id }) }];
    case 'door': return [{ label: state?.open ? '关闭' : '打开', kind: 'primary', run: () => store.command({ type: 'door.toggle', id }) }];
    case 'hydrant': return [{ label: state?.open ? '关闭' : '打开', kind: 'primary', run: () => store.command({ type: 'hydrant.toggle', id }) }];
    case 'fireExtinguisher': return [{ label: '喷射演示', kind: 'warn', run() { handles.get(id)?.demo?.(); return store.command({ type: 'extinguisher.demo', id }); } }];
    case 'smokeDetector': return [{ label: '自检测试', kind: 'warn', run: () => store.command({ type: 'smoke.test', id }) }];
    case 'cctv': return [{ label: '360° 巡航', kind: 'primary', run() { handles.get(id)?.demo?.(); return store.command({ type: 'cctv.sweep', id }); } }];
    case 'elevator': return Array.from({ length: CAMPUS.buildings.find(b => b.id === info.buildingId)?.floors ?? 1 }, (_, f) =>
      ({ label: `${f + 1}F`, run: () => store.command({ type: 'elevator.call', id, floor: f + 1 }) }));
    default: return [];
  }
}
function assetBounds(id: string, landing = false): THREE.Box3 | null {
  engine.scene.updateMatrixWorld(true);
  const handle = handles.get(id);
  if (handle) return new THREE.Box3().setFromObject(handle.object);
  const info = store.assets.get(id);
  const building = buildings.find(b => b.cfg.id === info?.buildingId);
  if (!building) return null;
  if (info?.type === 'elevator') {
    const object = landing ? building.floors[currentFloor]?.shaftDoors.find(door => door.pickId === id)?.object
      : building.group.getObjectByName(`elevator-cab-${id}`);
    return object ? new THREE.Box3().setFromObject(object) : null;
  }
  const floor = building.floors[info?.floorIdx ?? -1];
  if (!floor) return null;
  for (const pick of floor.instPicks) {
    const mesh = pick.mesh as THREE.InstancedMesh;
    for (let i = 0; i < mesh.count; i++) {
      if (pick.resolve(i) !== id) continue;
      mesh.geometry.computeBoundingBox();
      const matrix = new THREE.Matrix4();
      mesh.getMatrixAt(i, matrix);
      matrix.premultiply(mesh.matrixWorld);
      return mesh.geometry.boundingBox!.clone().applyMatrix4(matrix);
    }
  }
  return null;
}
function mountAssetDetail(id: string, bounds = assetBounds(id), located = false) {
  const info = store.assets.get(id);
  if (!info) return;
  clearSelection();
  selectedId = id;
  locatedSelection = located;
  const el = document.createElement('div');
  const render = () => {
    const state = store.getState(id);
    const origin = workspace.getReturnSection(id);
    renderDetail(el, info, state, detailButtons(info, state), closeAssetDetail, store.sourceLabel, {
      source: store.sourceHealth, ...store.getFreshness(id), pending: store.isCommandPending(id),
      capabilities: store.sourceCapabilities
    }, {
      returnLabel: origin === 'search' ? '返回搜索结果' : origin === 'events' ? '返回事件结果' : undefined,
      onReturn: () => workspace.returnToResults(id, el.querySelector<HTMLButtonElement>('.d-return') ?? undefined),
      onShare: () => workspace.open('share', el.querySelector<HTMLButtonElement>('.d-share') ?? undefined)
    });
  };
  const refresh = () => { if (selectedId === id) render(); };
  refreshDetail = refresh;
  let healthPresentation = sourcePresentationKey(store.sourceHealth);
  render();
  hud.showDetail(el);
  const stopHealth = store.onHealth(health => {
    const key = sourcePresentationKey(health);
    if (key === healthPresentation) return;
    healthPresentation = key;
    refresh();
  });
  // Freshness is published after each accepted state update and on independent TTL changes.
  const stopFreshness = store.onFreshness(updatedId => { if (updatedId === id) refresh(); });
  const stopCommand = store.onCommand(updatedId => { if (updatedId === id) refresh(); });
  unsubscribeDetail = () => { stopHealth(); stopFreshness(); stopCommand(); };
  if (bounds) { selection.box.copy(bounds).expandByScalar(0.07); selection.visible = true; }
}

const escapeText = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
initPicking(engine, () => {
  if (mode === 'campus') return buildings.flatMap(b => b.pickMeshes);
  if (!currentBuilding) return [];
  if (mode === 'building' && !exploded) return currentBuilding.pickMeshes;
  return [
    ...currentBuilding.floors.filter(f => f.group.visible).map(f => f.interior),
    ...currentBuilding.group.children.filter(c => c.name.startsWith('elevator-cab-') && c.visible)
  ];
}, {
  onHover(pick, x, y) {
    hoverBuildingId = pick?.data.kind === 'building' ? pick.data.id : null;
    for (const b of buildings) b.setHighlighted(b.cfg.id === hoverBuildingId || b === currentBuilding);
    if (!pick) { hud.tooltip(null); canvas.style.cursor = 'grab'; return; }
    canvas.style.cursor = 'pointer';
    if (pick.data.kind === 'building') {
      const b = CAMPUS.buildings.find(b => b.id === pick.data.id);
      const action = mode === 'building' ? '点击进入 1F 室内 · 下方可选择其他楼层' : '点击查看楼栋 · 再次点击进入室内';
      hud.tooltip(`<b>${escapeText(b?.name ?? pick.data.id)}</b>${action}`, x, y);
    } else {
      const info = store.assets.get(pick.data.id);
      if (info) hud.tooltip(`<b>${escapeText(info.name)}</b>${ASSET_TYPE_NAME[info.type]} · ${floorLabel(info.floorIdx)} · 点击查看档案`, x, y);
    }
  },
  onSelect(pick) {
    if (!pick) { if (selectedId) closeAssetDetail(); return; }
    if (pick.data.kind === 'building') openBuilding(pick.data.id);
    else mountAssetDetail(pick.data.id);
  },
  onDoubleClick(pick) {
    if (pick?.data.kind === 'building') openBuilding(pick.data.id);
    else if (pick && performance.now() - lastBuildingNavigation > 500) {
      const box = assetBounds(pick.data.id);
      if (box) frame(box.clone().expandByScalar(1.7), 0.7);
    }
  }
});

window.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || document.querySelector('dialog[open]') ||
    (event.target as HTMLElement)?.closest('input, textarea, select, [contenteditable="true"]')) return;
  if (event.key === '/') {
    event.preventDefault();
    workspace.open('search');
  } else if (event.key === 'Escape') {
    if (selectedId) closeAssetDetail();
    else if (mode === 'floor') goBuildingLevel();
    else if (mode === 'building') goCampus();
  } else if (event.key.toLowerCase() === 'e') toggleExploded();
});
window.addEventListener('resize', () => requestAnimationFrame(() => resetView(0)));
function restoreSpatialHash(initial = false) {
  // Even a same-hash history entry is a replay, not a fresh result activation.
  if (!initial) workspace.clearOrigin();
  const result = location.hash ? decodeSpatialHash(location.hash, spatialCatalog) : normalizeSpatialView({ version: 1, level: 'campus', target: { kind: 'overview' }, view: 'perspective', exploded: false, timeMinutes: 600 }, spatialCatalog);
  const canonical = encodeSpatialHash(result.view);
  if (!initial && canonical === appliedHash) { if (result.warning) hud.notice(result.warning); return; }
  applySpatialView(result.view, initial ? 'replace' : 'replay', initial ? 0 : .75);
  if (result.warning) hud.notice(result.warning);
}
window.addEventListener('popstate', () => restoreSpatialHash());
window.addEventListener('hashchange', () => restoreSpatialHash());
restoreSpatialHash(true);

const projection = new THREE.Vector3();
let frames = 0, fpsStarted = performance.now();
engine.onTick((dt, time) => {
  const env = { alarm: store.alarmActive, night: engine.nightFactor };
  if (campus.group.visible) campus.update(dt, time, env);
  for (const b of buildings) if (b.group.visible) b.update(dt, time, env);
  const rect = canvas.getBoundingClientRect();
  for (const b of buildings) {
    const height = b.cfg.floors * b.cfg.floorH + (exploded && b === currentBuilding ? (b.cfg.floors - 1) * b.cfg.floorH : 0) + 2.4;
    projection.set(b.cfg.x, height, b.cfg.z).project(engine.camera);
    const x = rect.left + (projection.x + 1) * rect.width / 2;
    const y = rect.top + (1 - projection.y) * rect.height / 2;
    const visible = mode !== 'floor' && b.group.visible && projection.z > -1 && projection.z < 1 &&
      x > rect.left + 40 && x < rect.right - 40 && y > rect.top + 50 && y < rect.bottom - 35;
    hud.positionBuildingLabel(b.cfg.id, x, y, visible);
  }
  frames++;
  const now = performance.now();
  if (now - fpsStarted > 900) { hud.setFps(Math.round(frames * 1000 / (now - fpsStarted))); frames = 0; fpsStarted = now; }
});

const statistics: [string, string[]][] = [
  ['工位', ['desk']], ['照明', ['light']],
  ['消防设备', ['fireExtinguisher', 'smokeDetector', 'hydrant', 'alarmPoint', 'exitSign']],
  ['电梯', ['elevator']], ['摄像头', ['cctv']], ['传感器', ['sensor']]
];
function refreshStats() {
  hud.setStats(statistics.map(([label, types]) => {
    let total = 0, warning = 0;
    for (const type of types) { const count = store.countByType(type); total += count.total; warning += count.warning; }
    return { label, value: warning ? `${total.toLocaleString()} · ${warning} 告警` : total.toLocaleString() };
  }));
}
refreshStats();
setInterval(refreshStats, 2000);

// 运行期诊断接口，沿用原入口并暴露真实场景，便于模型定位与联调。
(window as unknown as Record<string, unknown>).__twin = {
  store, engine, buildings, enterBuilding, enterFloor, goCampus, showAssetDetail,
  resetView, applySpatialView, captureSpatialView,
  get context() { return { mode, buildingId: currentBuilding?.cfg.id, floorIdx: currentFloor, view, exploded, roomId: currentRoom, selectedId, timeMinutes }; }
};
