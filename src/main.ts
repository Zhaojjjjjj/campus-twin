/** 装配建筑沙盘、设备状态与空间工作台。数据协议和资产 ID 保持兼容。 */
import * as THREE from 'three';
import { createEngine } from './core/engine';
import { tween, killTask, easeOut, type Task } from './core/tween';
import { initPicking } from './core/interact';
import { CAMPUS, DATA_SOURCE } from './config/campus';
import { buildCampus } from './world/campus';
import { buildBuilding, type BuildingBuild } from './world/building';
import type { PropHandle } from './world/props';
import { store } from './data/store';
import { MockTwinSource } from './data/mockSource';
import { configuredSource } from './data/configuredSource';
import { getModelAssets } from './data/modelCatalog';
import { createInteriorPlan } from './world/interior-plan';
import { ASSET_TYPE_NAME, floorLabel, type AssetInfo, type AssetState, type CommandReceipt, type SourceHealth } from './data/types';
import { createHud, type HudSceneLayout } from './ui/hud';
import { componentBounds } from './world/importedGeometry';
import { buildingComponents } from '../shared/space-model.mjs';
import type { Workspace } from './ui/workspace';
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
const handles = new Map<string, PropHandle>();
for (const info of getModelAssets()) store.register(info);
const buildings = CAMPUS.buildings.map(cfg => buildBuilding(cfg, floor => {
  for (const asset of floor.assets) {
    const id = asset.info.id;
    if (asset.handle) handles.set(id, asset.handle);
    const state = store.getState(id);
    if (state) floor.applyState(id, state);
    floor.applyFreshness(id, store.getFreshness(id));
  }
  for (const pick of floor.instPicks) pick.mesh.userData.pick = { kind:'asset', id:'', resolve:pick.resolve };
}, floor => {
  for (const asset of floor.assets) {
    if (asset.handle && handles.get(asset.info.id) === asset.handle) handles.delete(asset.info.id);
  }
}));
const buildingById = new Map(buildings.map(building => [building.cfg.id, building]));
for (const building of buildings) engine.scene.add(building.group);
store.onAny((id, state) => {
  const info = store.assets.get(id);
  if (!info || info.type === 'elevator') return;
  const building = buildingById.get(info.buildingId);
  building?.applyState(id, state);
  if (mode === 'floor' && currentBuilding === building && currentFloor === info.floorIdx) refreshFloorStatusSummary();
});

