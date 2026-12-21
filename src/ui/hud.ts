/** Architectural workbench: spatial navigation, projected labels, scene tools and device details. */
import { CAMPUS } from '../config/campus';
import { floorLabel, type SourceHealth } from '../data/types';
import { escapeHtml, tooltipContent } from './html';
import { brandMark, buildingThumbnail, icon, type BuildingKind } from './icons';
import { FLOOR_PROGRAMS, createInteriorPlan } from '../world/interior-plan';
import { HEATMAP_LEGENDS, type HeatmapMode } from '../world/heatmap';
import type { TimelineSnapshot } from '../data/timeline';
import { animateEntry, animateListInsert, capturePositions, createSelectionIndicator, installWarmTooltips, setRollingText } from './motion';

export interface HudAlarmBeacon {
  id: string;
  assetId: string;
  label: string;
  count: number;
  severity: 'alarm' | 'warning';
  x: number;
  y: number;
}

export type HudLogTarget =
  | { kind: 'asset'; id: string }
  | { kind: 'room'; buildingId: string; floorIdx: number; roomId: string };

export interface HudRoomOption {
  id: string;
  title: string;
}

export interface HudRoomDevice {
  id: string;
  name: string;
  typeLabel: string;
  status: 'unknown' | 'online' | 'offline' | 'warning' | 'alarm';
  selected?: boolean;
}

export interface HudRoomPanelInfo {
  id: string;
  title: string;
  kindLabel: string;
  devices: HudRoomDevice[];
}

export interface HudCallbacks {
  onBuilding(id: string): void;
  onFloor(idx: number): void;
  onRoom?(id: string): void;
  onHome(): void;
  onBuildingLevel(): void;
  onAlarm(): void;
  onExplode(): void;
  onTime(h: number): void;
  onView?(view: 'perspective' | 'top'): void;
  onReset?(): void;
  /** Camera-distance multiplier: below 1 zooms in, above 1 zooms out. */
  onZoom?(factor: number): void;
  onSearch?(): void;
  onHeatmap?(mode: HeatmapMode): void;
  onTimelineToggle?(): void;
  onTimelineSeek?(index: number): void;
  onTimelinePlay?(playing: boolean): void;
  onTimelineLive?(): void;
  onCopilot?(): void;
  onPhotoFloor?(): void;
  onAlarmBeacon?(assetId: string): void;
  onStatClick?(label: string): void;
  onLogTarget?(target: HudLogTarget): void;
  onSelectAsset?(id: string): void;
  onNavOpen?(): void;
}

export interface HudBldItem {
  id: string;
  name: string;
  desc: string;
  floors: number;
}

export interface Hud {
  setBuildings(items: HudBldItem[]): void;
  setContext(mode: 'campus' | 'building' | 'floor', buildingId?: string, floorIdx?: number, rooms?: readonly HudRoomOption[]): void;
  showDetail(el: HTMLElement): void;
  hideDetail(): void;
  tooltip(html: string | null, x?: number, y?: number): void;
  alarm(on: boolean): void;
  pushLog(text: string, target?: HudLogTarget): void;
  setClock(text: string): void;
  setSource(label: string, health?: SourceHealth): void;
  setFps(n: number): void;
  setStats(items: { label: string; value: string }[]): void;
  positionBuildingLabel(id: string, x: number, y: number, visible: boolean): void;
  setView(view: 'perspective' | 'top'): void;
  setExploded(on: boolean): void;
  setRoom(id: string): void;
  setRoomInfo(info: HudRoomPanelInfo | null): void;
  setHeatmap(mode: HeatmapMode): void;
  setAlarmBeacons(beacons: readonly HudAlarmBeacon[]): void;
  setTimeline(state: TimelineSnapshot): void;
  setTimelineOpen(open: boolean): void;
  closeNav(): void;
}

type Mode = 'campus' | 'building' | 'floor';
interface MapLabel { button: HTMLButtonElement; projectedVisible: boolean; lastX: number; lastY: number }

const ROOM_DEVICE_STATUS: Record<HudRoomDevice['status'], string> = {
  online: '在线', offline: '离线', warning: '告警', alarm: '报警', unknown: '待同步'
};

const KIND_LABEL: Record<BuildingKind, string> = {
  office: '研发办公', datacenter: '数据机房', lab: '综合办公', hall: '会议空间'
};
const areaHa = (CAMPUS.width * CAMPUS.depth / 10000).toFixed(2);
const shortName = (name: string): string => name.includes('·') ? name.split('·').slice(1).join('·').trim() : name;
const clampHour = (hour: number): number => Math.min(24, Math.max(0, hour));
const fmtHour = (hour: number): string => {
  const minutes = Math.round(clampHour(hour) * 60);
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
};

