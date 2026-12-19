/** 房间与资产快速检索面板：支持 / 与 Cmd/Ctrl+K，筛选异常/房间/设备，键盘上下选择与焦点恢复。 */
import { ASSET_TYPE_NAME, floorLabel, type AssetInfo, type AssetState, type AssetType } from '../data/types';
import { icon, type IconName } from './icons';

export type SearchFilter = 'all' | 'abnormal' | 'room' | 'asset';

export interface SearchRoomItem {
  id: string;
  title: string;
  kind: string;
  buildingId: string;
  buildingName: string;
  floorIdx: number;
}

export interface SearchAssetItem {
  info: AssetInfo;
  status: AssetState['status'] | 'unknown';
}

export interface SearchProvider {
  getRooms(): SearchRoomItem[];
  getAssets(): SearchAssetItem[];
}

export interface SearchCallbacks {
  onSelectRoom(room: SearchRoomItem): void;
  onSelectAsset(asset: AssetInfo): void;
  onOpenChange?(open: boolean): void;
}

export interface SearchOverlay {
  readonly isOpen: boolean;
  open(options?: { query?: string; filter?: SearchFilter }): void;
  close(restoreFocus?: boolean): void;
  toggle(): void;
  dispose(): void;
}

const MAX_RESULTS = 40;

const ASSET_ICON: Record<AssetType, IconName> = {
  desk: 'desk', light: 'light', fireExtinguisher: 'extinguisher', smokeDetector: 'smoke',
  hydrant: 'hydrant', alarmPoint: 'alarm', exitSign: 'exit', door: 'door',
  elevator: 'elevator', cctv: 'cctv', sensor: 'sensor'
};

const STATUS_BADGE: Partial<Record<AssetState['status'], { label: string; cls: string }>> = {
  alarm: { label: '报警', cls: 'is-alarm' },
  warning: { label: '告警', cls: 'is-warning' },
  offline: { label: '离线', cls: 'is-offline' }
};

type SearchMatch =
  | { kind: 'room'; rank: number; room: SearchRoomItem }
  | { kind: 'asset'; rank: number; asset: SearchAssetItem };

const isAbnormal = (status: AssetState['status']): boolean =>
  status === 'alarm' || status === 'warning' || status === 'offline';

function matchTokens(haystack: string, tokens: string[]): boolean {
  for (const token of tokens) {
    if (!haystack.includes(token)) return false;
  }
  return true;
}

function rankText(id: string, name: string, query: string): number {
  if (!query) return 50;
  const lowId = id.toLowerCase();
  const lowName = name.toLowerCase();
  if (lowId === query || lowName === query) return 0;
  if (lowId.startsWith(query) || lowName.startsWith(query)) return 10;
  if (lowId.includes(query)) return 20;
  if (lowName.includes(query)) return 30;
  return 40;
}

