/** 装配建筑沙盘、设备状态与空间工作台。数据协议和资产 ID 保持兼容。 */
import * as THREE from 'three';
import { createEngine } from './core/engine';
import { initPicking } from './core/interact';
import { formatDeepLink, parseDeepLink } from './core/deeplink';
import { CAMPUS, DATA_SOURCE } from './config/campus';
import { applyCampusIR, compileCampusIR, exportCampusIR, validateCampusIR } from './config/campus-ir';
import { resolveDataSource, type DataSourceEnv } from './config/data-source';
import { buildCampus } from './world/campus';
import { buildBuilding, type BuildingBuild } from './world/building';
import type { FloorBuild } from './world/floor';
import type { HeatmapMode, HeatmapReader } from './world/heatmap';
import type { PropHandle } from './world/props';
import { store } from './data/store';
import { MockTwinSource } from './data/mockSource';
import { RestTwinSource, WsTwinSource, UnavailableTwinSource } from './data/remoteSource';
import { TimelineRecorder, type TimelineFrame } from './data/timeline';
import { ASSET_TYPE_NAME, floorLabel, type AssetInfo, type AssetState, type AssetType, type CommandReceipt, type SourceHealth } from './data/types';
import { createHud, type HudAlarmBeacon, type HudLogTarget } from './ui/hud';
import { renderDetail, type DetailButton } from './ui/detail';
import { createSearchOverlay, type SearchRoomItem } from './ui/search';
import { SpatialCopilot } from './core/copilot';
import { createCopilotOverlay } from './ui/copilot';
import { createPhotoFloorOverlay } from './ui/photoFloor';
import {
  getFloorProgram,
  isCustomFloorProgram,
  resetFloorProgram,
  setFloorProgram,
  type FloorProgram,
  type InteriorPlan,
  type PlannedRoom,
  type RoomKind
} from './world/interior-plan';
import {
  loadSavedCustomFloors,
  removeSavedCustomFloor,
  saveCustomFloor
} from './world/photo-floor';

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
const ROOM_KIND_LABEL: Record<RoomKind, string> = {
  reception: '接待前厅', exhibition: '展示空间', cafe: '咖啡茶歇', lounge: '休闲会客',
  work: '办公区域', meeting: '会议空间', studio: '协作工作室', library: '阅览档案',
  training: '培训教室', executive: '管理办公', lab: '实验测试', workshop: '工坊制作',
  rack: '机房机柜', noc: '监控值守', utility: '设备间', auditorium: '报告厅',
  dining: '餐饮空间', seminar: '研讨交流'
};
const STATUS_ORDER: Record<AssetState['status'], number> = {
  alarm: 0, warning: 1, offline: 2, online: 3, unknown: 4
};
// Restore any custom floor layouts saved locally by the user before constructing building manifests.
for (const [key, savedProgram] of loadSavedCustomFloors(CAMPUS.buildings)) {
  const [buildingId, floorStr] = key.split(':');
  const floorIdx = Number(floorStr);
  if (buildingId && Number.isInteger(floorIdx)) setFloorProgram(buildingId, floorIdx, savedProgram);
}

const allRooms: SearchRoomItem[] = [];
const handles = new Map<string, PropHandle>();
const floorStateUnsubscribers = new Map<string, Array<() => void>>();
const wireMaterializedFloor = (floor: FloorBuild) => {
  for (const asset of floor.assets) {
    if (asset.handle) handles.set(asset.info.id, asset.handle);
  }
  for (const pick of floor.instPicks) {
    pick.mesh.userData.pick = { kind: 'asset', id: '', resolve: pick.resolve };
  }
  engine.requestRender();
};
const buildings: BuildingBuild[] = CAMPUS.buildings.map(cfg =>
  buildBuilding(cfg, { onFloorMaterialized: (_idx, floor) => wireMaterializedFloor(floor) })
);
let activeReplayFrame: TimelineFrame | null = null;

function rebuildAllRoomsIndex() {
  allRooms.length = 0;
  for (const building of buildings) {
    building.manifests.forEach((manifest, floorIdx) => {
      for (const room of manifest.plan.rooms) {
        allRooms.push({
          id: room.id,
          title: room.title,
          kind: room.kind,
          buildingId: building.cfg.id,
          buildingName: building.cfg.name,
          floorIdx
        });
      }
    });
  }
}

function registerFloorAssets(building: BuildingBuild, floorIdx: number) {
  const key = `${building.cfg.id}:${floorIdx}`;
  const prevUnsubs = floorStateUnsubscribers.get(key);
  if (prevUnsubs) {
    for (const off of prevUnsubs) off();
  }
  const unsubs: Array<() => void> = [];
  const manifest = building.manifests[floorIdx];
  for (const info of manifest.assets) {
    store.register(info);
    unsubs.push(store.on(info.id, state => {
      if (activeReplayFrame) return;
      building.applyState(info.id, state);
      if (building.group.visible && building.floors[floorIdx]?.materialized) engine.requestRender();
    }));
  }
  floorStateUnsubscribers.set(key, unsubs);
}

for (const building of buildings) {
  engine.scene.add(building.group);
  building.manifests.forEach((_manifest, floorIdx) => registerFloorAssets(building, floorIdx));
}
rebuildAllRoomsIndex();