export function createHud(root: HTMLElement, cb: HudCallbacks): Hud {
  root.classList.add('workbench');
  root.innerHTML = `
    <header class="topbar">
      <div class="brand-group">
        <button type="button" id="btn-nav-open" class="icon-btn nav-open-button" aria-label="打开空间导航" aria-controls="space-nav" aria-expanded="false" hidden>${icon('menu')}</button>
        <div class="brand">${brandMark()}<div class="brand-copy"><strong>智谷</strong><span>园区数字孪生</span></div></div>
      </div>
      <p class="topbar-context">建筑沙盘 <span aria-hidden="true">/</span> 空间工作台</p>
      <div class="top-actions">
        <span class="source" title="当前数据源"><span class="source-icon">${icon('data')}</span><span id="src-label">模拟数据</span></span>
        <button type="button" id="btn-heatmap" class="btn tool-trigger" aria-label="空间热力图层" aria-pressed="false" title="空间热力图层" hidden>${icon('heatmap')}<span class="trigger-label">热力</span></button>
        <button type="button" id="btn-timeline" class="btn tool-trigger" aria-label="4D 时间轴回放" aria-pressed="false" title="4D 时间轴回放" hidden>${icon('history')}<span class="trigger-label">回放</span></button>
        <button type="button" id="btn-copilot" class="btn tool-trigger" aria-label="空间指令助手" aria-pressed="false" title="空间指令助手 (Alt+I)" hidden>${icon('spark')}<span class="trigger-label">助手</span></button>
        <button type="button" id="btn-search" class="btn search-trigger" aria-label="检索房间与设备" title="检索房间与设备 ( / 或 ⌘K )" hidden>${icon('search')}<span class="search-trigger-label">检索</span></button>
        <button type="button" id="btn-alarm" class="btn drill-button" aria-pressed="false">${icon('shield')}<span id="alarm-button-label">消防演练</span></button>
      </div>
    </header>

    <button type="button" class="nav-backdrop" id="nav-backdrop" aria-label="收起空间导航" tabindex="-1" hidden></button>
    <aside class="space-nav panel left" id="space-nav" aria-label="空间导航">
      <div class="nav-head"><h2>空间导航</h2><button type="button" class="icon-btn nav-close-button" id="btn-nav-close" aria-label="关闭空间导航" hidden>${icon('close')}</button></div>
      <div class="campus-summary" aria-label="园区模型规模"><span><b id="building-count">${CAMPUS.buildings.length}</b> 栋建筑</span><span><b id="floor-count">${CAMPUS.buildings.reduce((sum, b) => sum + b.floors, 0)}</b> 层</span><span><b>${areaHa}</b> ha</span></div>
      <section class="building-section" aria-labelledby="building-section-title">
        <h3 class="section-title" id="building-section-title">园区建筑</h3>
        <div id="bld-list" class="building-list" aria-busy="true"><p class="empty-state" role="status">正在读取楼栋…</p></div>
      </section>
      <section class="room-section" id="room-panel" aria-labelledby="room-panel-title" hidden>
        <div class="room-panel-head">
          <h3 class="section-title" id="room-panel-title">当前房间</h3>
          <button type="button" id="btn-room-panel-exit" class="room-panel-exit" aria-label="退出房间近景，返回楼层总览">整层</button>
        </div>
        <p class="room-panel-meta" id="room-panel-meta"></p>
        <div id="room-device-list" class="room-device-list" role="list"></div>
      </section>
      <section class="asset-section" aria-labelledby="asset-section-title">
        <h3 class="section-title" id="asset-section-title">资产总览</h3>
        <dl id="asset-stats" class="stats" aria-busy="true"><div class="empty-state" role="status">正在读取资产…</div></dl>
      </section>
      <div class="nav-foot">
        <section class="event-section" aria-labelledby="event-section-title">
          <h3 class="section-title" id="event-section-title">近期事件</h3>
          <div class="ticker" id="ticker" role="log" aria-live="polite" aria-relevant="additions"><p class="empty-state">尚无事件记录</p></div>
        </section>
        <p class="model-note">米制参数化模型 · 演示场景</p>
      </div>
    </aside>

    <div class="map-labels" id="map-labels" role="group" aria-label="园区楼栋"></div>
    <div class="alarm-beacons" id="alarm-beacons" role="group" aria-label="异常穿透信标"></div>
    <section class="panel heatmap-panel" id="heatmap-panel" aria-label="空间热力图层" hidden>
      <div class="heatmap-chips" role="group" aria-label="热力图模式">
        <button type="button" class="heatmap-chip active" data-heatmap="off" aria-pressed="true">关闭</button>
        <button type="button" class="heatmap-chip" data-heatmap="temperature" aria-pressed="false">温度</button>
        <button type="button" class="heatmap-chip" data-heatmap="co2" aria-pressed="false">CO₂</button>
        <button type="button" class="heatmap-chip" data-heatmap="alarm" aria-pressed="false">告警</button>
      </div>
      <div class="heatmap-legend" id="heatmap-legend" hidden></div>
    </section>
    <div class="scene-top">
      <section class="scene-heading" aria-label="当前空间">
        <nav class="crumb" id="crumb" aria-label="空间路径"></nav>
        <h1 id="scene-title">${escapeHtml(CAMPUS.name)}</h1>
        <p class="scene-subtitle" id="scene-subtitle"></p>
        <div class="banner" id="alarm-banner" role="status" hidden>${icon('warning')}<div><strong>消防演练进行中</strong><p id="alarm-description">本地模拟：疏散指示与报警按钮进入报警态，电梯返回 1F。可手动结束演练。</p></div></div>
        <div class="room-view" id="room-view" hidden><label for="room-select">室内近景</label><select id="room-select" aria-label="房间近景"><option value="">楼层总览</option></select><button type="button" id="btn-room-exit" class="room-exit-btn" aria-label="退出房间近景，返回楼层总览" title="返回楼层总览 (Esc)" hidden>整层</button><button type="button" id="btn-photo-floor" class="room-photo-btn" aria-label="拍照生成本层" title="拍摄或上传实景照片，生成本层 3D 布局" hidden>${icon('camera')}<span>拍照生成</span></button></div>
      </section>
      <div class="view-tools" role="toolbar" aria-label="视角工具">
        <div class="view-switch">
          <button type="button" id="btn-view-perspective" class="tool-button active" aria-label="透视" aria-pressed="true" title="透视">${icon('perspective')}<span class="perspective-text">透视</span></button>
          <button type="button" id="btn-view-top" class="tool-button" aria-label="俯视" aria-pressed="false" title="俯视">${icon('top')}<span>俯视</span></button>
        </div>
        <button type="button" id="btn-view-reset" class="icon-btn" aria-label="重置视角" title="重置视角">${icon('reset')}</button>
        <span class="tool-divider" aria-hidden="true"></span>
        <button type="button" id="btn-zoom-in" class="icon-btn" aria-label="放大" title="放大">${icon('plus')}</button>
        <button type="button" id="btn-zoom-out" class="icon-btn" aria-label="缩小" title="缩小">${icon('minus')}</button>
      </div>
    </div>

    <aside class="panel detail" id="detail" aria-label="设备详情" hidden></aside>
    <section class="floor-dock" id="floor-dock" aria-label="楼层选择" hidden>
      <div class="floor-dock-head"><span class="floor-caption">${icon('layers')}<span id="floor-caption-text">选择楼层</span></span><div class="floor-dock-actions"><button type="button" id="btn-enter-interior" class="btn primary" aria-label="进入 1F 室内" hidden>进入室内</button><button type="button" id="btn-explode" class="btn explode-button" aria-pressed="false" hidden>${icon('layers')}<span>楼层展开</span></button></div></div>
      <div class="floor-buttons" id="floor-buttons"></div>
    </section>
    <section class="panel timeline-bar" id="timeline-bar" aria-label="4D 时间轴回放" hidden>
      <button type="button" id="btn-timeline-play" class="icon-btn timeline-play" aria-label="播放回放" title="播放 / 暂停">${icon('play')}</button>
      <div class="timeline-track-wrap">
        <div class="timeline-markers" id="timeline-markers" aria-hidden="true"></div>
        <input type="range" id="timeline-slider" class="timeline-slider" min="0" max="0" value="0" aria-label="时间轴进度" />
      </div>
      <span class="timeline-time" id="timeline-time">--:--:--</span>
      <span class="timeline-badge" id="timeline-badge">实时</span>
      <button type="button" id="btn-timeline-live" class="btn timeline-live" hidden>返回实时</button>
    </section>
    <div class="time-ctl scene-time" aria-label="场景时间设置">
      <div class="time-readout"><label for="time-slider">场景时间</label><output id="time-val" for="time-slider">10:00</output><span id="hud-clock" class="sr-only">10:00</span></div>
      <input id="time-slider" aria-label="场景时间" aria-valuetext="10:00" type="range" min="0" max="24" step="0.1" value="10" />
      <div class="time-presets"><button type="button" id="btn-day" class="preset-button active" aria-label="日间" aria-pressed="true">${icon('sun')}<span>日间</span></button><button type="button" id="btn-night" class="preset-button" aria-label="夜景" aria-pressed="false">${icon('moon')}<span>夜景</span></button></div>
    </div>
    <div class="tooltip" id="tooltip" role="tooltip" hidden></div>
    <div class="tooltip tool-hint" id="tool-hint" role="tooltip" hidden></div>
    <footer class="statusbar"><span class="status-note">米制模型 · 空间浏览</span><span class="help">拖动旋转 · 滚轮缩放 · 单击选择 · Esc 返回上级</span><span class="fps" id="fps">— FPS</span></footer>
  `;

  const $ = <T extends HTMLElement = HTMLElement>(id: string): T => root.querySelector<T>(`#${id}`)!;
  const bldList = $('bld-list');
  const labelContainer = $('map-labels');
  const dock = $('floor-dock');
  const floorButtons = $('floor-buttons');
  const crumb = $('crumb');
  const detail = $('detail');
  const tip = $('tooltip');
  const ticker = $('ticker');
  const banner = $('alarm-banner');
  let sourceIsMock = true;
  const sidebar = $('space-nav');
  const navOpenButton = $<HTMLButtonElement>('btn-nav-open');
  const navCloseButton = $<HTMLButtonElement>('btn-nav-close');
  const backdrop = $('nav-backdrop');
  const slider = $<HTMLInputElement>('time-slider');
  const explodeButton = $<HTMLButtonElement>('btn-explode');
  const enterInteriorButton = $<HTMLButtonElement>('btn-enter-interior');
  const roomView = $('room-view');
  const roomSelect = $<HTMLSelectElement>('room-select');
  const roomExitButton = $<HTMLButtonElement>('btn-room-exit');
  const photoFloorButton = $<HTMLButtonElement>('btn-photo-floor');
  const roomPanel = $('room-panel');
  const roomPanelTitle = $('room-panel-title');
  const roomPanelMeta = $('room-panel-meta');
  const roomDeviceList = $('room-device-list');
  const roomPanelExitButton = $<HTMLButtonElement>('btn-room-panel-exit');
  const searchButton = $<HTMLButtonElement>('btn-search');
  const heatmapButton = $<HTMLButtonElement>('btn-heatmap');
  const timelineButton = $<HTMLButtonElement>('btn-timeline');
  const copilotButton = $<HTMLButtonElement>('btn-copilot');
  const heatmapPanel = $('heatmap-panel');
  const heatmapLegend = $('heatmap-legend');
  const alarmBeaconsEl = $('alarm-beacons');
  const timelineBar = $('timeline-bar');
  const timelinePlayBtn = $<HTMLButtonElement>('btn-timeline-play');
  const timelineSlider = $<HTMLInputElement>('timeline-slider');
  const timelineMarkers = $('timeline-markers');
  const timelineTime = $('timeline-time');
  const timelineBadge = $('timeline-badge');
  const timelineLiveBtn = $<HTMLButtonElement>('btn-timeline-live');
  const assetStatsEl = $('asset-stats');
  let heatmapOpen = false;
  let currentHeatmap: HeatmapMode = 'off';
  let timelinePlaying = false;
  let timelineOpen = false;

  const syncHeatmapUi = () => {
    const active = currentHeatmap !== 'off';
    heatmapButton.classList.toggle('active', active || heatmapOpen);
    heatmapButton.setAttribute('aria-pressed', String(active || heatmapOpen));
    heatmapPanel.hidden = !heatmapOpen && !active;
    heatmapPanel.querySelectorAll<HTMLButtonElement>('.heatmap-chip').forEach(btn => {
      const match = btn.dataset.heatmap === currentHeatmap;
      btn.classList.toggle('active', match);
      btn.setAttribute('aria-pressed', String(match));
    });
    if (currentHeatmap === 'off') {
      heatmapLegend.hidden = true;
      heatmapLegend.replaceChildren();
    } else {
      const legend = HEATMAP_LEGENDS[currentHeatmap];
      heatmapLegend.hidden = false;
      heatmapLegend.innerHTML = `<div class="heatmap-legend-title"><strong>${escapeHtml(legend.title)}</strong><span>${escapeHtml(legend.note)}</span></div>` +
        `<div class="heatmap-stops">${legend.stops.map(s => `<span class="heatmap-stop"><i style="background:${s.color}"></i>${escapeHtml(s.label)}</span>`).join('')}</div>`;
    }
  };
  heatmapButton.hidden = !cb.onHeatmap;
  heatmapButton.addEventListener('click', () => {
    setNavOpen(false);
    heatmapOpen = !heatmapOpen;
    syncHeatmapUi();
  });
  heatmapPanel.addEventListener('click', event => {
    const chip = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('.heatmap-chip') : null;
    const mode = chip?.dataset.heatmap as HeatmapMode | undefined;
    if (!mode) return;
    currentHeatmap = mode;
    if (mode === 'off') heatmapOpen = false;
    syncHeatmapUi();
    cb.onHeatmap?.(mode);
  });

  timelineButton.hidden = !cb.onTimelineToggle;
  timelineButton.addEventListener('click', () => {
    setNavOpen(false);
    cb.onTimelineToggle?.();
  });
  timelinePlayBtn.addEventListener('click', () => cb.onTimelinePlay?.(!timelinePlaying));
  timelineSlider.addEventListener('input', () => cb.onTimelineSeek?.(Number(timelineSlider.value)));
  timelineLiveBtn.addEventListener('click', () => cb.onTimelineLive?.());

  copilotButton.hidden = !cb.onCopilot;
  copilotButton.addEventListener('click', () => {
    setNavOpen(false);
    cb.onCopilot?.();
  });

  alarmBeaconsEl.addEventListener('click', event => {
    const btn = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('.alarm-beacon') : null;
    const assetId = btn?.dataset.assetId;
    if (assetId) cb.onAlarmBeacon?.(assetId);
  });
  let beaconSignature = '';
  const beaconNodes = new Map<string, HTMLButtonElement>();
  roomSelect.addEventListener('change', () => cb.onRoom?.(roomSelect.value));
  roomExitButton.addEventListener('click', () => cb.onRoom?.(''));
  photoFloorButton.hidden = !cb.onPhotoFloor;
  photoFloorButton.addEventListener('click', () => {
    setNavOpen(false);
    cb.onPhotoFloor?.();
  });
  roomPanelExitButton.addEventListener('click', () => {
    setNavOpen(false);
    cb.onRoom?.('');
  });
  roomDeviceList.addEventListener('click', (event) => {
    const btn = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('.room-device-item') : null;
    const id = btn?.dataset.assetId;
    if (!id) return;
    setNavOpen(false);
    cb.onSelectAsset?.(id);
  });
  searchButton.hidden = !cb.onSearch;
  searchButton.addEventListener('click', () => {
    setNavOpen(false);
    cb.onSearch?.();
  });
  const logTargets = new WeakMap<HTMLElement, HudLogTarget>();
  const activateStatRow = (row: HTMLElement | null): void => {
    if (!row || !cb.onStatClick) return;
    const label = row.dataset.label;
    if (!label) return;
    setNavOpen(false);
    cb.onStatClick(label);
  };
  assetStatsEl.addEventListener('click', (event) => {
    const row = event.target instanceof Element ? event.target.closest<HTMLElement>('.stat.is-interactive') : null;
    activateStatRow(row);
  });
  assetStatsEl.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const row = event.target instanceof Element ? event.target.closest<HTMLElement>('.stat.is-interactive') : null;
    if (!row) return;
    event.preventDefault();
    activateStatRow(row);
  });
  const activateLogRow = (row: HTMLElement | null): void => {
    if (!row || !cb.onLogTarget) return;
    const target = logTargets.get(row);
    if (!target) return;
    setNavOpen(false);
    cb.onLogTarget(target);
  };
  ticker.addEventListener('click', (event) => {
    const row = event.target instanceof Element ? event.target.closest<HTMLElement>('.log-row.is-clickable') : null;
    activateLogRow(row);
  });
  ticker.addEventListener('keydown', (event) => {
    if (event.key !== 'Enter' && event.key !== ' ') return;
    const row = event.target instanceof Element ? event.target.closest<HTMLElement>('.log-row.is-clickable') : null;
    if (!row) return;
    event.preventDefault();
    activateLogRow(row);
  });
  const alarmButton = $<HTMLButtonElement>('btn-alarm');
  const perspectiveButton = $<HTMLButtonElement>('btn-view-perspective');
  const topButton = $<HTMLButtonElement>('btn-view-top');
  const resetButton = $<HTMLButtonElement>('btn-view-reset');
  const zoomInButton = $<HTMLButtonElement>('btn-zoom-in');
  const zoomOutButton = $<HTMLButtonElement>('btn-zoom-out');
  const dayButton = $<HTMLButtonElement>('btn-day');
  const nightButton = $<HTMLButtonElement>('btn-night');
  const floorIndicator = createSelectionIndicator(floorButtons, 'button.active');
  const viewIndicator = createSelectionIndicator(root.querySelector<HTMLElement>('.view-switch')!, 'button.active');
  const toolbarHints = installWarmTooltips(root.querySelector<HTMLElement>('.view-tools')!, $('tool-hint'));
  const media = window.matchMedia('(max-width: 820px)');
  const mapLabels = new Map<string, MapLabel>();
  let narrow = media.matches;
  let navOpen = false;
  let returnFocus: HTMLElement | null = null;
  let curMode: Mode = 'campus';
  let curBld: string | undefined;
  let curFloor: number | undefined;
  let curRooms: readonly HudRoomOption[] | undefined;
  let explodeOn = false;
  let bldItems: HudBldItem[] = [];
  let statsSnapshot: string | undefined;
  let selectedFloor: HTMLButtonElement | null = null;

  const revealSelectedFloor = (): void => {
    if (!selectedFloor || !floorButtons.clientWidth) return;
    const left = selectedFloor.offsetLeft, right = left + selectedFloor.offsetWidth;
    if (left < floorButtons.scrollLeft) floorButtons.scrollLeft = left;
    else if (right > floorButtons.scrollLeft + floorButtons.clientWidth) floorButtons.scrollLeft = right - floorButtons.clientWidth;
  };
  const floorBoundsObserver = new ResizeObserver(() => {
    revealSelectedFloor();
    floorIndicator.sync(false);
  });
  floorBoundsObserver.observe(floorButtons);

  const sceneTop = root.querySelector<HTMLElement>('.scene-top')!;
  const syncSceneBounds = (): void => {
    const bottom = sceneTop.getBoundingClientRect().bottom - root.getBoundingClientRect().top;
    root.style.setProperty('--scene-top-bottom', `${bottom.toFixed(1)}px`);
  };
  // Keep the mobile inspector below the actual, reflowing heading/tools/drill region.
  // This tracks content and viewport changes, not the renderer's animation loop.
  const boundsObserver = new ResizeObserver(syncSceneBounds);
  boundsObserver.observe(sceneTop);
  boundsObserver.observe(root);


  const setNavOpen = (open: boolean, restoreFocus = false): void => {
    toolbarHints.hide();
    const wasOpen = navOpen;
    navOpen = narrow && open;
    if (navOpen && !wasOpen) returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : navOpenButton;
    sidebar.hidden = narrow && !navOpen;
    navOpenButton.hidden = !narrow;
    navCloseButton.hidden = !narrow;
    backdrop.hidden = !navOpen;
    navOpenButton.setAttribute('aria-expanded', String(navOpen));
    root.classList.toggle('nav-open', navOpen);
    if (navOpen && !wasOpen) cb.onNavOpen?.();
    // Only the temporary navigation backdrop covers the canvas.
    for (const el of root.querySelectorAll<HTMLElement>('.scene-top, .map-labels, .detail, .floor-dock, .scene-time, #search-panel, #search-backdrop')) el.inert = navOpen;
    if (navOpen && !wasOpen) navCloseButton.focus({ preventScroll: true });
    if (!navOpen && wasOpen && restoreFocus) {
      const target = returnFocus?.isConnected && !returnFocus.closest('[hidden]') ? returnFocus : navOpenButton;
      target.focus({ preventScroll: true });
    }
  };

  navOpenButton.addEventListener('click', () => setNavOpen(true));
  navCloseButton.addEventListener('click', () => setNavOpen(false, true));
  backdrop.addEventListener('click', () => setNavOpen(false, true));
  media.addEventListener('change', (event) => {
    narrow = event.matches;
    setNavOpen(false);
  });
  window.addEventListener('keydown', (event) => {
    if (!narrow || !navOpen) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      setNavOpen(false, true);
      return;
    }
    if (event.key !== 'Tab') return;
    const controls = [...sidebar.querySelectorAll<HTMLElement>('button:not(:disabled), [tabindex="0"]')].filter((el) => !el.closest('[hidden]'));
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (first && last && (event.shiftKey ? document.activeElement === first : document.activeElement === last)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
    }
  }, { capture: true });

  const syncExploded = (on: boolean): void => {
    explodeOn = on;
    explodeButton.classList.toggle('on', on);
    explodeButton.setAttribute('aria-pressed', String(on));
    explodeButton.title = on ? '收起展开的楼层' : '展开楼层，查看空间结构';
  };
  const syncView = (view: 'perspective' | 'top'): void => {
    root.dataset.view = view;
    perspectiveButton.setAttribute('aria-pressed', String(view === 'perspective'));
    topButton.setAttribute('aria-pressed', String(view === 'top'));
    perspectiveButton.classList.toggle('active', view === 'perspective');
    topButton.classList.toggle('active', view === 'top');
    viewIndicator.sync();
  };
  perspectiveButton.disabled = topButton.disabled = !cb.onView;
  resetButton.disabled = !cb.onReset;
  zoomInButton.disabled = zoomOutButton.disabled = !cb.onZoom;
  perspectiveButton.addEventListener('click', () => {
    if (!cb.onView) return;
    syncView('perspective');
    cb.onView('perspective');
  });
  topButton.addEventListener('click', () => {
    if (!cb.onView) return;
    syncView('top');
    cb.onView('top');
  });
  resetButton.addEventListener('click', () => cb.onReset?.());
  zoomInButton.addEventListener('click', () => cb.onZoom?.(0.8));
  zoomOutButton.addEventListener('click', () => cb.onZoom?.(1.25));
  alarmButton.addEventListener('click', () => cb.onAlarm());
  enterInteriorButton.addEventListener('click', () => cb.onFloor(0));
  explodeButton.addEventListener('click', () => {
    syncExploded(!explodeOn);
    cb.onExplode();
  });

  const syncClock = (text: string, hour?: number): void => {
    $('hud-clock').textContent = text;
    $('time-val').textContent = text;
    slider.setAttribute('aria-valuetext', text);
    if (hour === undefined) {
      const match = text.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
      if (match && Number(match[2]) < 60) hour = clampHour(Number(match[1]) + Number(match[2]) / 60);
    }
    if (hour === undefined || !Number.isFinite(hour)) return;
    slider.value = String(clampHour(hour));
    slider.style.setProperty('--time-progress', String(Number(slider.value) / 24));
    for (const [button, preset] of [[dayButton, 10], [nightButton, 21]] as const) {
      const selected = Math.abs(hour - preset) < 0.05;
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    }
  };
  const changeTime = (hour: number): void => {
    const value = clampHour(hour);
    syncClock(fmtHour(value), value);
    cb.onTime(value);
  };
  slider.addEventListener('input', () => changeTime(Number(slider.value)));
  dayButton.addEventListener('click', () => changeTime(10));
  nightButton.addEventListener('click', () => changeTime(21));

  const updateLabels = (): void => {
    for (const [id, label] of mapLabels) {
      label.button.hidden = curMode === 'floor' || !label.projectedVisible;
      label.button.classList.toggle('active', id === curBld);
      label.button.setAttribute('aria-pressed', String(id === curBld));
      const interior = curMode === 'building' && id === curBld;
      const item = bldItems.find(b => b.id === id);
      label.button.setAttribute('aria-label', `进入 ${item?.name ?? id}${interior ? ' 1F 室内' : ''}`);
      label.button.title = interior ? '进入 1F 室内，也可在下方选择其他楼层' : '查看楼栋与楼层';
    }
  };
  const renderContext = (): void => {
    root.dataset.mode = curMode;
    const item = bldItems.find((b) => b.id === curBld);
    const cfg = CAMPUS.buildings.find((b) => b.id === curBld);
    const name = item?.name ?? cfg?.name ?? curBld ?? '';
    const floors = item?.floors ?? cfg?.floors ?? 0;
    bldList.querySelectorAll<HTMLButtonElement>('.bld-item').forEach((button) => {
      const selected = button.dataset.id === curBld && curMode !== 'campus';
      button.classList.toggle('active', selected);
      button.setAttribute('aria-pressed', String(selected));
    });
    updateLabels();
    const programme = curBld && curFloor !== undefined ? FLOOR_PROGRAMS[curBld]?.[curFloor] : undefined;
    roomView.hidden = curMode !== 'floor' || !cb.onRoom;
    const roomsList = curRooms
      ?? (cfg && curFloor !== undefined ? createInteriorPlan(cfg, curFloor).rooms.map(r => ({ id: r.id, title: r.title })) : []);
    const roomKey = `${curBld}:${curFloor}:${roomsList.map(r => `${r.id}=${r.title}`).join('|')}`;
    if (roomSelect.dataset.floor !== roomKey) {
      roomSelect.dataset.floor = roomKey;
      roomSelect.replaceChildren(new Option('楼层总览', ''));
      if (roomsList.length) {
        roomSelect.appendChild(document.createElement('hr'));
        for (const room of roomsList) roomSelect.add(new Option(room.title, room.id));
      }
    }
    const title = curMode === 'campus' ? CAMPUS.name : curMode === 'floor' && programme ? `${floorLabel(curFloor!)} · ${programme.title}` : name;
    const titleElement = $('scene-title');
    if (titleElement.textContent !== title) {
      titleElement.textContent = title;
      animateEntry(titleElement, 'workbench:title');
    }
    $('scene-subtitle').textContent = curMode === 'campus'
      ? '米制参数化园区 · 选择建筑，进入空间'
      : curMode === 'floor' && programme ? `${programme.brief} · 示范布局` : `${floors} 层 · 点击“进入室内”或选择下方楼层`;

    const focusedCrumb = crumb.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.l : undefined;
    crumb.innerHTML = `<button type="button" class="crumb-item" data-l="home" aria-label="园区总览"${curMode === 'campus' ? ' aria-current="page"' : ''}>${icon('home')}<span>园区总览</span></button>`
      + (curMode !== 'campus' && curBld ? `<span class="crumb-separator" aria-hidden="true">${icon('chevron')}</span><button type="button" class="crumb-item" data-l="bld"${curMode === 'building' ? ' aria-current="page"' : ''}>${escapeHtml(name)}</button>` : '')
      + (curMode === 'floor' && curFloor !== undefined ? `<span class="crumb-separator" aria-hidden="true">${icon('chevron')}</span><span class="crumb-current" aria-current="page">${floorLabel(curFloor)}</span>` : '');
    crumb.querySelector<HTMLButtonElement>('[data-l="home"]')!.addEventListener('click', () => cb.onHome());
    crumb.querySelector<HTMLButtonElement>('[data-l="bld"]')?.addEventListener('click', () => cb.onBuildingLevel());
    if (focusedCrumb) crumb.querySelector<HTMLButtonElement>(`[data-l="${focusedCrumb}"]`)?.focus({ preventScroll: true });

    dock.hidden = curMode === 'campus' || !curBld || !floors;
    if (!dock.hidden) {
      $('floor-caption-text').textContent = curMode === 'floor' && curFloor !== undefined ? `${floorLabel(curFloor)} · ${programme?.title ?? '楼层选择'}` : `选择楼层 · ${floors} 层`;
      if (dock.dataset.building !== curBld || floorButtons.querySelectorAll('button[data-f]').length !== floors) {
        dock.dataset.building = curBld;
        floorButtons.replaceChildren();
        for (let idx = 0; idx < floors; idx++) {
          const button = document.createElement('button');
          button.type = 'button';
          button.dataset.f = String(idx);
          button.textContent = floorLabel(idx);
          const title = FLOOR_PROGRAMS[curBld!]?.[idx]?.title ?? '';
          button.setAttribute('aria-label', `${floorLabel(idx)} ${title}`);
          button.title = `${floorLabel(idx)} · ${title}`;
          button.addEventListener('click', () => cb.onFloor(idx));
          floorButtons.appendChild(button);
        }
      }
      floorButtons.querySelectorAll<HTMLButtonElement>('button[data-f]').forEach((button) => {
        const selected = curMode === 'floor' && Number(button.dataset.f) === curFloor;
        button.classList.toggle('active', selected);
        button.setAttribute('aria-pressed', String(selected));
        if (selected) button.setAttribute('aria-current', 'true');
        else button.removeAttribute('aria-current');
      });
    }
    explodeButton.hidden = curMode !== 'building';
    enterInteriorButton.hidden = curMode !== 'building';
    if (curMode !== 'building') syncExploded(false);
    tip.hidden = true;
    toolbarHints.hide();
    const nextSelectedFloor = dock.hidden ? null : floorButtons.querySelector<HTMLButtonElement>('button.active');
    if (nextSelectedFloor !== selectedFloor) {
      selectedFloor = nextSelectedFloor;
      revealSelectedFloor();
    }
    floorIndicator.sync();
    syncSceneBounds();
  };

  const hud: Hud = {
    setRoom(id) {
      roomSelect.value = id;
      roomExitButton.hidden = !id;
    },
    setRoomInfo(info) {
      if (!info) {
        roomPanel.hidden = true;
        roomDeviceList.replaceChildren();
        return;
      }
      roomPanel.hidden = false;
      roomPanelTitle.textContent = info.title;
      roomPanelMeta.textContent = `${info.kindLabel} · ${info.devices.length} 台设备`;
      const fragment = document.createDocumentFragment();
      if (!info.devices.length) {
        const empty = document.createElement('p');
        empty.className = 'empty-state';
        empty.textContent = '该房间暂无登记设备';
        fragment.append(empty);
      } else {
        for (const device of info.devices) {
          const btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'room-device-item';
          btn.dataset.assetId = device.id;
          btn.setAttribute('role', 'listitem');
          if (device.selected) {
            btn.classList.add('active');
            btn.setAttribute('aria-current', 'true');
          }
          const copy = document.createElement('span');
          copy.className = 'room-device-copy';
          const nameEl = document.createElement('strong');
          nameEl.textContent = device.name;
          const typeEl = document.createElement('span');
          typeEl.className = 'room-device-type';
          typeEl.textContent = `${device.typeLabel} · ${device.id}`;
          copy.append(nameEl, typeEl);
          const badge = document.createElement('span');
          badge.className = `room-device-status st-${device.status}`;
          badge.textContent = ROOM_DEVICE_STATUS[device.status];
          btn.append(copy, badge);
          fragment.append(btn);
        }
      }
      roomDeviceList.replaceChildren(fragment);
    },
    closeNav() { setNavOpen(false); },
    setBuildings(items) {
      bldItems = items.map((item) => ({ ...item }));
      bldList.replaceChildren();
      labelContainer.replaceChildren();
      mapLabels.clear();
      bldList.setAttribute('aria-busy', 'false');
      $('building-count').textContent = String(items.length);
      $('floor-count').textContent = String(items.reduce((sum, b) => sum + b.floors, 0));
      if (!items.length) {
        const empty = document.createElement('p');
        empty.className = 'empty-state';
        empty.textContent = '暂无楼栋数据';
        bldList.appendChild(empty);
      }
      items.forEach((b, index) => {
        const cfg = CAMPUS.buildings.find((entry) => entry.id === b.id);
        const kind = cfg?.kind;
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'bld-item';
        button.dataset.id = b.id;
        button.title = b.desc;
        button.style.setProperty('--item-index', String(index));
        button.setAttribute('aria-label', `${b.name}，${b.desc}，${b.floors}层`);
        button.innerHTML = `${kind ? buildingThumbnail(kind) : icon('perspective')}<span class="bld-copy"><span class="bld-name"><b class="bld-code">${escapeHtml(b.id)}</b><strong>${escapeHtml(shortName(b.name))}</strong></span><span class="bld-meta">${escapeHtml(kind ? KIND_LABEL[kind] : b.desc)}<span>${escapeHtml(b.floors)} 层</span></span></span><span class="bld-chevron">${icon('chevron')}</span>`;
        button.addEventListener('click', () => {
          setNavOpen(false);
          cb.onBuilding(b.id);
          if (narrow) crumb.querySelector<HTMLButtonElement>('[data-l="bld"]')?.focus({ preventScroll: true });
        });
        bldList.appendChild(button);

        const label = document.createElement('button');
        label.type = 'button';
        label.className = 'map-label';
        label.dataset.mapBuilding = b.id;
        label.hidden = true; // Roof coordinates arrive from the renderer, never guessed by the UI.
        label.setAttribute('aria-label', `进入 ${b.name}`);
        label.innerHTML = `<span class="map-primary"><b class="map-code">${escapeHtml(b.id)}</b><span>${escapeHtml(shortName(b.name))}</span></span><span class="map-meta">${escapeHtml(b.floors)} 层</span><span class="target-frame" aria-hidden="true"><i></i><i></i><i></i><i></i></span>`;
        label.addEventListener('click', () => cb.onBuilding(b.id));
        labelContainer.appendChild(label);
        mapLabels.set(b.id, { button: label, projectedVisible: false, lastX: NaN, lastY: NaN });
      });
      renderContext();
    },
    setContext(mode, buildingId, floorIdx, rooms) {
      curMode = mode;
      curBld = mode === 'campus' ? undefined : buildingId;
      curFloor = mode === 'floor' ? floorIdx : undefined;
      curRooms = mode === 'floor' ? rooms : undefined;
      renderContext();
    },
    showDetail(el) {
      toolbarHints.hide();
      detail.replaceChildren(el);
      detail.hidden = false;
      root.classList.add('has-detail', 'detail-open');
      animateEntry(el, 'workbench:detail');
    },
    hideDetail() {
      const hadFocus = detail.contains(document.activeElement);
      detail.hidden = true;
      detail.replaceChildren();
      root.classList.remove('has-detail', 'detail-open');
      if (hadFocus) {
        const target = floorButtons.querySelector<HTMLButtonElement>('.active') ?? crumb.querySelector<HTMLButtonElement>('[data-l="bld"]') ?? crumb.querySelector<HTMLButtonElement>('[data-l="home"]');
        target?.focus({ preventScroll: true });
      }
    },
    tooltip(html, x, y) {
      if (!html || navOpen) {
        tip.hidden = true;
        return;
      }
      tip.replaceChildren(tooltipContent(html));
      tip.hidden = false;
      tip.style.left = `${Math.max(12, Math.min((x ?? 0) + 14, window.innerWidth - tip.offsetWidth - 12))}px`;
      tip.style.top = `${Math.max(12, Math.min((y ?? 0) + 14, window.innerHeight - tip.offsetHeight - 12))}px`;
    },
    alarm(on) {
      banner.hidden = !on;
      root.classList.toggle('alarm-active', on);
      alarmButton.classList.toggle('on', on && sourceIsMock);
      alarmButton.setAttribute('aria-pressed', String(on && sourceIsMock));
      $('alarm-button-label').textContent = on && sourceIsMock ? '结束演练' : '消防演练';
      banner.querySelector('strong')!.textContent = sourceIsMock ? '消防演练进行中' : '远端报警上报';
      syncSceneBounds();
    },
    pushLog(text, target) {
      const before = capturePositions(ticker);
      ticker.querySelector('.empty-state')?.remove();
      const row = document.createElement('div');
      row.className = 'log-row';
      if (target && cb.onLogTarget) {
        logTargets.set(row, target);
        row.classList.add('is-clickable');
        row.tabIndex = 0;
        row.setAttribute('role', 'button');
        row.title = '点击定位到对应设备或房间';
      }
      const now = new Date();
      const time = document.createElement('time');
      time.dateTime = now.toISOString();
      time.textContent = [now.getHours(), now.getMinutes(), now.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
      const message = document.createElement('span');
      message.className = 'log-text';
      message.textContent = text;
      row.append(time, message);
      ticker.prepend(row);
      while (ticker.children.length > 3) ticker.lastElementChild?.remove();
      animateListInsert(ticker, row, before);
    },
    setClock(text) {
      syncClock(text);
    },
    setSource(label, health) {
      sourceIsMock = health ? health.kind === 'mock' : label === '模拟数据';
      const status = health ? ({ idle: '未连接', connecting: '连接中', connected: '已连接', degraded: '连接中断', stopped: '已停止' })[health.status] : '';
      const sourceLabel = $('src-label');
      sourceLabel.textContent = sourceIsMock && health?.status === 'connected' ? label : [label, status].filter(Boolean).join(' · ');
      sourceLabel.parentElement!.title = [`当前数据源：${label}`, status, health?.error].filter(Boolean).join(' · ');
      alarmButton.disabled = !sourceIsMock || Boolean(health && health.status !== 'connected');
      alarmButton.title = sourceIsMock ? '仅触发本地模拟演练' : '远端演练未启用：需要明确的设备联动与权限契约';
      $('alarm-description').textContent = sourceIsMock
        ? '本地模拟：疏散指示与报警按钮进入报警态，电梯返回 1F。可手动结束演练。'
        : '远端上报，用途未标明；不代表本地演练，设备状态以回传为准。';
    },
    setFps(n) {
      $('fps').textContent = `${Number.isFinite(n) ? Math.max(0, Math.round(n)) : '—'} FPS`;
    },
    setStats(items) {
      const snapshot = JSON.stringify(items);
      if (snapshot === statsSnapshot) return;
      statsSnapshot = snapshot;
      const stats = assetStatsEl;
      const existing = new Map([...stats.querySelectorAll<HTMLElement>('.stat')].map(row => [row.dataset.label, row]));
      const rows: HTMLElement[] = [];
      const updates: [HTMLElement, string][] = [];
      stats.setAttribute('aria-busy', 'false');
      if (!items.length) {
        const empty = document.createElement('div');
        empty.className = 'empty-state';
        empty.textContent = '暂无资产统计';
        stats.replaceChildren(empty);
        return;
      }
      const interactive = Boolean(cb.onStatClick);
      for (const item of items) {
        const row = existing.get(item.label) ?? document.createElement('div');
        row.className = interactive ? 'stat is-interactive' : 'stat';
        row.dataset.label = item.label;
        if (interactive) {
          row.tabIndex = 0;
          row.setAttribute('role', 'button');
          row.title = /⚠|告警|报警/.test(item.value) ? `点击定位首个异常${item.label}` : `点击检索${item.label}`;
        }
        const label = row.querySelector('dt') ?? document.createElement('dt');
        const value = row.querySelector('dd') ?? document.createElement('dd');
        label.textContent = item.label;
        row.classList.toggle('has-warning', /⚠|告警|报警/.test(item.value));
        if (!label.isConnected) row.append(label, value);
        rows.push(row);
        updates.push([value, item.value]);
      }
      stats.replaceChildren(...rows);
      for (const [value, text] of updates) setRollingText(value, text);
    },
    positionBuildingLabel(id, x, y, visible) {
      const label = mapLabels.get(id);
      if (!label) return;
      const nextVisible = visible && Number.isFinite(x) && Number.isFinite(y);
      label.projectedVisible = nextVisible;
      const hidden = curMode === 'floor' || !nextVisible;
      if (label.button.hidden !== hidden) label.button.hidden = hidden;
      if (nextVisible) {
        const qx = Math.round(x * 2) / 2;
        const qy = Math.round(y * 2) / 2;
        if (qx !== label.lastX || qy !== label.lastY) {
          label.lastX = qx;
          label.lastY = qy;
          label.button.style.setProperty('--lx', `${qx}px`);
          label.button.style.setProperty('--ly', `${qy}px`);
        }
      }
    },
    setView(view) {
      syncView(view);
    },
    setExploded(on) {
      syncExploded(on);
    },
    setHeatmap(mode) {
      currentHeatmap = mode;
      if (mode === 'off') heatmapOpen = false;
      syncHeatmapUi();
    },
    setAlarmBeacons(beacons) {
      const ids = new Set(beacons.map(b => b.id));
      for (const [id, node] of beaconNodes) {
        if (!ids.has(id)) { node.remove(); beaconNodes.delete(id); }
      }
      if (!beacons.length) {
        beaconSignature = '';
        return;
      }
      const sig = beacons.map(b => `${b.id}:${b.count}:${b.severity}:${Math.round(b.x)}:${Math.round(b.y)}`).join('|');
      if (sig === beaconSignature) return;
      beaconSignature = sig;
      for (const b of beacons) {
        let btn = beaconNodes.get(b.id);
        if (!btn) {
          btn = document.createElement('button');
          btn.type = 'button';
          btn.className = 'alarm-beacon';
          btn.innerHTML = `<span class="beacon-pulse" aria-hidden="true"></span><span class="beacon-core">${icon('warning')}</span><span class="beacon-text"></span>`;
          alarmBeaconsEl.appendChild(btn);
          beaconNodes.set(b.id, btn);
        }
        btn.dataset.assetId = b.assetId;
        btn.classList.toggle('is-alarm', b.severity === 'alarm');
        btn.classList.toggle('is-warning', b.severity === 'warning');
        btn.title = `${b.label}（${b.count} 项异常）· 点击飞向定位`;
        btn.setAttribute('aria-label', `${b.label} ${b.count} 项异常，点击定位`);
        const textEl = btn.querySelector<HTMLElement>('.beacon-text')!;
        const labelText = b.count > 1 ? `${b.label} · ${b.count}` : b.label;
        if (textEl.textContent !== labelText) textEl.textContent = labelText;
        btn.style.setProperty('--bx', `${Math.round(b.x * 2) / 2}px`);
        btn.style.setProperty('--by', `${Math.round(b.y * 2) / 2}px`);
      }
    },
    setTimelineOpen(open) {
      timelineOpen = open;
      timelineBar.hidden = !open;
      timelineButton.classList.toggle('active', open);
      timelineButton.setAttribute('aria-pressed', String(open));
    },
    setTimeline(state) {
      timelinePlaying = state.playing;
      const max = Math.max(0, state.count - 1);
      if (timelineSlider.max !== String(max)) timelineSlider.max = String(max);
      if (timelineSlider.value !== String(state.cursor)) timelineSlider.value = String(state.cursor);
      timelinePlayBtn.innerHTML = icon(state.playing ? 'pause' : 'play');
      timelinePlayBtn.setAttribute('aria-label', state.playing ? '暂停回放' : '播放回放');
      const d = new Date(state.currentTsMs);
      timelineTime.textContent = [d.getHours(), d.getMinutes(), d.getSeconds()].map(n => String(n).padStart(2, '0')).join(':');
      timelineBadge.textContent = state.replaying ? '回放' : '实时';
      timelineBadge.classList.toggle('is-replay', state.replaying);
      timelineLiveBtn.hidden = !state.replaying;
      if (timelineOpen) {
        const frag = document.createDocumentFragment();
        const denom = Math.max(1, max);
        for (const idx of state.alarmIndices) {
          const mark = document.createElement('span');
          mark.className = 'timeline-marker';
          mark.style.left = `${(idx / denom) * 100}%`;
          frag.appendChild(mark);
        }
        timelineMarkers.replaceChildren(frag);
      }
    }
  };

  setNavOpen(false);
  syncView('perspective');
  syncExploded(false);
  syncClock(fmtHour(Number(slider.value)), Number(slider.value));
  renderContext();
  return hud;
}