export function createSearchOverlay(
  root: HTMLElement,
  provider: SearchProvider,
  callbacks: SearchCallbacks
): SearchOverlay {
  const backdrop = document.createElement('button');
  backdrop.type = 'button';
  backdrop.id = 'search-backdrop';
  backdrop.className = 'search-backdrop';
  backdrop.setAttribute('aria-label', '关闭检索面板');
  backdrop.tabIndex = -1;
  backdrop.hidden = true;

  const panel = document.createElement('section');
  panel.id = 'search-panel';
  panel.className = 'panel search-panel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-modal', 'true');
  panel.setAttribute('aria-label', '检索房间与设备');
  panel.hidden = true;
  panel.innerHTML = `
    <div class="search-head">
      <span class="search-head-icon">${icon('search')}</span>
      <input id="search-input" class="search-input" type="search" placeholder="搜索房间、设备名称或编号…" aria-label="搜索房间、设备名称或编号" autocomplete="off" spellcheck="false" />
      <button type="button" id="btn-search-close" class="icon-btn search-close" aria-label="关闭检索" title="关闭 (Esc)">${icon('close')}</button>
    </div>
    <div class="search-toolbar">
      <div class="search-filters" role="group" aria-label="结果筛选">
        <button type="button" class="search-chip active" data-filter="all" aria-pressed="true">全部</button>
        <button type="button" class="search-chip" data-filter="abnormal" aria-pressed="false">异常</button>
        <button type="button" class="search-chip" data-filter="room" aria-pressed="false">房间</button>
        <button type="button" class="search-chip" data-filter="asset" aria-pressed="false">设备</button>
      </div>
      <p id="search-count" class="search-count" role="status" aria-live="polite"></p>
    </div>
    <div id="search-results" class="search-results" role="listbox" aria-label="检索结果"></div>
    <div class="search-foot"><span>↑↓ 选择</span><span>Enter 跳转</span><span>Esc 关闭</span></div>
  `;

  root.append(backdrop, panel);

  const input = panel.querySelector<HTMLInputElement>('#search-input')!;
  const closeButton = panel.querySelector<HTMLButtonElement>('#btn-search-close')!;
  const filtersEl = panel.querySelector<HTMLElement>('.search-filters')!;
  const countEl = panel.querySelector<HTMLElement>('#search-count')!;
  const resultsEl = panel.querySelector<HTMLElement>('#search-results')!;

  let open = false;
  let filter: SearchFilter = 'all';
  let activeIndex = -1;
  let matches: SearchMatch[] = [];
  let returnFocus: HTMLElement | null = null;

  const syncFilterButtons = (): void => {
    filtersEl.querySelectorAll<HTMLButtonElement>('.search-chip').forEach(btn => {
      const selected = btn.dataset.filter === filter;
      btn.classList.toggle('active', selected);
      btn.setAttribute('aria-pressed', String(selected));
    });
  };

  const setActiveIndex = (next: number, scroll = true): void => {
    const rows = resultsEl.querySelectorAll<HTMLButtonElement>('.search-item');
    if (!rows.length) {
      activeIndex = -1;
      input.removeAttribute('aria-activedescendant');
      return;
    }
    activeIndex = ((next % rows.length) + rows.length) % rows.length;
    rows.forEach((row, index) => {
      const active = index === activeIndex;
      row.classList.toggle('is-active', active);
      row.setAttribute('aria-selected', String(active));
    });
    const activeRow = rows[activeIndex];
    if (activeRow) {
      input.setAttribute('aria-activedescendant', activeRow.id);
      if (scroll) activeRow.scrollIntoView({ block: 'nearest' });
    }
  };

  const renderResults = (): void => {
    const rawQuery = input.value.trim();
    const query = rawQuery.toLowerCase();
    const tokens = query ? query.split(/\s+/).filter(Boolean) : [];
    const collected: SearchMatch[] = [];

    if (filter === 'all' || filter === 'room') {
      for (const room of provider.getRooms()) {
        const floor = floorLabel(room.floorIdx);
        const haystack = `${room.id} ${room.title} ${room.buildingId} ${room.buildingName} ${floor} 房间`.toLowerCase();
        if (!tokens.length || matchTokens(haystack, tokens)) {
          collected.push({ kind: 'room', rank: rankText(room.id, room.title, query) + 2, room });
        }
      }
    }

    if (filter !== 'room') {
      for (const asset of provider.getAssets()) {
        if (filter === 'abnormal' && !isAbnormal(asset.status)) continue;
        const { info, status } = asset;
        const typeName = ASSET_TYPE_NAME[info.type] ?? info.type;
        const floor = floorLabel(info.floorIdx);
        const statusWord = STATUS_BADGE[status]?.label ?? '';
        const haystack = `${info.id} ${info.name} ${info.buildingId} ${info.buildingName} ${floor} ${info.roomName ?? ''} ${typeName} ${statusWord}`.toLowerCase();
        if (!tokens.length || matchTokens(haystack, tokens)) {
          const severityBonus = status === 'alarm' ? -25 : status === 'warning' ? -20 : status === 'offline' ? -10 : 0;
          collected.push({
            kind: 'asset',
            rank: rankText(info.id, info.name, query) + severityBonus,
            asset
          });
        }
      }
    }

    collected.sort((a, b) => {
      if (a.rank !== b.rank) return a.rank - b.rank;
      const aId = a.kind === 'room' ? a.room.id : a.asset.info.id;
      const bId = b.kind === 'room' ? b.room.id : b.asset.info.id;
      return aId.localeCompare(bId, 'zh-CN');
    });

    const total = collected.length;
    matches = collected.slice(0, MAX_RESULTS);
    resultsEl.replaceChildren();

    if (!total) {
      countEl.textContent = filter === 'abnormal' && !rawQuery ? '当前无异常设备' : '未找到匹配项';
      const empty = document.createElement('p');
      empty.className = 'empty-state search-empty';
      empty.textContent = filter === 'abnormal' && !rawQuery
        ? '所有已同步设备当前运行正常。'
        : '尝试输入楼栋（A/B/C/D）、楼层（3F）、房间名或设备编号。';
      resultsEl.append(empty);
      setActiveIndex(-1, false);
      return;
    }

    countEl.textContent = total > MAX_RESULTS
      ? `显示前 ${MAX_RESULTS} / 共 ${total.toLocaleString()} 项`
      : `共 ${total.toLocaleString()} 项`;

    const fragment = document.createDocumentFragment();
    matches.forEach((match, index) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.id = `search-opt-${index}`;
      btn.className = 'search-item';
      btn.setAttribute('role', 'option');
      btn.setAttribute('aria-selected', 'false');
      btn.dataset.index = String(index);

      const iconWrap = document.createElement('span');
      iconWrap.className = 'search-item-icon';

      const copy = document.createElement('span');
      copy.className = 'search-item-copy';

      const titleRow = document.createElement('span');
      titleRow.className = 'search-item-title';

      const nameEl = document.createElement('strong');
      const metaEl = document.createElement('span');
      metaEl.className = 'search-item-meta';

      if (match.kind === 'room') {
        const { room } = match;
        iconWrap.innerHTML = icon('pin');
        nameEl.textContent = room.title;
        const tag = document.createElement('span');
        tag.className = 'search-badge is-room';
        tag.textContent = '房间';
        titleRow.append(nameEl, tag);
        metaEl.textContent = `${room.buildingName} · ${floorLabel(room.floorIdx)} · ${room.id}`;
      } else {
        const { info, status } = match.asset;
        iconWrap.innerHTML = icon(ASSET_ICON[info.type] ?? 'sensor');
        nameEl.textContent = info.name;
        titleRow.append(nameEl);
        const badge = STATUS_BADGE[status];
        if (badge) {
          const tag = document.createElement('span');
          tag.className = `search-badge ${badge.cls}`;
          tag.textContent = badge.label;
          titleRow.append(tag);
        }
        const location = [info.buildingName, floorLabel(info.floorIdx), info.roomName].filter(Boolean).join(' · ');
        metaEl.textContent = `${ASSET_TYPE_NAME[info.type] ?? '设备'} · ${location} · ${info.id}`;
      }

      copy.append(titleRow, metaEl);
      btn.append(iconWrap, copy);
      fragment.append(btn);
    });
    resultsEl.append(fragment);
    setActiveIndex(0, false);
  };

  const activate = (index: number): void => {
    const target = matches[index];
    if (!target) return;
    close(false);
    if (target.kind === 'room') callbacks.onSelectRoom(target.room);
    else callbacks.onSelectAsset(target.asset.info);
  };

  const openPanel = (options?: { query?: string; filter?: SearchFilter }): void => {
    const wasOpen = open;
    if (!wasOpen) {
      returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
    if (options?.filter) filter = options.filter;
    if (options?.query !== undefined) input.value = options.query;
    open = true;
    backdrop.hidden = false;
    panel.hidden = false;
    root.classList.add('search-open');
    syncFilterButtons();
    renderResults();
    if (!wasOpen) callbacks.onOpenChange?.(true);
    input.focus({ preventScroll: true });
    input.select();
  };

  const close = (restoreFocus = true): void => {
    if (!open) return;
    open = false;
    backdrop.hidden = true;
    panel.hidden = true;
    root.classList.remove('search-open');
    callbacks.onOpenChange?.(false);
    if (restoreFocus && returnFocus?.isConnected && !returnFocus.closest('[hidden]')) {
      returnFocus.focus({ preventScroll: true });
    }
    returnFocus = null;
  };

  const onBackdropClick = () => close(true);
  const onCloseClick = () => close(true);
  const onInput = () => renderResults();
  const onFilterClick = (event: Event) => {
    const btn = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('.search-chip') : null;
    const next = btn?.dataset.filter as SearchFilter | undefined;
    if (!next || next === filter) return;
    filter = next;
    syncFilterButtons();
    renderResults();
    input.focus({ preventScroll: true });
  };
  const onResultClick = (event: Event) => {
    const btn = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('.search-item') : null;
    if (!btn) return;
    activate(Number(btn.dataset.index));
  };
  const onPanelKeydown = (event: KeyboardEvent) => {
    if (!open) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
      return;
    }
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setActiveIndex(activeIndex + 1);
      return;
    }
    if (event.key === 'ArrowUp') {
      event.preventDefault();
      setActiveIndex(activeIndex - 1);
      return;
    }
    if (event.key === 'Enter' && document.activeElement === input) {
      event.preventDefault();
      if (matches.length) activate(activeIndex >= 0 ? activeIndex : 0);
    }
  };

  backdrop.addEventListener('click', onBackdropClick);
  closeButton.addEventListener('click', onCloseClick);
  input.addEventListener('input', onInput);
  filtersEl.addEventListener('click', onFilterClick);
  resultsEl.addEventListener('click', onResultClick);
  panel.addEventListener('keydown', onPanelKeydown);

  return {
    get isOpen() { return open; },
    open: openPanel,
    close,
    toggle() { if (open) close(true); else openPanel(); },
    dispose() {
      backdrop.removeEventListener('click', onBackdropClick);
      closeButton.removeEventListener('click', onCloseClick);
      input.removeEventListener('input', onInput);
      filtersEl.removeEventListener('click', onFilterClick);
      resultsEl.removeEventListener('click', onResultClick);
      panel.removeEventListener('keydown', onPanelKeydown);
      backdrop.remove();
      panel.remove();
      root.classList.remove('search-open');
    }
  };
}
