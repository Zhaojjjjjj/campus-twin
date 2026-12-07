/** Architectural workbench: spatial navigation, projected labels, scene tools and device details. */
import { CAMPUS } from '../config/campus';
import { floorLabel, type SourceHealth } from '../data/types';
import type { SessionEvent } from '../data/events';
import { escapeHtml, tooltipContent } from './html';
import { brandMark, buildingThumbnail, icon, type BuildingKind } from './icons';
import { FLOOR_PROGRAMS, createInteriorPlan } from '../world/interior-plan';
import { animateEntry, animateListInsert, capturePositions, createSelectionIndicator, installWarmTooltips, setRollingText } from './motion';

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
  onWorkspace?(section: 'search' | 'bookmarks' | 'events'): void;
}

export interface HudBldItem {
  id: string;
  name: string;
  desc: string;
  floors: number;
}

export interface Hud {
  setBuildings(items: HudBldItem[]): void;
  setContext(mode: 'campus' | 'building' | 'floor', buildingId?: string, floorIdx?: number): void;
  showDetail(el: HTMLElement): void;
  hideDetail(): void;
  tooltip(html: string | null, x?: number, y?: number): void;
  alarm(on: boolean): void;
  pushLog(text: string): void;
  updateEvent(record: SessionEvent, insert: boolean): void;
  setClock(text: string): void;
  setSource(label: string, health?: SourceHealth): void;
  setFps(n: number): void;
  setStats(items: { label: string; value: string }[]): void;
  positionBuildingLabel(id: string, x: number, y: number, visible: boolean): void;
  setView(view: 'perspective' | 'top'): void;
  setExploded(on: boolean): void;
  setRoom(id: string): void;
  notice(text?: string): void;
  prepareWorkspace(): HTMLElement | undefined;
  setEventSummary(active: number, unread: number): void;
}