let mode: 'campus' | 'building' | 'floor' = 'campus';
let currentBuilding: BuildingBuild | null = null;
let currentFloor = -1;
let view: 'perspective' | 'top' = 'perspective';
let currentRoom = '';
let exploded = false;
let heatmapMode: HeatmapMode = 'off';
let timelineOpen = false;
let selectedId: string | null = null;
let unsubscribeDetail: (() => void) | null = null;
let hoverBuildingId: string | null = null;
let lastBuildingNavigation = -Infinity;
let userMovedCamera = false;
let suppressHashSync = false;
let hasWrittenHash = false;
engine.controls.addEventListener('start', () => { userMovedCamera = true; });
const selection = new THREE.Box3Helper(new THREE.Box3(), 0x678b69);
selection.name = 'asset-selection';
selection.visible = false;
engine.scene.add(selection);

const statistics: [string, AssetType[]][] = [
  ['工位', ['desk']], ['照明', ['light']],
  ['消防设备', ['fireExtinguisher', 'smokeDetector', 'hydrant', 'alarmPoint', 'exitSign']],
  ['电梯', ['elevator']], ['摄像头', ['cctv']], ['传感器', ['sensor']]
];

function syncHash() {
  if (suppressHashSync) return;
  const next = formatDeepLink({
    buildingId: currentBuilding?.cfg.id,
    floorIdx: currentFloor >= 0 ? currentFloor : undefined,
    roomId: currentRoom || undefined,
    assetId: selectedId || undefined
  });
  if (!next && !hasWrittenHash && !window.location.hash) return;
  hasWrittenHash = Boolean(next);
  if (window.location.hash === next) return;
  const url = next || `${window.location.pathname}${window.location.search}`;
  try { window.history.replaceState(null, '', url); } catch { /* ignore restricted history */ }
}

function resolveLogTarget(text: string): HudLogTarget | undefined {
  const matches = text.match(/\b[A-Z](?:-F\d+-[A-Z0-9-]+|-EL\d+)\b/g);
  if (!matches) return undefined;
  for (const id of matches) {
    if (store.assets.has(id)) return { kind: 'asset', id };
  }
  return undefined;
}

function formatTime(hour: number) {
  const minutes = Math.round(hour * 60);
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
}

const uiRoot = document.getElementById('ui') as HTMLElement;
const hud = createHud(uiRoot, {
  onBuilding: openBuilding,
  onFloor: enterFloor,
  onRoom: focusRoom,
  onHome: goCampus,
  onBuildingLevel: goBuildingLevel,
  onAlarm() {
    const report = (receipt: CommandReceipt | void) => {
      if (receipt?.status === 'failed') hud.pushLog(`演练未启动：${receipt.reason || '请求失败，结果未确认'}`);
    };
    try {
      const result = store.injectAlarm(!store.drillActive);
      if (result && typeof (result as Promise<CommandReceipt>).then === 'function') {
        void Promise.resolve(result).then(report, error => report({ status: 'failed', reason: error instanceof Error ? error.message : '请求失败，结果未确认' }));
      } else report(result as CommandReceipt | void);
    } catch (error) { report({ status: 'failed', reason: error instanceof Error ? error.message : '请求失败，结果未确认' }); }
  },
  onExplode: toggleExploded,
  onTime(hour) { engine.setTimeOfDay(hour); hud.setClock(formatTime(hour)); },
  onView(next) { view = next; hud.setView(next); resetView(); },
  onReset() { view = 'perspective'; hud.setView(view); resetView(); },
  onZoom(factor) {
    const target = engine.controls.target.clone();
    const offset = engine.camera.position.clone().sub(target);
    const distance = THREE.MathUtils.clamp(offset.length() * factor, engine.controls.minDistance, engine.controls.maxDistance);
    userMovedCamera = true;
    engine.flyTo(target.clone().add(offset.normalize().multiplyScalar(distance)), target, 0.35);
  },
  onSearch: () => search.toggle(),
  onHeatmap: setHeatmapMode,
  onTimelineToggle: () => toggleTimeline(),
  onTimelineSeek: idx => timeline.seek(idx),
  onTimelinePlay: playing => timeline.setPlaying(playing),
  onTimelineLive: () => timeline.exitReplay(),
  onCopilot: () => copilotOverlay.toggle(),
  onPhotoFloor: () => photoFloorOverlay.toggle(),
  onAlarmBeacon: assetId => navigateToAsset(assetId, true),
  onStatClick: handleStatClick,
  onLogTarget: handleLogTarget,
  onSelectAsset(id) {
    showAssetDetail(id);
    hud.closeNav();
  },
  onNavOpen: () => { search.close(false); copilotOverlay.close(false); photoFloorOverlay.close(false); }
});
const search = createSearchOverlay(uiRoot, {
  getRooms: () => allRooms,
  getAssets: () => Array.from(store.assets.values(), info => ({
    info,
    status: (activeReplayFrame ? activeReplayFrame.states.get(info.id) : store.getState(info.id))?.status ?? 'unknown'
  }))
}, {
  onSelectRoom: room => navigateToRoom(room.buildingId, room.floorIdx, room.id),
  onSelectAsset: asset => navigateToAsset(asset.id, true),
  onOpenChange: open => { if (open) { hud.closeNav(); copilotOverlay.close(false); } }
});

