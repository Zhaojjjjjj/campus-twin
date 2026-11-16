/**
 * 主入口：装配园区世界、绑定数据源、连接 HUD 与交互。
 */
import * as THREE from 'three';
import { createEngine, type Engine } from './core/engine';
import { initPicking, type Pick } from './core/interact';
import { tween } from './core/tween';
import { CAMPUS, DATA_SOURCE } from './config/campus';
import { buildCampus } from './world/campus';
import { buildBuilding, type BuildingBuild } from './world/building';
import { store } from './data/store';
import { MockTwinSource } from './data/mockSource';
import { RestTwinSource, WsTwinSource } from './data/remoteSource';
import { ASSET_TYPE_NAME, floorLabel, type AssetInfo, type AssetState } from './data/types';
import type { PropHandle } from './world/props';
import { createHud, type Hud } from './ui/hud';
import { renderDetail, type DetailButton } from './ui/detail';

const canvas = document.getElementById('scene') as HTMLCanvasElement;

let engine: Engine;
try {
  engine = createEngine(canvas);
} catch (err) {
  console.error(err);
  (document.getElementById('webgl-error') as HTMLElement).hidden = false;
  throw err;
}

// ---------- 世界 ----------
const campus = buildCampus();
engine.scene.add(campus.group);
const buildings: BuildingBuild[] = CAMPUS.buildings.map((cfg) => buildBuilding(cfg));
buildings.forEach((b) => engine.scene.add(b.group));

// ---------- 资产注册 ----------
const handles = new Map<string, PropHandle>();
for (const b of buildings) {
  for (const f of b.floors) {
    for (const a of f.assets) {
      store.register(a.info);
      if (a.handle) handles.set(a.info.id, a.handle);
      const instPicks = f.instPicks;
      void instPicks;
      store.on(a.info.id, (s) => b.applyState(a.info.id, s));
    }
  }
}

// ---------- 数据源 ----------
const src =
  DATA_SOURCE.mode === 'ws' && DATA_SOURCE.wsUrl
    ? new WsTwinSource(DATA_SOURCE.wsUrl)
    : DATA_SOURCE.mode === 'rest' && DATA_SOURCE.restUrl
      ? new RestTwinSource(DATA_SOURCE.restUrl, DATA_SOURCE.restPollMs)
      : new MockTwinSource();
store.bindSource(src);
src.start();

// ---------- HUD ----------
let explodeOn = false;
let mode: 'campus' | 'building' | 'floor' = 'campus';
let curBld: BuildingBuild | null = null;
let curFloorIdx = -1;
let selectedId: string | null = null;
let detailUnsub: (() => void) | null = null;

const v3 = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

const hud: Hud = createHud(document.getElementById('ui') as HTMLElement, {
  onBuilding(id) {
    enterBuilding(id);
  },
  onFloor(idx) {
    if (!curBld) return;
    if (mode === 'floor') {
      if (idx !== curFloorIdx) enterFloor(idx);
    } else {
      enterFloor(idx);
    }
  },
  onHome() {
    goCampus();
  },
  onBuildingLevel() {
    goBuildingLevel();
  },
  onAlarm() {
    store.injectAlarm(!store.alarmActive);
  },
  onExplode() {
    explodeOn = !explodeOn;
    curBld?.setExplodeTarget(explodeOn ? 1 : 0);
  },
  onTime(h) {
    engine.setTimeOfDay(h);
    hud.setClock(fmtH(h));
  }
});
hud.setBuildings(
  CAMPUS.buildings.map((b) => ({ id: b.id, name: b.name, desc: b.desc, floors: b.floors }))
);
hud.setContext('campus');
hud.setSource(store.sourceLabel);
hud.setClock('10:00');

const fmtH = (h: number) =>
  `${String(Math.floor(h)).padStart(2, '0')}:${String(Math.floor((h % 1) * 60)).padStart(2, '0')}`;

store.onLog((t) => hud.pushLog(t));
store.onAlarm((on) => hud.alarm(on));