type Mode = 'campus' | 'building' | 'floor';
interface MapLabel { button: HTMLButtonElement; projectedVisible: boolean }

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
        <button type="button" id="btn-alarm" class="btn drill-button" aria-pressed="false">${icon('shield')}<span id="alarm-button-label">消防演练</span></button>
      </div>
    </header>

    <button type="button" class="nav-backdrop" id="nav-backdrop" aria-label="收起空间导航" tabindex="-1" hidden></button>
    <aside class="space-nav panel left" id="space-nav" aria-label="空间导航">
      <div class="nav-head"><h2>空间导航</h2><button type="button" class="icon-btn nav-close-button" id="btn-nav-close" aria-label="关闭空间导航" hidden>${icon('close')}</button></div>
      <div class="campus-summary" aria-label="园区模型规模"><span><b id="building-count">${CAMPUS.buildings.length}</b> 栋建筑</span><span><b id="floor-count">${CAMPUS.buildings.reduce((sum, b) => sum + b.floors, 0)}</b> 层</span><span><b>${areaHa}</b> ha</span></div>
      <div class="workspace-entry" role="group" aria-label="工作台工具"${cb.onWorkspace ? '' : ' hidden'}>
        <button type="button" class="workspace-launch" id="btn-search" aria-label="搜索设备" aria-haspopup="dialog" aria-controls="workspace-dialog">${icon('pin')}<span>搜索设备</span><kbd>/</kbd></button>
        <div class="workspace-entry-secondary"><button type="button" id="btn-bookmarks" aria-haspopup="dialog" aria-controls="workspace-dialog">收藏与分享</button><button type="button" id="btn-events" aria-haspopup="dialog" aria-controls="workspace-dialog">会话事件 <span id="event-count" aria-label="活动告警数量">0</span></button></div>
      </div>
      <section class="building-section" aria-labelledby="building-section-title">
        <h3 class="section-title" id="building-section-title">园区建筑</h3>
        <div id="bld-list" class="building-list" aria-busy="true"><p class="empty-state" role="status">正在读取楼栋…</p></div>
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
    <div class="scene-top">
      <section class="scene-heading" aria-label="当前空间">
        <nav class="crumb" id="crumb" aria-label="空间路径"></nav>
        <h1 id="scene-title">${escapeHtml(CAMPUS.name)}</h1>
        <p class="scene-subtitle" id="scene-subtitle"></p>
        <div class="banner" id="alarm-banner" role="status" hidden>${icon('warning')}<div><strong>消防演练进行中</strong><p id="alarm-description">本地模拟：疏散指示与报警按钮进入报警态，电梯返回 1F。可手动结束演练。</p></div></div>
        <label class="room-view" id="room-view" for="room-select" hidden><span>室内近景</span><select id="room-select" aria-label="房间近景"><option value="">楼层总览</option></select></label>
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
    <div class="time-ctl scene-time" aria-label="场景时间设置">
      <div class="time-readout"><label for="time-slider">场景时间</label><output id="time-val" for="time-slider">10:00</output><span id="hud-clock" class="sr-only">10:00</span></div>
      <input id="time-slider" aria-label="场景时间" aria-valuetext="10:00" type="range" min="0" max="24" step="0.1" value="10" />
      <div class="time-presets"><button type="button" id="btn-day" class="preset-button active" aria-label="日间" aria-pressed="true">${icon('sun')}<span>日间</span></button><button type="button" id="btn-night" class="preset-button" aria-label="夜景" aria-pressed="false">${icon('moon')}<span>夜景</span></button></div>
    </div>
    <div class="navigation-notice" id="navigation-notice" role="status" hidden><span></span><button type="button" class="icon-btn" aria-label="关闭空间提示">${icon('close')}</button></div>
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
  roomSelect.addEventListener('change', () => cb.onRoom?.(roomSelect.value));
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
    // Only the temporary navigation backdrop covers the canvas.
    for (const el of root.querySelectorAll<HTMLElement>('.scene-top, .map-labels, .detail, .floor-dock, .scene-time')) el.inert = navOpen;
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
    const roomKey = `${curBld}:${curFloor}`;
    if (roomSelect.dataset.floor !== roomKey) {
      roomSelect.dataset.floor = roomKey;
      roomSelect.replaceChildren(new Option('楼层总览', ''));
      if (cfg && curFloor !== undefined) {
        for (const room of createInteriorPlan(cfg, curFloor).rooms) roomSelect.add(new Option(room.title, room.id));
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

  $('btn-search').addEventListener('click', () => cb.onWorkspace?.('search'));
  $('btn-bookmarks').addEventListener('click', () => cb.onWorkspace?.('bookmarks'));
  $('btn-events').addEventListener('click', () => cb.onWorkspace?.('events'));
  $('navigation-notice').querySelector('button')!.addEventListener('click', () => { $('navigation-notice').hidden = true; });
  const writeLog = (row: HTMLElement, text: string, timestamp: number): void => {
    const now = new Date(timestamp);
    const time = row.querySelector('time')!;
    time.dateTime = now.toISOString();
    time.textContent = [now.getHours(), now.getMinutes(), now.getSeconds()].map(n => String(n).padStart(2, '0')).join(':');
    row.querySelector('.log-text')!.textContent = text;
  };
  const appendLog = (text: string, timestamp = Date.now(), eventId?: string): HTMLElement => {
    const before = capturePositions(ticker);
    ticker.querySelector('.empty-state')?.remove();
    const row = document.createElement('div');
    row.className = 'log-row';
    if (eventId) row.dataset.eventId = eventId;
    const message = document.createElement('span');
    message.className = 'log-text';
    row.append(document.createElement('time'), message);
    writeLog(row, text, timestamp);
    ticker.prepend(row);
    while (ticker.children.length > 3) ticker.lastElementChild?.remove();
    animateListInsert(ticker, row, before);
    return row;
  };
  const hud: Hud = {
    prepareWorkspace() {
      toolbarHints.hide();
      tip.hidden = true;
      setNavOpen(false);
      return narrow ? navOpenButton : undefined;
    },
    setEventSummary(active, unread) {
      $('event-count').textContent = String(active);
      $('btn-events').setAttribute('aria-label', `会话事件，${active}项活动，${unread}项未读`);
    },
    notice(text) {
      const notice = $('navigation-notice');
      notice.querySelector('span')!.textContent = text ?? '';
      notice.hidden = !text;
    },
    setRoom(id) { roomSelect.value = id; },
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
        mapLabels.set(b.id, { button: label, projectedVisible: false });
      });
      renderContext();
    },
    setContext(mode, buildingId, floorIdx) {
      curMode = mode;
      curBld = mode === 'campus' ? undefined : buildingId;
      curFloor = mode === 'floor' ? floorIdx : undefined;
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
    pushLog(text) { appendLog(text); },
    updateEvent(record, insert) {
      let row = [...ticker.querySelectorAll<HTMLElement>('.log-row')].find(item => item.dataset.eventId === record.id);
      if (row) writeLog(row, record.title, record.updatedAtMs);
      else if (insert) row = appendLog(record.title, record.updatedAtMs, record.id);
      if (row) {
        row.dataset.read = String(record.read);
        row.dataset.active = String(record.active);
      }
    },
    setClock(text) {
      syncClock(text);
    },
    setSource(label, health) {
      sourceIsMock = health ? health.kind === 'mock' : label === '模拟数据';
      const status = health ? ({ idle: '未连接', connecting: '连接中', connected: '已连接', degraded: '来源异常', stopped: '已停止' })[health.status] : '';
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
      const stats = $('asset-stats');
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
      for (const item of items) {
        const row = existing.get(item.label) ?? document.createElement('div');
        row.className = 'stat';
        row.dataset.label = item.label;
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
      label.projectedVisible = visible && Number.isFinite(x) && Number.isFinite(y);
      if (label.projectedVisible) {
        label.button.style.left = `${x.toFixed(1)}px`;
        label.button.style.top = `${y.toFixed(1)}px`;
      }
      label.button.hidden = curMode === 'floor' || !label.projectedVisible;
    },
    setView(view) {
      syncView(view);
    },
    setExploded(on) {
      syncExploded(on);
    }
  };

  setNavOpen(false);
  syncView('perspective');
  syncExploded(false);
  syncClock(fmtHour(Number(slider.value)), Number(slider.value));
  renderContext();
  return hud;
}