let mode: 'campus' | 'building' | 'floor' = 'campus';
let currentBuilding: BuildingBuild | null = null;
let currentFloor = -1;
let statusLayerEnabled = false;
let statusExceptionsOnly = false;
let statusLayerBuilding: BuildingBuild | null = null;
let view: 'perspective' | 'top' = 'perspective';
let currentRoom = '';
let detailReturnRoom = '';
let exploded = false;
let selectedId: string | null = null;
let focusedIfc = false;
let locatedSelection = false;
let unsubscribeDetail: (() => void) | null = null;
let refreshDetail: (() => void) | null = null;
let hoverBuildingId: string | null = null;
let lastBuildingNavigation = -Infinity;
let floorNavigationToken = 0;
let timeMinutes = 600;
let appliedHash = '';
let automaticFraming = true;
let compositionGeneration = 0, layoutFrame = 0;
let framingDestination: THREE.Vector3 | undefined;
let projectionTask: Task | null = null;
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
let queuedResize = false, framingLayoutKey = '';
let framedWidth = 0, framedHeight = 0;
const spatialCatalog: SpatialCatalog = {
  buildings: CAMPUS.buildings,
  assets: store.assets,
  hasRoom(buildingId, floorIdx, id) {
    const building = buildings.find(b => b.cfg.id === buildingId);
    const plan = building && createInteriorPlan(building.cfg, floorIdx);
    return Boolean(plan?.rooms.some(room => room.id === id));
  },
  elevatorFloor: id => store.elevatorTel.get(id)?.floor
};
const selection = new THREE.Box3Helper(new THREE.Box3(), 0x2f8a62);
selection.name = 'asset-selection';
selection.visible = false;
const selectionMaterial = selection.material as THREE.LineBasicMaterial;
selectionMaterial.depthTest = false;
selectionMaterial.transparent = true;
selectionMaterial.opacity = .95;
selection.renderOrder = 6;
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
  onStatusLayer(enabled, exceptionsOnly) {
    const wasEnabled = statusLayerEnabled;
    statusLayerEnabled = enabled;
    statusExceptionsOnly = exceptionsOnly;
    if (mode === 'floor' && currentBuilding && (enabled || wasEnabled)) {
      currentBuilding.setStatusLayer(enabled, exceptionsOnly);
    }
    refreshFloorStatusSummary();
  },
  onHome: goCampus,
  onBuildingLevel: goBuildingLevel,
  onLayout: () => queueSceneLayout(),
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
    abandonAutomaticLayout();
    const target = engine.controls.target.clone();
    const offset = engine.camera.position.clone().sub(target);
    const distance = THREE.MathUtils.clamp(offset.length() * factor, engine.controls.minDistance, engine.controls.maxDistance);
    engine.flyTo(target.clone().add(offset.normalize().multiplyScalar(distance)), target, 0.35);
  }
});
document.getElementById('boot-status')?.remove();
hud.setBuildings(CAMPUS.buildings.map(b => ({ id: b.id, name: b.name, desc: b.desc, floors: b.floors })));
hud.setContext('campus');
hud.setView('perspective');
hud.setClock('10:00');
hud.setStatusLayer(statusLayerEnabled, statusExceptionsOnly);
store.onFreshness((id, freshness) => {
  const info = store.assets.get(id);
  if (!info || info.type === 'elevator') return;
  const building = buildingById.get(info.buildingId);
  building?.applyFreshness(id, freshness);
  if (mode === 'floor' && currentBuilding === building && currentFloor === info.floorIdx) refreshFloorStatusSummary();
});
let workspaceInstance: Workspace | undefined;
let workspaceLoading: Promise<Workspace> | undefined;
function loadWorkspace(): Promise<Workspace> {
  if (workspaceInstance) return Promise.resolve(workspaceInstance);
  workspaceLoading ??= import('./ui/workspace').then(({ createWorkspace }) => {
    workspaceInstance = createWorkspace(document.getElementById('ui') as HTMLElement, {
      buildings: CAMPUS.buildings,
      assets: store.assets,
      getState: id => store.getState(id),
      getFreshness: id => store.getFreshness(id),
      getHealth: () => store.sourceHealth,
      getSourceLabel: () => store.sourceLabel,
      onState: cb => store.onAny(id => cb(id)),
      onFreshness: cb => store.onFreshness(cb),
      onHealth: cb => store.onHealth(cb),
      mapping: DATA_SOURCE.assetMapping,
      simulateSensor() {
        if (source instanceof MockTwinSource && store.sourceHealth.kind === 'mock') source.toggleDemoSensor();
      },
      bookmarks: new ViewBookmarks(spatialCatalog),
      events: store.events,
      getView: () => normalizeSpatialView(captureSpatialView(true), spatialCatalog).view,
      locateAsset: showAssetDetail,
      locateIfc(buildingId, globalId) {
        const building = buildingById.get(buildingId);
        const component = building && buildingComponents(building.cfg).get(globalId);
        if (!building || !component) { hud.notice('当前场景版本中没有该构件，请刷新园区'); return false; }
        const floor = component.floor;
        const objects = floor === null ? building.pickMeshes : building.loadFloor(floor).imported?.children;
        const mesh = objects?.find(o => o.userData.ifcPick);
        if (!(mesh instanceof THREE.Mesh)) { hud.notice('当前场景中没有该 IFC 构件的可定位几何'); return false; }
        applySpatialView({ ...captureSpatialView(), buildingId, level:floor === null ? 'building' : 'floor',
          floorIdx:floor ?? undefined, exploded:false, target:{kind:'overview'} });
        selection.box.copy(componentBounds(mesh, component)).expandByScalar(0.05);
        selection.visible = focusedIfc = true;
        resetView();
        hud.notice([component.name || component.type, component.tag, globalId].filter(Boolean).join(' · '));
        return true;
      },
      applyView: next => { applySpatialView(next); },
      beforeOpen: () => hud.prepareWorkspace(),
      onOriginChange: () => refreshDetail?.()
    });
    return workspaceInstance;
  }).catch(error => {
    workspaceLoading = undefined;
    throw error;
  });
  return workspaceLoading;
}
function withWorkspace(action: (instance: Workspace) => void) {
  void loadWorkspace().then(action).catch(error => {
    console.error('空间工作台加载失败', error);
    hud.notice('空间工作台加载失败，请重试');
  });
}
const workspace: Workspace = {
  open(section, opener, component) {
    withWorkspace(instance => instance.open(section, opener, component));
  },
  openTrend(assetId, opener) {
    withWorkspace(instance => instance.openTrend(assetId, opener));
  },
  getReturnSection(assetId) {
    return workspaceInstance?.getReturnSection(assetId);
  },
  returnToResults(assetId, opener) {
    if (workspaceInstance) return workspaceInstance.returnToResults(assetId, opener);
    withWorkspace(instance => instance.returnToResults(assetId, opener));
  },
  clearOrigin() {
    workspaceInstance?.clearOrigin();
  },
  destroy() {
    workspaceInstance?.destroy();
  }
};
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
const source = configuredSource();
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