// ---------- 视图切换 ----------
function flyCampus(): void {
  engine.flyTo(v3(120, 95, 150), v3(0, 8, 0), 1.8);
}
function flyBuilding(b: BuildingBuild): void {
  const c = b.cfg;
  const H = c.floors * c.floorH;
  engine.flyTo(
    v3(c.x + c.w * 0.75 + 16, H * 0.85 + 20, c.z + c.d / 2 + 42),
    v3(c.x, H * 0.42, c.z),
    1.6
  );
}
function flyFloor(b: BuildingBuild, idx: number): void {
  const c = b.cfg;
  const y = idx * c.floorH;
  // 单层剖面视角：吊顶已隐藏，从南上方俯瞰整层布局
  engine.flyTo(
    v3(c.x + c.w * 0.42, y + c.floorH * 4.2, c.z + c.d * 0.62 + 6),
    v3(c.x - c.w * 0.06, y + 0.6, c.z - c.d * 0.06),
    1.6
  );
}

function enterBuilding(id: string): void {
  const b = buildings.find((x) => x.cfg.id === id);
  if (!b) return;
  if (curBld && curBld !== b) curBld.setMode('campus');
  curBld = b;
  b.setMode('building');
  mode = 'building';
  curFloorIdx = -1;
  clearSelection();
  hud.setContext('building', id);
  flyBuilding(b);
}

function enterFloor(idx: number): void {
  if (!curBld) return;
  curFloorIdx = idx;
  curBld.setMode('floor', idx);
  mode = 'floor';
  clearSelection();
  hud.setContext('floor', curBld.cfg.id, idx);
  flyFloor(curBld, idx);
}

function goBuildingLevel(): void {
  if (!curBld) return;
  curBld.setMode('building');
  mode = 'building';
  curFloorIdx = -1;
  clearSelection();
  hud.setContext('building', curBld.cfg.id);
  flyBuilding(curBld);
}

function goCampus(): void {
  curBld?.setMode('campus');
  curBld = null;
  mode = 'campus';
  curFloorIdx = -1;
  clearSelection();
  hud.setContext('campus');
  flyCampus();
}

// ---------- 详情面板 ----------
function clearSelection(): void {
  selectedId = null;
  detailUnsub?.();
  detailUnsub = null;
  hud.hideDetail();
}

function detailButtons(info: AssetInfo, s: AssetState | undefined): DetailButton[] {
  const btns: DetailButton[] = [];
  const cmd = (c: Parameters<typeof store.command>[0]) => store.command(c);
  switch (info.type) {
    case 'light':
      btns.push({
        label: s?.on ? '关灯' : '开灯',
        kind: 'primary',
        run: () => cmd({ type: 'light.toggle', id: info.id })
      });
      break;
    case 'door':
    case 'hydrant':
      btns.push({
        label: s?.open ? '关闭' : '打开',
        kind: 'primary',
        run: () => cmd({ type: info.type === 'door' ? 'door.toggle' : 'hydrant.toggle', id: info.id })
      });
      break;
    case 'fireExtinguisher':
      btns.push({
        label: '喷射演示',
        kind: 'warn',
        run: () => {
          handles.get(info.id)?.demo?.();
          cmd({ type: 'extinguisher.demo', id: info.id });
        }
      });
      break;
    case 'smokeDetector':
      btns.push({
        label: '自检测试',
        kind: 'warn',
        run: () => cmd({ type: 'smoke.test', id: info.id })
      });
      break;
    case 'cctv':
      btns.push({
        label: '360° 巡航',
        kind: 'primary',
        run: () => handles.get(info.id)?.demo?.()
      });
      break;
    case 'elevator': {
      const bld = CAMPUS.buildings.find((b) => b.id === info.buildingId);
      const floors = bld?.floors ?? 1;
      for (let f = 1; f <= floors; f++) {
        btns.push({
          label: `${f}F`,
          run: () => cmd({ type: 'elevator.call', id: info.id, floor: f })
        });
      }
      break;
    }
    default:
      break;
  }
  return btns;
}