const heatmapReader: HeatmapReader = {
  getAssetsByRoom: roomId => store.getAssetsByRoom(roomId),
  getState: id => (activeReplayFrame ? activeReplayFrame.states.get(id) : store.getState(id)),
  getFreshness: id => store.getFreshness(id),
  getSensorMetricFreshness: id => store.getSensorMetricFreshness(id)
};

function refreshHeatmap() {
  if (heatmapMode === 'off') return;
  for (const b of buildings) b.setHeatmap(heatmapMode, heatmapReader);
  engine.requestRender();
}

function setHeatmapMode(next: HeatmapMode) {
  heatmapMode = next;
  hud.setHeatmap(next);
  for (const b of buildings) b.setHeatmap(next, heatmapReader);
  engine.requestRender();
}

function applyReplayFrame(frame: TimelineFrame | null) {
  activeReplayFrame = frame;
  const statesSource = frame ? frame.states : store.states;
  for (const building of buildings) {
    building.floors.forEach((floor, floorIdx) => {
      if (!floor.materialized) return;
      for (const info of building.manifests[floorIdx].assets) {
        const st = statesSource.get(info.id);
        if (st) building.applyState(info.id, st);
      }
    });
  }
  hud.alarm(frame ? frame.alarmActive : store.alarmActive);
  refreshHeatmap();
  if (currentRoom) updateRoomPanel();
  engine.requestRender();
}

const timeline = new TimelineRecorder(store, {
  maxFrames: 300,
  intervalMs: 1000,
  onApplyFrame: applyReplayFrame
});
const stopTimelineSub = timeline.onChange(snapshot => hud.setTimeline(snapshot));

function toggleTimeline(open?: boolean) {
  timelineOpen = open === undefined ? !timelineOpen : open;
  hud.setTimelineOpen(timelineOpen);
  hud.setTimeline(timeline.getState());
  if (!timelineOpen && timeline.getState().replaying) {
    timeline.exitReplay();
  }
}

const copilot = new SpatialCopilot({
  store,
  getRooms: () => allRooms,
  navigateToCampus: goCampus,
  navigateToBuilding: enterBuilding,
  navigateToFloor(buildingId, floorIdx) {
    if (currentBuilding?.cfg.id !== buildingId) enterBuilding(buildingId);
    enterFloor(floorIdx);
  },
  navigateToRoom,
  navigateToAsset,
  setHeatmap: setHeatmapMode,
  setTimeOfDay(hour) {
    engine.setTimeOfDay(hour);
    hud.setClock(formatTime(hour));
  },
  toggleTimeline,
  exitReplay: () => timeline.exitReplay()
});
const copilotOverlay = createCopilotOverlay(uiRoot, copilot, {
  onOpenChange: open => { if (open) { hud.closeNav(); search.close(false); photoFloorOverlay.close(false); } }
});

function applyDynamicFloorProgram(buildingId: string, floorIdx: number, program: FloorProgram | null) {
  const building = buildings.find(b => b.cfg.id === buildingId);
  if (!building || floorIdx < 0 || floorIdx >= building.cfg.floors) return;
  if (program) {
    setFloorProgram(buildingId, floorIdx, program);
    saveCustomFloor(buildingId, floorIdx, program);
  } else {
    resetFloorProgram(buildingId, floorIdx);
    removeSavedCustomFloor(buildingId, floorIdx);
  }
  clearRoomFocus();
  clearSelection();
  const removedIds = store.unregisterFloor(buildingId, floorIdx);
  for (const id of removedIds) handles.delete(id);
  building.rebuildFloor(floorIdx);
  registerFloorAssets(building, floorIdx);
  rebuildAllRoomsIndex();
  if (source instanceof MockTwinSource) source.syncAssets();
  syncScene();
  refreshStats();
  refreshHeatmap();
  engine.requestRender();
  hud.pushLog(program
    ? `已根据照片实时生成 ${buildingId}座 ${floorLabel(floorIdx)}：${program.title}`
    : `已还原 ${buildingId}座 ${floorLabel(floorIdx)} 出厂默认布局`);
}