function cancelQueuedLayout() {
  cancelAnimationFrame(layoutFrame);
  layoutFrame = 0;
  queuedResize = false;
}
function abandonAutomaticLayout() {
  automaticFraming = false;
  killTask(projectionTask);
  projectionTask = null;
  // A user can take over while the floor-to-building projection is clearing.
  // Do not leave the building view with a half-cleared floor offset.
  if (mode === 'building' && engine.camera.view?.enabled) engine.camera.clearViewOffset();
  cancelQueuedLayout();
}
engine.controls.addEventListener('start', abandonAutomaticLayout);
const compositionKey = (rect: DOMRect, layout: HudSceneLayout) => JSON.stringify([mode, rect.left, rect.top, rect.width, rect.height, layout.safe]);
function queueSceneLayout(resize = false) {
  // Interior HUD changes are presentation only; a real resize may refit an owned view.
  if (!resize && (mode !== 'campus' || !automaticFraming)) return;
  queuedResize ||= resize;
  if (layoutFrame) return;
  const generation = compositionGeneration;
  layoutFrame = requestAnimationFrame(() => {
    layoutFrame = 0;
    const resizeRequested = queuedResize;
    queuedResize = false;
    if (generation !== compositionGeneration) return;
    const rect = canvas.getBoundingClientRect();
    if (resizeRequested && (rect.width !== framedWidth || rect.height !== framedHeight)) {
      if (automaticFraming) resetView(0);
      else {
        killTask(projectionTask);
        projectionTask = null;
        const previous = engine.camera.view;
        if (previous?.enabled) engine.camera.setViewOffset(rect.width, rect.height,
          previous.offsetX * rect.width / previous.fullWidth, previous.offsetY * rect.height / previous.fullHeight, rect.width, rect.height);
        else { engine.camera.aspect = rect.width / Math.max(1, rect.height); engine.camera.updateProjectionMatrix(); }
        framedWidth = rect.width;
        framedHeight = rect.height;
      }
      return;
    }
    if (mode !== 'campus' || !automaticFraming) return;
    const layout = hud.sceneLayout(rect);
    if (compositionKey(rect, layout) === framingLayoutKey) return;
    // Observe arrival, not a wall-clock deadline: reduced motion arrives synchronously,
    // while stalled animation frames may take longer than the requested duration.
    if (framingDestination && engine.camera.position.distanceToSquared(framingDestination) > 1e-6) queueSceneLayout();
    else resetView(0);
  });
}
function setSafeProjection(rect: DOMRect, x: number, y: number, duration: number, clear = false) {
  killTask(projectionTask);
  projectionTask = null;
  const previous = engine.camera.view;
  const fromX = previous?.enabled ? previous.offsetX : 0, fromY = previous?.enabled ? previous.offsetY : 0;
  const update = (k: number) => engine.camera.setViewOffset(rect.width, rect.height,
    fromX + (x - fromX) * k, fromY + (y - fromY) * k, rect.width, rect.height);
  const done = () => { projectionTask = null; if (clear) engine.camera.clearViewOffset(); };
  if (!duration || reducedMotion.matches || (fromX === x && fromY === y)) { update(1); done(); }
  else projectionTask = tween(duration, update, { ease: easeOut, done });
}
function clearSafeProjection(duration = 0) {
  if (engine.camera.view?.enabled) setSafeProjection(canvas.getBoundingClientRect(), 0, 0, duration, true);
  else { killTask(projectionTask); projectionTask = null; }
}