function showAssetDetail(id: string): void {
  const info = store.assets.get(id);
  if (!info) return;
  selectedId = id;
  const el = document.createElement('div');
  el.className = 'detail-card';
  const render = () => {
    renderDetail(el, info, store.getState(id), detailButtons(info, store.getState(id)), () => {
      detailUnsub?.();
      detailUnsub = null;
      hud.hideDetail();
      selectedId = null;
    });
  };
  detailUnsub?.();
  detailUnsub = store.on(id, () => {
    if (selectedId === id) render();
  });
  render();
  hud.showDetail(el);
}

// ---------- 拾取 ----------
initPicking(
  engine,
  () => [campus.group, ...buildings.map((b) => b.group)],
  {
    onHover(p: Pick, x, y) {
      if (!p) {
        hud.tooltip(null);
        canvas.style.cursor = 'grab';
        return;
      }
      canvas.style.cursor = 'pointer';
      if (p.data.kind === 'building') {
        const cfg = CAMPUS.buildings.find((b) => b.id === p.data.id);
        hud.tooltip(`<b>${cfg?.name ?? p.data.id}</b>${cfg?.desc ?? ''} · 双击进入`, x, y);
      } else {
        const info = store.assets.get(p.data.id);
        const st = store.getState(p.data.id);
        if (!info) return;
        hud.tooltip(
          `<b>${info.name}</b>${ASSET_TYPE_NAME[info.type]} · ${floorLabel(info.floorIdx)}${
            info.roomName ? ` · ${info.roomName}` : ''
          }${st?.status === 'alarm' ? ' · ⚠ 报警' : st?.status === 'offline' ? ' · 离线' : ''}`,
          x,
          y
        );
      }
    },
    onSelect(p) {
      if (!p) {
        clearSelection();
        return;
      }
      if (p.data.kind === 'building') {
        enterBuilding(p.data.id);
        return;
      }
      showAssetDetail(p.data.id);
      // 相机焦点缓移
      const t0 = engine.controls.target.clone();
      const t1 = p.point.clone();
      tween(0.6, (k) => engine.controls.target.lerpVectors(t0, t1, k));
    },
    onDoubleClick(p) {
      if (p?.data.kind === 'building') enterBuilding(p.data.id);
    }
  }
);

// ---------- 键盘 ----------
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (mode === 'floor') goBuildingLevel();
    else if (mode === 'building') goCampus();
  } else if (e.key === 'e' || e.key === 'E') {
    if (mode === 'building') {
      explodeOn = !explodeOn;
      curBld?.setExplodeTarget(explodeOn ? 1 : 0);
    }
  }
});

// ---------- 主循环 ----------
let fpsFrames = 0;
let fpsTime = 0;
engine.onTick((dt, t) => {
  const env = { alarm: store.alarmActive, night: engine.nightFactor };
  campus.update(dt, t, env);
  for (const b of buildings) b.update(dt, t, env);
  fpsFrames++;
  fpsTime += dt;
  if (fpsTime >= 0.5) {
    hud.setFps(Math.round(fpsFrames / fpsTime));
    fpsFrames = 0;
    fpsTime = 0;
  }
});

// ---------- 资产统计（2s 刷新） ----------
const STAT_TYPES: [string, string[]][] = [
  ['工位', ['desk']],
  ['照明', ['light']],
  ['消防设备', ['fireExtinguisher', 'smokeDetector', 'hydrant', 'alarmPoint', 'exitSign']],
  ['电梯', ['elevator']],
  ['摄像头', ['cctv']],
  ['传感器', ['sensor']]
];
function refreshStats(): void {
  hud.setStats(
    STAT_TYPES.map(([label, types]) => {
      let total = 0;
      let warn = 0;
      for (const ty of types) {
        const c = store.countByType(ty);
        total += c.total;
        warn += c.warning;
      }
      return { label, value: warn ? `${total} (${warn}⚠)` : `${total}` };
    })
  );
}

refreshStats();
setInterval(refreshStats, 2000);

// 调试/自动化测试钩子
(window as unknown as Record<string, unknown>).__twin = {
  store,
  enterBuilding,
  enterFloor,
  goCampus,
  showAssetDetail
};
refreshStats();
setInterval(refreshStats, 2000);