function downloadCampusIRJson() {
  const ir = exportCampusIR(CAMPUS, undefined, sourceConfig);
  const blob = new Blob([JSON.stringify(ir, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `campus-ir-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  hud.pushLog('已导出当前园区 Campus IR JSON 配置文件');
}

const photoFloorOverlay = createPhotoFloorOverlay(uiRoot, {
  getContext() {
    if (mode !== 'floor' || !currentBuilding || currentFloor < 0) return null;
    const currentProgram = getFloorProgram(currentBuilding.cfg.id, currentFloor);
    if (!currentProgram) return null;
    return {
      building: currentBuilding.cfg,
      floorIdx: currentFloor,
      currentProgram,
      isCustom: isCustomFloorProgram(currentBuilding.cfg.id, currentFloor)
    };
  },
  onApply: (buildingId, floorIdx, program) => applyDynamicFloorProgram(buildingId, floorIdx, program),
  onReset: (buildingId, floorIdx) => applyDynamicFloorProgram(buildingId, floorIdx, null),
  onExportIR: downloadCampusIRJson,
  onOpenChange: open => { if (open) { hud.closeNav(); search.close(false); copilotOverlay.close(false); } }
});

const stopContextLost = engine.onContextLost(() => {
  hud.pushLog('WebGL 渲染上下文已暂停，等待浏览器恢复…');
});
const stopContextRestored = engine.onContextRestored(() => {
  hud.pushLog('WebGL 渲染上下文已恢复');
  engine.requestRender();
});
hud.setBuildings(CAMPUS.buildings.map(b => ({ id: b.id, name: b.name, desc: b.desc, floors: b.floors })));
hud.setContext('campus');
hud.setView('perspective');
hud.setClock('10:00');
store.onLog(text => hud.pushLog(text, resolveLogTarget(text)));
store.onAlarm(on => {
  hud.alarm(on);
  engine.setContinuous('alarm', on);
  engine.requestRender();
});
store.onElevator(() => {
  if (mode !== 'campus') engine.requestRender();
});
const env = (import.meta as ImportMeta & { env?: DataSourceEnv }).env ?? {};
const sourceConfig = resolveDataSource(DATA_SOURCE, window.location.search, env);
const source = sourceConfig.mode === 'ws'
  ? sourceConfig.wsUrl ? new WsTwinSource(sourceConfig.wsUrl) : new UnavailableTwinSource('ws', '配置错误：未设置 WebSocket 地址')
  : sourceConfig.mode === 'rest'
    ? sourceConfig.restUrl ? new RestTwinSource(sourceConfig.restUrl, sourceConfig.restPollMs) : new UnavailableTwinSource('rest', '配置错误：未设置 REST 地址')
    : new MockTwinSource();
const sourcePresentationKey = (health: SourceHealth) => JSON.stringify([store.sourceLabel, health.kind, health.status, health.error]);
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
timeline.start();
hud.setSource(store.sourceLabel, store.sourceHealth);
window.addEventListener('pagehide', () => { timeline.stop(); source.stop(); });
window.addEventListener('pageshow', event => { if (event.persisted) { source.start(); timeline.start(); } });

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

function updateRoomPanel() {
  if (mode !== 'floor' || !currentBuilding || currentFloor < 0 || !currentRoom) {
    hud.setRoomInfo(null);
    return;
  }
  const plan = currentBuilding.floors[currentFloor].group.userData.interiorPlan as InteriorPlan | undefined;
  const room = plan?.rooms.find(entry => entry.id === currentRoom);
  if (!room) { hud.setRoomInfo(null); return; }
  const devices = store.getAssetsByRoom(currentRoom)
    .map(info => ({
      id: info.id,
      name: info.name,
      typeLabel: ASSET_TYPE_NAME[info.type] ?? info.type,
      status: store.getState(info.id)?.status ?? 'unknown',
      selected: info.id === selectedId
    }))
    .sort((a, b) => (STATUS_ORDER[a.status] - STATUS_ORDER[b.status]) || a.name.localeCompare(b.name, 'zh-CN'));
  hud.setRoomInfo({
    id: room.id,
    title: room.title,
    kindLabel: ROOM_KIND_LABEL[room.kind] ?? '空间',
    devices
  });
}

function clearRoomFocus() {
  currentBuilding?.floors[currentFloor]?.setHighlightedRoom(null);
  setRoomLabels(true);
  currentRoom = '';
  hud.setRoom('');
  hud.setRoomInfo(null);
}
function exitRoomFocus() {
  if (mode !== 'floor' || !currentRoom) return;
  resetView();
  syncHash();
}
function resetView(duration = 1.0) {
  userMovedCamera = false;
  clearRoomFocus();
  engine.scene.updateMatrixWorld(true);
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
  if (mode !== 'floor' || !currentBuilding) return;
  const plan = currentBuilding.floors[currentFloor].group.userData.interiorPlan as InteriorPlan;
  const room = plan.rooms.find((entry: PlannedRoom) => entry.id === id);
  clearSelection();
  if (!room) { resetView(); syncHash(); return; }
  userMovedCamera = false;
  currentRoom = room.id;
  view = 'perspective'; hud.setView(view); hud.setRoom(room.id);
  currentBuilding.floors[currentFloor].setHighlightedRoom(room.id);
  setRoomLabels(false);
  updateRoomPanel();
  syncHash();
  const b = currentBuilding.cfg;
  const look = new THREE.Vector3(b.x + (room.x0 + room.x1) / 2, currentFloor * b.floorH + 1, b.z + (room.z0 + room.z1) / 2);
  const span = Math.max(room.x1 - room.x0, room.z1 - room.z0);
  const distance = Math.max(12, span * 1.55, span / Math.max(.5, engine.camera.aspect));
  engine.flyTo(look.clone().add(new THREE.Vector3(-.92, .8, 1.18).normalize().multiplyScalar(distance)), look, .75);
}

function syncScene() {
  engine.setInteriorLighting(mode === 'floor');
  campus.group.visible = mode === 'campus';
  for (const b of buildings) {
    b.group.visible = mode === 'campus' || b === currentBuilding;
    b.setHighlighted(b.cfg.id === hoverBuildingId || b === currentBuilding);
    if (mode === 'floor') hud.positionBuildingLabel(b.cfg.id, 0, 0, false);
  }
  const rooms = mode === 'floor' && currentBuilding && currentFloor >= 0
    ? (currentBuilding.floors[currentFloor].group.userData.interiorPlan as InteriorPlan).rooms.map(r => ({ id: r.id, title: r.title }))
    : undefined;
  hud.setContext(mode, currentBuilding?.cfg.id, currentFloor < 0 ? undefined : currentFloor, rooms);
  hud.setExploded(exploded);
  hud.tooltip(null);
  if (mode === 'floor') hud.setAlarmBeacons([]);
  refreshHeatmap();
  engine.requestRender();
}
function enterBuilding(id: string) {
  const building = buildings.find(b => b.cfg.id === id);
  if (!building) return;
  clearRoomFocus();
  clearSelection();
  currentBuilding?.setMode('campus');
  currentBuilding = building;
  currentFloor = -1;
  mode = 'building';
  exploded = false;
  building.setMode('building');
  building.setExplodeTarget(0);
  syncScene();
  resetView();
  syncHash();
}
function openBuilding(id: string) {
  lastBuildingNavigation = performance.now();
  if (mode === 'building' && currentBuilding?.cfg.id === id) enterFloor(0);
  else enterBuilding(id);
}
function enterFloor(index: number) {
  if (!currentBuilding || !Number.isInteger(index) || index < 0 || index >= currentBuilding.cfg.floors) return;
  clearRoomFocus();
  clearSelection();
  mode = 'floor';
  currentFloor = index;
  exploded = false;
  currentBuilding.setMode('floor', index);
  syncScene();
  resetView();
  syncHash();
}
function goBuildingLevel() {
  if (!currentBuilding) return;
  photoFloorOverlay.close(false);
  clearRoomFocus();
  clearSelection();
  mode = 'building';
  currentFloor = -1;
  exploded = false;
  currentBuilding.setMode('building');
  currentBuilding.setExplodeTarget(0);
  syncScene();
  resetView();
  syncHash();
}
function goCampus() {
  photoFloorOverlay.close(false);
  clearRoomFocus();
  clearSelection();
  currentBuilding?.setMode('campus');
  currentBuilding = null;
  currentFloor = -1;
  mode = 'campus';
  exploded = false;
  syncScene();
  resetView();
  syncHash();
}
function toggleExploded() {
  if (!currentBuilding || mode !== 'building') return;
  exploded = !exploded;
  currentBuilding.setExplodeTarget(exploded ? 1 : 0);
  hud.setExploded(exploded);
  engine.setContinuous('building-anim', true);
  resetView();
}

function clearSelection() {
  const hadSelection = selectedId !== null;
  selectedId = null;
  unsubscribeDetail?.();
  unsubscribeDetail = null;
  selection.visible = false;
  hud.hideDetail();
  if (hadSelection) {
    if (currentRoom) updateRoomPanel();
    syncHash();
  }
}
function focusAsset(id: string) {
  const box = assetBounds(id);
  if (!box) return;
  userMovedCamera = false;
  frame(box.clone().expandByScalar(1.7), 0.7);
}
function navigateToRoom(buildingId: string, floorIdx: number, roomId: string) {
  const building = buildings.find(b => b.cfg.id === buildingId);
  if (!building) return;
  suppressHashSync = true;
  try {
    if (currentBuilding?.cfg.id !== buildingId) enterBuilding(buildingId);
    if (mode !== 'floor' || currentFloor !== floorIdx) enterFloor(floorIdx);
    if (mode === 'floor' && currentBuilding?.cfg.id === buildingId && currentFloor === floorIdx) focusRoom(roomId);
    hud.closeNav();
  } finally {
    suppressHashSync = false;
    syncHash();
  }
}
function navigateToAsset(id: string, focus = true) {
  const info = store.assets.get(id);
  if (!info) return;
  suppressHashSync = true;
  try {
    if (currentBuilding?.cfg.id !== info.buildingId) enterBuilding(info.buildingId);
    if (currentBuilding && Number.isInteger(info.floorIdx) && info.floorIdx >= 0 && info.floorIdx < currentBuilding.cfg.floors) {
      if (mode !== 'floor' || currentFloor !== info.floorIdx) enterFloor(info.floorIdx);
    }
    showAssetDetail(id);
    if (focus) focusAsset(id);
    hud.closeNav();
  } finally {
    suppressHashSync = false;
    syncHash();
  }
}
function handleStatClick(label: string) {
  const entry = statistics.find(([name]) => name === label);
  if (!entry) return;
  const [, types] = entry;
  const warnings = store.getWarningAssets(types);
  if (warnings.length) {
    navigateToAsset(warnings[0].id, true);
    return;
  }
  search.open({ filter: 'asset', query: types.length === 1 ? label : '' });
}
function handleLogTarget(target: HudLogTarget) {
  if (target.kind === 'asset') navigateToAsset(target.id, true);
  else navigateToRoom(target.buildingId, target.floorIdx, target.roomId);
}
function detailButtons(info: AssetInfo, state: AssetState | undefined): DetailButton[] {
  const id = info.id;
  switch (info.type) {
    case 'light': return [{ label: state?.on ? '关灯' : '开灯', kind: 'primary', run: () => store.command({ type: 'light.toggle', id }) }];
    case 'door': return [{ label: state?.open ? '关闭' : '打开', kind: 'primary', run: () => store.command({ type: 'door.toggle', id }) }];
    case 'hydrant': return [{ label: state?.open ? '关闭' : '打开', kind: 'primary', run: () => store.command({ type: 'hydrant.toggle', id }) }];
    case 'fireExtinguisher': return [{ label: '喷射演示', kind: 'warn', run() { handles.get(id)?.demo?.(); wakeDemo(2400); return store.command({ type: 'extinguisher.demo', id }); } }];
    case 'smokeDetector': return [{ label: '自检测试', kind: 'warn', run: () => store.command({ type: 'smoke.test', id }) }];
    case 'cctv': return [{ label: '360° 巡航', kind: 'primary', run() { handles.get(id)?.demo?.(); wakeDemo(3400); return store.command({ type: 'cctv.sweep', id }); } }];
    case 'elevator': return Array.from({ length: CAMPUS.buildings.find(b => b.id === info.buildingId)?.floors ?? 1 }, (_, f) =>
      ({ label: `${f + 1}F`, run: () => store.command({ type: 'elevator.call', id, floor: f + 1 }) }));
    default: return [];
  }
}
let demoTimer: number | undefined;
function wakeDemo(durationMs: number) {
  if (demoTimer !== undefined) window.clearTimeout(demoTimer);
  engine.setContinuous('prop-demo', true);
  demoTimer = window.setTimeout(() => {
    demoTimer = undefined;
    engine.setContinuous('prop-demo', false);
  }, durationMs);
}
function assetBounds(id: string): THREE.Box3 | null {
  engine.scene.updateMatrixWorld(true);
  const handle = handles.get(id);
  if (handle) return new THREE.Box3().setFromObject(handle.object);
  const info = store.assets.get(id);
  const building = buildings.find(b => b.cfg.id === info?.buildingId);
  if (!building) return null;
  if (info?.type === 'elevator') {
    const cab = building.group.getObjectByName(`elevator-cab-${id}`);
    return cab ? new THREE.Box3().setFromObject(cab) : null;
  }
  const floor = building.floors[info?.floorIdx ?? -1];
  if (!floor) return null;
  if (!floor.materialized) {
    const pos = building.getAssetWorldPosition(id);
    return pos ? new THREE.Box3().setFromCenterAndSize(pos, new THREE.Vector3(1.2, 1.2, 1.2)) : null;
  }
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
function showAssetDetail(id: string) {
  const info = store.assets.get(id);
  if (!info) return;
  clearSelection();
  selectedId = id;
  const el = document.createElement('div');
  let metricExpiryTimer: number | undefined;
  const clearMetricExpiryTimer = () => {
    if (metricExpiryTimer !== undefined) window.clearTimeout(metricExpiryTimer);
    metricExpiryTimer = undefined;
  };
  const render = () => {
    clearMetricExpiryTimer();
    const state = store.getState(id);
    const sensorMetrics = store.getSensorMetricFreshness(id);
    renderDetail(el, info, state, detailButtons(info, state), clearSelection, store.sourceLabel, {
      source: store.sourceHealth, ...store.getFreshness(id), pending: store.isCommandPending(id), sensorMetrics
    }, () => focusAsset(id));
    // Only the open inspector needs an expiry wake; no polling or per-sensor timers.
    let nextExpiry = Infinity;
    sensorMetrics?.forEach(reading => {
      if (reading.status !== 'stale') nextExpiry = Math.min(nextExpiry, reading.expiresAtMs);
    });
    if (Number.isFinite(nextExpiry)) {
      metricExpiryTimer = window.setTimeout(() => {
        if (selectedId === id) render();
      }, Math.max(1, nextExpiry - Date.now()));
    }
  };
  const refresh = () => { if (selectedId === id) render(); };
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
  unsubscribeDetail = () => { clearMetricExpiryTimer(); stopHealth(); stopFreshness(); stopCommand(); };
  const box = assetBounds(id);
  if (box) { selection.box.copy(box).expandByScalar(0.07); selection.visible = true; }
  if (currentRoom) updateRoomPanel();
  syncHash();
}

const escapeText = (value: string) => value.replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const stopPicking = initPicking(engine, () => {
  if (mode === 'campus') return buildings.flatMap(b => b.pickMeshes);
  if (!currentBuilding) return [];
  if (mode === 'building' && !exploded) return currentBuilding.pickMeshes;
  return [
    ...currentBuilding.floors.filter(f => f.group.visible).flatMap(f => f.pickRoots),
    ...currentBuilding.group.children.filter(c => c.name.startsWith('elevator-cab-') && c.visible)
  ];
}, {
  onHover(pick, x, y) {
    const nextHover = pick?.data.kind === 'building' ? pick.data.id : null;
    if (nextHover !== hoverBuildingId) {
      hoverBuildingId = nextHover;
      for (const b of buildings) b.setHighlighted(b.cfg.id === hoverBuildingId || b === currentBuilding);
      engine.requestRender();
    }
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
    if (!pick) { clearSelection(); return; }
    if (pick.data.kind === 'building') openBuilding(pick.data.id);
    else showAssetDetail(pick.data.id);
  },
  onDoubleClick(pick) {
    if (pick?.data.kind === 'building') openBuilding(pick.data.id);
    else if (pick && performance.now() - lastBuildingNavigation > 500) {
      focusAsset(pick.data.id);
    }
  }
});

const onKeyDown = (event: KeyboardEvent) => {
  if (event.defaultPrevented) return;
  const target = event.target as HTMLElement | null;
  const isEditing = Boolean(target?.matches('input, textarea, [contenteditable="true"]'));
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
    event.preventDefault();
    search.toggle();
    return;
  }
  if (event.altKey && event.key.toLowerCase() === 'i') {
    event.preventDefault();
    copilotOverlay.toggle();
    return;
  }
  if (isEditing) return;
  if (event.key === '/' && !event.metaKey && !event.ctrlKey && !event.altKey) {
    event.preventDefault();
    search.open({ filter: 'all', query: '' });
    return;
  }
  if (event.key === 'Escape') {
    if (photoFloorOverlay.isOpen) photoFloorOverlay.close(true);
    else if (copilotOverlay.isOpen) copilotOverlay.close(true);
    else if (search.isOpen) search.close(true);
    else if (selectedId) clearSelection();
    else if (mode === 'floor' && currentRoom) exitRoomFocus();
    else if (mode === 'floor') goBuildingLevel();
    else if (mode === 'building') goCampus();
  } else if (event.key.toLowerCase() === 'e' && !event.metaKey && !event.ctrlKey && !event.altKey) {
    toggleExploded();
  }
};
window.addEventListener('keydown', onKeyDown);

let canvasRect = canvas.getBoundingClientRect();
const updateCanvasRect = () => { canvasRect = canvas.getBoundingClientRect(); };
const canvasResizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(updateCanvasRect) : null;
canvasResizeObserver?.observe(canvas);
window.addEventListener('scroll', updateCanvasRect, { passive: true });
let resizeRaf = 0;
const onWindowResize = () => {
  updateCanvasRect();
  if (userMovedCamera || mode !== 'campus' || currentRoom) return;
  if (resizeRaf) cancelAnimationFrame(resizeRaf);
  resizeRaf = requestAnimationFrame(() => {
    resizeRaf = 0;
    if (!userMovedCamera && mode === 'campus' && !currentRoom) resetView(0);
  });
};
window.addEventListener('resize', onWindowResize);

function restoreDeepLink(hash: string): boolean {
  const link = parseDeepLink(hash);
  if (!link) return false;
  let applied = false;
  suppressHashSync = true;
  try {
    if (link.assetId && store.assets.has(link.assetId)) {
      const info = store.assets.get(link.assetId)!;
      enterBuilding(info.buildingId);
      if (currentBuilding && Number.isInteger(info.floorIdx) && info.floorIdx >= 0 && info.floorIdx < currentBuilding.cfg.floors) {
        enterFloor(info.floorIdx);
        if (link.roomId) {
          const plan = currentBuilding.floors[info.floorIdx].group.userData.interiorPlan as InteriorPlan;
          if (plan.rooms.some(r => r.id === link.roomId)) focusRoom(link.roomId);
        }
      }
      showAssetDetail(link.assetId);
      focusAsset(link.assetId);
      applied = true;
    } else if (link.buildingId) {
      const building = buildings.find(b => b.cfg.id === link.buildingId);
      if (building) {
        enterBuilding(building.cfg.id);
        if (link.floorIdx !== undefined && link.floorIdx >= 0 && link.floorIdx < building.cfg.floors) {
          enterFloor(link.floorIdx);
          if (link.roomId) {
            const plan = building.floors[link.floorIdx].group.userData.interiorPlan as InteriorPlan;
            if (plan.rooms.some(r => r.id === link.roomId)) focusRoom(link.roomId);
          }
        }
        applied = true;
      }
    }
  } finally {
    suppressHashSync = false;
    if (applied) {
      hasWrittenHash = true;
      syncHash();
    }
  }
  return applied;
}

const onHashChange = () => {
  if (!window.location.hash) {
    if (mode !== 'campus' || selectedId) goCampus();
  } else {
    restoreDeepLink(window.location.hash);
  }
};
window.addEventListener('hashchange', onHashChange);

requestAnimationFrame(() => {
  updateCanvasRect();
  if (!restoreDeepLink(window.location.hash)) resetView(0);
});

const projection = new THREE.Vector3();
function collectAlarmBeacons(rect: DOMRect): HudAlarmBeacon[] {
  if (mode === 'floor') return [];
  const statesSource = activeReplayFrame ? activeReplayFrame.states : store.states;
  const groups = new Map<string, { asset: AssetInfo; severity: 'alarm' | 'warning'; count: number; building: BuildingBuild }>();
  for (const [id, st] of statesSource) {
    if (st.status !== 'alarm' && st.status !== 'warning') continue;
    const info = store.assets.get(id);
    if (!info) continue;
    const building = buildings.find(b => b.cfg.id === info.buildingId);
    if (!building || !building.group.visible) continue;
    const groupKey = mode === 'campus' ? info.buildingId : `${info.buildingId}:${info.floorIdx}`;
    const existing = groups.get(groupKey);
    if (!existing) {
      groups.set(groupKey, { asset: info, severity: st.status, count: 1, building });
    } else {
      existing.count++;
      if (st.status === 'alarm' && existing.severity !== 'alarm') {
        existing.severity = 'alarm';
        existing.asset = info;
      }
    }
  }
  const out: HudAlarmBeacon[] = [];
  for (const [groupKey, entry] of groups) {
    const pos = entry.building.getAssetWorldPosition(entry.asset.id);
    if (!pos) continue;
    projection.copy(pos).project(engine.camera);
    const x = rect.left + (projection.x + 1) * rect.width / 2;
    const y = rect.top + (1 - projection.y) * rect.height / 2;
    if (projection.z <= -1 || projection.z >= 1) continue;
    if (x < rect.left + 24 || x > rect.right - 24 || y < rect.top + 48 || y > rect.bottom - 24) continue;
    out.push({
      id: groupKey,
      assetId: entry.asset.id,
      label: mode === 'campus'
        ? `${entry.asset.buildingId}座 ${floorLabel(entry.asset.floorIdx)}`
        : `${floorLabel(entry.asset.floorIdx)} ${entry.asset.roomName ?? entry.asset.name}`,
      count: entry.count,
      severity: entry.severity,
      x,
      y
    });
  }
  return out;
}

let frames = 0, fpsStarted = performance.now();
engine.onTick((dt, time) => {
  const env = { alarm: activeReplayFrame ? activeReplayFrame.alarmActive : store.alarmActive, night: engine.nightFactor };
  if (campus.group.visible) campus.update(dt, time, env);
  let anyBuildingAnimating = false;
  for (const b of buildings) {
    if (!b.group.visible) continue;
    b.update(dt, time, env);
    if (b.isAnimating) anyBuildingAnimating = true;
  }
  engine.setContinuous('building-anim', anyBuildingAnimating);
  if (mode !== 'floor') {
    const rect = canvasRect;
    for (const b of buildings) {
      const height = b.cfg.floors * b.cfg.floorH + (exploded && b === currentBuilding ? (b.cfg.floors - 1) * b.cfg.floorH : 0) + 2.4;
      projection.set(b.cfg.x, height, b.cfg.z).project(engine.camera);
      const x = rect.left + (projection.x + 1) * rect.width / 2;
      const y = rect.top + (1 - projection.y) * rect.height / 2;
      const visible = b.group.visible && projection.z > -1 && projection.z < 1 &&
        x > rect.left + 40 && x < rect.right - 40 && y > rect.top + 50 && y < rect.bottom - 35;
      hud.positionBuildingLabel(b.cfg.id, x, y, visible);
    }
    hud.setAlarmBeacons(collectAlarmBeacons(rect));
  }
  frames++;
  const now = performance.now();
  if (now - fpsStarted > 900) { hud.setFps(Math.round(frames * 1000 / (now - fpsStarted))); frames = 0; fpsStarted = now; }
});

function refreshStats() {
  hud.setStats(statistics.map(([label, types]) => {
    let total = 0, warning = 0;
    for (const type of types) { const count = store.countByType(type); total += count.total; warning += count.warning; }
    return { label, value: warning ? `${total.toLocaleString()} · ${warning} 告警` : total.toLocaleString() };
  }));
}
let statsQueued = false;
const scheduleStatsRefresh = () => {
  if (statsQueued) return;
  statsQueued = true;
  queueMicrotask(() => {
    statsQueued = false;
    refreshStats();
    refreshHeatmap();
    if (currentRoom) updateRoomPanel();
    engine.requestRender();
  });
};
refreshStats();
const stopStats = store.onStatsChange(scheduleStatsRefresh);

let disposed = false;
function dispose() {
  if (disposed) return;
  disposed = true;
  if (resizeRaf) cancelAnimationFrame(resizeRaf);
  resizeRaf = 0;
  if (demoTimer !== undefined) window.clearTimeout(demoTimer);
  demoTimer = undefined;
  clearSelection();
  stopStats();
  stopTimelineSub();
  stopContextLost();
  stopContextRestored();
  stopPicking();
  timeline.dispose();
  search.dispose();
  copilotOverlay.dispose();
  photoFloorOverlay.dispose();
  for (const unsubs of floorStateUnsubscribers.values()) for (const off of unsubs) off();
  floorStateUnsubscribers.clear();
  canvasResizeObserver?.disconnect();
  window.removeEventListener('keydown', onKeyDown);
  window.removeEventListener('scroll', updateCanvasRect);
  window.removeEventListener('resize', onWindowResize);
  window.removeEventListener('hashchange', onHashChange);
  source.stop();
  for (const building of buildings) building.dispose();
  engine.dispose();
}

// 运行期诊断接口，沿用原入口并暴露真实场景，便于模型定位与联调。
(window as unknown as Record<string, unknown>).__twin = {
  store, engine, buildings, enterBuilding, enterFloor, goCampus, showAssetDetail,
  focusRoom, exitRoomFocus, resetView, search, timeline, copilot, copilotOverlay,
  photoFloorOverlay, applyDynamicFloorProgram,
  setHeatmap: setHeatmapMode, toggleTimeline,
  exportCampusIR: () => exportCampusIR(CAMPUS, undefined, sourceConfig),
  validateCampusIR, compileCampusIR, applyCampusIR,
  get materializedFloors() { return buildings.reduce((sum, b) => sum + b.materializedFloorCount, 0); },
  dispose,
  get context() { return { mode, buildingId: currentBuilding?.cfg.id, floorIdx: currentFloor, view, exploded, roomId: currentRoom, selectedId, heatmapMode, timelineOpen }; }
};