type FrameViewport = { canvas: DOMRect; safe: HudSceneLayout['safe'] };
type FrameOptions = { target?: THREE.Vector3; direction?: THREE.Vector3; minDistance?: number };

// Fit actual bounds into the measured HUD-free viewport, retaining the real orbit target.
function frame(box: THREE.Box3, duration = 1.0, samples?: THREE.Vector3[], viewport?: FrameViewport, options: FrameOptions = {}) {
  const center = options.target ?? box.getCenter(new THREE.Vector3());
  const direction = options.direction?.clone() ?? (view === 'top' ? new THREE.Vector3(0, 1, 0.002) : mode === 'floor' ? new THREE.Vector3(-0.92, 1.3, 1.25) : new THREE.Vector3(1.05, 1.25, 1.3));
  direction.normalize();
  const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), direction).normalize();
  const up = new THREE.Vector3().crossVectors(direction, right).normalize();
  const tan = Math.tan(THREE.MathUtils.degToRad(engine.camera.fov / 2));
  const aspect = viewport ? viewport.canvas.width / Math.max(1, viewport.canvas.height) : Math.max(0.35, engine.camera.aspect);
  let fractionX = .8, fractionY = .8;
  if (viewport) {
    const { canvas: r, safe } = viewport;
    if (safe.right - safe.left < 48 || safe.bottom - safe.top < 48) {
      abandonAutomaticLayout();
      console.warn('室内构图空间不足，请收起完整详情或调整窗口', { mode, safe, width: r.width, height: r.height });
      return;
    }
    fractionX = .90 * (safe.right - safe.left) / r.width;
    fractionY = .90 * (safe.bottom - safe.top) / r.height;
    const sx = (safe.left + safe.right) / 2 - r.left, sy = (safe.top + safe.bottom) / 2 - r.top;
    setSafeProjection(r, r.width / 2 - sx, r.height / 2 - sy, duration);
  } else clearSafeProjection(duration);
  const points = samples ?? [];
  if (!samples) for (const x of [box.min.x, box.max.x]) for (const y of [box.min.y, box.max.y]) for (const z of [box.min.z, box.max.z]) points.push(new THREE.Vector3(x, y, z));
  let distance = options.minDistance ?? 20;
  for (const point of points) {
    const corner = point.clone().sub(center);
    const depth = corner.dot(direction);
    distance = Math.max(distance,
      depth + Math.abs(corner.dot(right)) / (tan * aspect * fractionX),
      depth + Math.abs(corner.dot(up)) / (tan * fractionY));
  }
  const fitted = THREE.MathUtils.clamp(distance * 1.04, engine.controls.minDistance, engine.controls.maxDistance * .95);
  const destination = center.clone().add(direction.multiplyScalar(fitted));
  framingDestination = viewport ? destination : undefined;
  engine.flyTo(destination, center, duration);
}

function clearRoomFocus() {
  setRoomLabels(true);
  currentRoom = '';
  detailReturnRoom = '';
  currentBuilding?.floors[currentFloor]?.setRoomFocus();
  hud.setRoom('');
}
function resetView(duration = 1.0) {
  compositionGeneration++;
  cancelQueuedLayout();
  const rect = canvas.getBoundingClientRect();
  framedWidth = rect.width;
  framedHeight = rect.height;
  automaticFraming = true;
  framingDestination = undefined;
  engine.camera.aspect = rect.width / Math.max(1, rect.height);
  engine.camera.updateProjectionMatrix();
  engine.scene.updateMatrixWorld(true);
  const layout = mode === 'floor' ? hud.sceneLayout(rect, true) : undefined;
  const viewport = layout ? { canvas: rect, safe: layout.safe } : undefined;
  if (focusedIfc) {
    frame(selection.box, duration, undefined, viewport, {minDistance:engine.controls.minDistance});
    return;
  }
  if (selectedId) {
    const bounds = mode === 'floor' ? assetBounds(selectedId, locatedSelection) : selection.visible ? selection.box.clone() : assetBounds(selectedId, locatedSelection);
    if (bounds) {
      frame(mode === 'floor' ? bounds : bounds.expandByScalar(1.7), duration, undefined, viewport,
        mode === 'floor' ? { minDistance: engine.controls.minDistance } : undefined);
      return;
    }
  }
  if (currentRoom) { frameRoom(currentRoom, duration, viewport); return; }
  if (mode === 'floor' && currentBuilding) {
    const b = currentBuilding.cfg;
    const y = currentFloor * b.floorH;
    frame(new THREE.Box3(
      new THREE.Vector3(b.x - b.w / 2 - 1.5, y, b.z - b.d / 2 - 1.5),
      new THREE.Vector3(b.x + b.w / 2 + 1.5, y + b.floorH, b.z + b.d / 2 + 1.5)
    ), duration, undefined, viewport);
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
    const layout = hud.sceneLayout(rect);
    framingLayoutKey = compositionKey(rect, layout);
    frame(new THREE.Box3(new THREE.Vector3(-CAMPUS.width / 2 - 4, -1.4, -CAMPUS.depth / 2 - 4),
      new THREE.Vector3(CAMPUS.width / 2 + 4, 34, CAMPUS.depth / 2 + 4)), duration, points, { canvas: rect, safe: layout.safe });
  }
}

function setRoomLabels(visible: boolean) {
  currentBuilding?.floors[currentFloor]?.setRoomLabelsVisible(visible);
}
function focusRoom(id: string) {
  if (mode !== 'floor') return;
  applySpatialView({ ...captureSpatialView(), target: id ? { kind: 'room', id } : { kind: 'overview' } });
}
function frameRoom(id: string, duration = .75, viewport?: FrameViewport) {
  if (mode !== 'floor' || !currentBuilding) return;
  const plan = currentBuilding.floors[currentFloor]?.group.userData.interiorPlan as InteriorPlan | undefined;
  const room = plan?.rooms.find((entry: PlannedRoom) => entry.id === id);
  if (!room) return;
  const b = currentBuilding.cfg, y = currentFloor * b.floorH;
  const target = new THREE.Vector3(b.x + (room.x0 + room.x1) / 2, y + 1, b.z + (room.z0 + room.z1) / 2);
  const direction = view === 'top' ? new THREE.Vector3(0, 1, .002) : new THREE.Vector3(-.92, .8, 1.18);
  frame(new THREE.Box3(new THREE.Vector3(b.x + room.x0, y, b.z + room.z0),
    new THREE.Vector3(b.x + room.x1, y + b.floorH, b.z + room.z1)), duration, undefined, viewport,
    { target, direction, minDistance: engine.controls.minDistance });
}

function refreshFloorStatusSummary() {
  const summary = mode === 'floor' && currentBuilding
    ? currentBuilding.floors[currentFloor]?.statusSummary()
    : undefined;
  hud.setFloorStatusSummary(summary ?? { total: 0, counts: { unknown: 0, online: 0, offline: 0, warning: 0, alarm: 0 }, stale: 0 });
}
function syncStatusLayerForScene() {
  const next = mode === 'floor' ? currentBuilding : null;
  if (statusLayerBuilding && statusLayerBuilding !== next && statusLayerEnabled) {
    statusLayerBuilding.setStatusLayer(false, statusExceptionsOnly);
  }
  if (next && next !== statusLayerBuilding) next.setStatusLayer(statusLayerEnabled, statusExceptionsOnly);
  statusLayerBuilding = next;
}
function syncScene() {
  engine.setInteriorLighting(mode === 'floor');
  campus.group.visible = mode === 'campus';
  for (const b of buildings) {
    b.group.visible = mode === 'campus' || b === currentBuilding;
    b.setHighlighted(b.cfg.id === hoverBuildingId || b === currentBuilding);
  }
  hud.setContext(mode, currentBuilding?.cfg.id, currentFloor < 0 ? undefined : currentFloor);
  hud.setStatusLayer(statusLayerEnabled, statusExceptionsOnly);
  syncStatusLayerForScene();
  refreshFloorStatusSummary();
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
  // Locating an asset in the room already in focus keeps that room as the detail's return context.
  const assetRoom = next.target.kind === 'asset' ? store.assets.get(next.target.id)?.roomId : undefined;
  const preserveRoom = Boolean(currentRoom) && !spaceChanged && assetRoom === currentRoom;
  detailReturnRoom = preserveRoom ? currentRoom : '';
  if (spaceChanged || targetChanged || (focusedIfc && exploded !== next.exploded) || (selectedId && !locatedSelection && !retainPickedSelection)) {
    if (!preserveRoom) clearRoomFocus();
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
    currentBuilding?.floors[currentFloor]?.setRoomFocus(currentRoom);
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
  floorNavigationToken++;
  applySpatialView({ ...captureSpatialView(), level: 'building', buildingId: id, floorIdx: undefined, target: { kind: 'overview' }, exploded: false });
}
function openBuilding(id: string) {
  lastBuildingNavigation = performance.now();
  if (mode === 'building' && currentBuilding?.cfg.id === id) enterFloor(0);
  else enterBuilding(id);
}
function enterFloor(index: number) {
  if (!currentBuilding || !Number.isInteger(index) || index < 0 || index >= currentBuilding.cfg.floors) return;
  const token = ++floorNavigationToken;
  hud.notice(`正在装配 ${index + 1}F 设备与空间`);
  requestAnimationFrame(() => requestAnimationFrame(() => {
    if (token !== floorNavigationToken || !currentBuilding || index >= currentBuilding.cfg.floors) return;
    applySpatialView({ ...captureSpatialView(), level: 'floor', floorIdx: index, target: { kind: 'overview' }, exploded: false });
  }));
}
function goBuildingLevel() { if (currentBuilding) enterBuilding(currentBuilding.cfg.id); }
function goCampus() {
  floorNavigationToken++;
  applySpatialView({ ...captureSpatialView(), level: 'campus', buildingId: undefined, floorIdx: undefined, target: { kind: 'overview' }, exploded: false });
}
function toggleExploded() {
  if (mode === 'building') applySpatialView({ ...captureSpatialView(), exploded: !exploded }, 'push', .75, true);
}
function closeAssetDetail() {
  if (!locatedSelection) { clearSelection(); return; }
  const returnRoom = detailReturnRoom;
  detailReturnRoom = '';
  applySpatialView({ ...captureSpatialView(), target: returnRoom ? { kind: 'room', id: returnRoom } : { kind: 'overview' } });
}
function showAssetDetail(id: string): boolean {
  const info = store.assets.get(id);
  const building = info && buildingById.get(info.buildingId);
  if (!info || !building || !Number.isInteger(info.floorIdx) || info.floorIdx < 0 || info.floorIdx >= building.cfg.floors) {
    hud.notice(`无法定位设备 ${id}：资产或楼层登记无效。`);
    return false;
  }
  const explicitFloor = mode === 'floor' && currentBuilding?.cfg.id === info.buildingId;
  const result = applySpatialView({ ...captureSpatialView(), level: explicitFloor ? 'floor' : 'building', buildingId: info.buildingId,
    floorIdx: explicitFloor ? currentFloor : undefined, target: { kind: 'asset', id }, exploded: false });
  if (result.view.target.kind !== 'asset' || result.view.target.id !== id) {
    hud.notice(result.warning ?? `无法定位设备 ${id}，已保留当前空间。`);
    return false;
  }
  return true;
}

function clearSelection() {
  refreshDetail = null;
  workspace.clearOrigin();
  selectedId = null;
  locatedSelection = false;
  unsubscribeDetail?.();
  unsubscribeDetail = null;
  selection.visible = false;
  focusedIfc = false;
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
      returnLabel: origin === 'acceptance' ? '返回现场验收' : origin === 'search' ? '返回搜索结果' : origin === 'events' ? '返回事件结果' : origin === 'inspections' ? '返回巡检项' : origin === 'incidents' ? '返回共享事件' : origin === 'orders' ? '返回当前工单' : undefined,
      onReturn: () => workspace.returnToResults(id, el.querySelector<HTMLButtonElement>('.d-return') ?? undefined),
      onTrend: info.type==='sensor' ? () => workspace.openTrend(id,el.querySelector<HTMLButtonElement>('.d-trend') ?? undefined) : undefined,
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
    ...currentBuilding.floors.flatMap(f => f?.group.visible ? (f.imported ? [f.interior, f.imported] : [f.interior]) : []),
    ...currentBuilding.group.children.filter(c => c.name.startsWith('elevator-cab-') && c.visible)
  ];
}, {
  onHover(pick, x, y) {
    hoverBuildingId = pick?.data.kind === 'building' ? pick.data.id : null;
    for (const b of buildings) b.setHighlighted(b.cfg.id === hoverBuildingId || b === currentBuilding);
    if (!pick) { hud.tooltip(null); canvas.style.cursor = 'grab'; return; }
    canvas.style.cursor = 'pointer';
    if (pick.data.component && mode !== 'campus') {
      const c = pick.data.component;
      hud.tooltip(`<b>${escapeText(c.name || c.type)}</b>${escapeText(c.tag)} · 查看实物台账`, x, y);
    } else if (pick.data.kind === 'building') {
      const b = CAMPUS.buildings.find(b => b.id === pick.data.id);
      const action = mode === 'building' ? '点击进入 1F 室内 · 下方可选择其他楼层' : '点击查看楼栋 · 再次点击进入室内';
      hud.tooltip(`<b>${escapeText(b?.name ?? pick.data.id)}</b>${action}`, x, y);
    } else {
      const info = store.assets.get(pick.data.id);
      if (info) hud.tooltip(`<b>${escapeText(info.name)}</b>${ASSET_TYPE_NAME[info.type]} · ${floorLabel(info.floorIdx)} · 点击查看档案`, x, y);
    }
  },
  onSelect(pick) {
    if (!pick) { if (selectedId) closeAssetDetail(); else if (focusedIfc) clearSelection(); return; }
    if (pick.data.component && mode !== 'campus') {
      hud.tooltip(null);
      workspace.open('assets', undefined, {building:pick.data.id, globalId:pick.data.component.globalId});
      return;
    }
    if (pick.data.kind === 'building') openBuilding(pick.data.id);
    else {
      abandonAutomaticLayout();
      engine.cancelFly();
      mountAssetDetail(pick.data.id);
    }
  },
  onDoubleClick(pick) {
    if (pick?.data.component && mode !== 'campus') return;
    if (pick?.data.kind === 'building') openBuilding(pick.data.id);
    else if (pick && performance.now() - lastBuildingNavigation > 500) {
      const box = assetBounds(pick.data.id);
      if (box) {
        const rect = canvas.getBoundingClientRect();
        automaticFraming = true;
        frame(mode === 'floor' ? box : box.expandByScalar(1.7), .7, undefined,
          mode === 'floor' ? { canvas: rect, safe: hud.sceneLayout(rect, true).safe } : undefined,
          mode === 'floor' ? { minDistance: engine.controls.minDistance } : undefined);
      }
    }
  }
});

window.addEventListener('keydown', event => {
  if (event.defaultPrevented || event.isComposing || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey || document.querySelector('dialog[open]') ||
    (event.target instanceof Element && event.target.closest('input, textarea, select, button, a[href], area[href], summary, [role="button"], [role="link"], [contenteditable]:not([contenteditable="false"])'))) return;
  if (event.key === '/') {
    event.preventDefault();
    workspace.open('search');
  } else if (event.key === 'Escape') {
    if (selectedId) closeAssetDetail();
    else if (mode === 'floor' && currentRoom) focusRoom('');
    else if (mode === 'floor') goBuildingLevel();
    else if (mode === 'building') goCampus();
  } else if (event.key.toLowerCase() === 'e') toggleExploded();
});
window.addEventListener('resize', () => queueSceneLayout(true));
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
const prepareWorkspace = () => void loadWorkspace().catch(() => {});
const connection = (navigator as Navigator & {
  connection?: { saveData?: boolean; effectiveType?: string };
}).connection;
if (!connection?.saveData && !/^(slow-)?2g$/.test(connection?.effectiveType ?? ''))
  setTimeout(prepareWorkspace, 900);

const projection = new THREE.Vector3();
const labelAnchors = buildings.map(b => ({ id: b.cfg.id, x: 0, y: 0, visible: false }));
// Preserve the arrival court and the mouths of both main paths, using their real geometry.
const circulationAreas = ['landscape-entry-arrival', 'landscape-promenade', 'landscape-cross-path'].flatMap(name => {
  const mesh = campus.group.getObjectByName(name);
  if (!mesh) throw new Error(`园区标签缺少通行区域：${name}`);
  const bounds = new THREE.Box3().setFromObject(mesh);
  const sections = name === 'landscape-entry-arrival' ? [bounds] : (() => {
    const axis = bounds.max.x - bounds.min.x > bounds.max.z - bounds.min.z ? 'x' : 'z';
    return [bounds.min[axis], bounds.max[axis]].map(end => {
      const section = bounds.clone();
      section.min[axis] = section.max[axis] = end;
      return section;
    });
  })();
  return sections.map(section => ({
    points: [section.min.x, section.max.x].flatMap(x => [section.min.z, section.max.z].map(z => new THREE.Vector3(x, section.max.y, z))),
    screen: { left: 0, top: 0, right: 0, bottom: 0 }
  }));
});
const circulationClearance: HudSceneLayout['safe'][] = [];
let frames = 0, fpsStarted = performance.now(), projectionFrame = 0;
engine.onTick((dt, time) => {
  const env = { alarm: store.alarmActive, night: engine.nightFactor };
  if (campus.group.visible) campus.update(dt, time, env);
  for (const b of buildings) if (b.group.visible) b.update(dt, time, env);
  frames++;
  const now = performance.now();
  if (now - fpsStarted > 900) { hud.setFps(Math.round(frames * 1000 / (now - fpsStarted))); frames = 0; fpsStarted = now; }
  // Building labels are screen-space overlays; updating them at half the render rate
  // keeps movement smooth without forcing a DOM/layout pass on every WebGL frame.
  if (currentFloor >= 0 || (projectionFrame++ & 1)) return;
  const rect = canvas.getBoundingClientRect();
  for (let i = 0; i < buildings.length; i++) {
    const b = buildings[i];
    const height = b.cfg.floors * b.cfg.floorH + (exploded && b === currentBuilding ? (b.cfg.floors - 1) * b.cfg.floorH : 0) + 2.4;
    projection.set(b.cfg.x, height, b.cfg.z).project(engine.camera);
    const x = rect.left + (projection.x + 1) * rect.width / 2;
    const y = rect.top + (1 - projection.y) * rect.height / 2;
    const visible = mode !== 'floor' && b.group.visible && projection.z > -1 && projection.z < 1 &&
      x > rect.left + 40 && x < rect.right - 40 && y > rect.top + 50 && y < rect.bottom - 35;
    const anchor = labelAnchors[i];
    anchor.x = x;
    anchor.y = y;
    anchor.visible = visible;
  }
  circulationClearance.length = 0;
  if (mode === 'campus') for (const area of circulationAreas) {
    const r = area.screen;
    r.left = r.top = Infinity;
    r.right = r.bottom = -Infinity;
    let visible = true;
    for (const point of area.points) {
      projection.copy(point).project(engine.camera);
      if (![projection.x, projection.y, projection.z].every(Number.isFinite) || projection.z <= -1 || projection.z >= 1) { visible = false; break; }
      const x = rect.left + (projection.x + 1) * rect.width / 2, y = rect.top + (1 - projection.y) * rect.height / 2;
      r.left = Math.min(r.left, x); r.right = Math.max(r.right, x);
      r.top = Math.min(r.top, y); r.bottom = Math.max(r.bottom, y);
    }
    if (visible) circulationClearance.push(r);
  }
  hud.positionBuildingLabels(labelAnchors, rect, circulationClearance);
});

const statistics: [string, string[]][] = [
  ['工位', ['desk']], ['照明', ['light']],
  ['消防设备', ['fireExtinguisher', 'smokeDetector', 'hydrant', 'alarmPoint', 'exitSign']],
  ['电梯', ['elevator']], ['摄像头', ['cctv']], ['传感器', ['sensor']]
];
let statisticsRevision = -1;
function refreshStats() {
  if (document.hidden) return;
  if (statisticsRevision === store.revision) return;
  statisticsRevision = store.revision;
  const counts = store.countTypes(statistics.flatMap(([, types]) => types));
  hud.setStats(statistics.map(([label, types]) => {
    let total = 0, warning = 0;
    for (const type of types) {
      const count = counts.get(type)!;
      total += count.total;
      warning += count.warning;
    }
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
