import { mountAcceptance, type AcceptanceDraft } from './acceptance';
import { mountInspections, type InspectionSelection } from './inspections';
import { mountTrends } from './trends';
import { mountShiftSummary } from './shiftSummary';
import { watchOverdueIncidents } from './incidentReminder';
import { mountAssetRegistry } from './assetRegistry';
import { mountIncidentLedger, type IncidentView } from './incidentLedger';
import { mountMappingChecklist } from './mappingChecklist';
import type { AssetMappingConfig } from '../data/assetMapping';
import { createOrderPane } from './orders';
import { AssetSearch, type AssetSearchFilters } from '../data/search';
import type { ViewBookmark, ViewBookmarks } from '../data/bookmarks';
import type { SessionEvent, SessionEvents } from '../data/events';
import { ASSET_TYPE_NAME, floorLabel, type AssetFreshness, type AssetInfo, type AssetState, type SourceHealth } from '../data/types';
import { presentDataQuality, presentSourceHealth, presentStatus } from './dataQuality';
import { withSpatialHash, type SpatialViewV1 } from '../navigation';

export type WorkspaceSection = 'search' | 'bookmarks' | 'share' | 'events' | 'orders' | 'mapping' | 'incidents' | 'assets' | 'inspections' | 'trends' | 'shift' | 'acceptance';

export interface WorkspaceOptions {
  buildings: readonly { id: string; name: string; floors: number }[];
  assets: ReadonlyMap<string, AssetInfo>;
  getState(id: string): AssetState | undefined;
  getFreshness(id: string): AssetFreshness;
  getHealth(): SourceHealth;
  getSourceLabel(): string;
  onState(cb: (id: string) => void): () => void;
  onFreshness(cb: (id: string, freshness: AssetFreshness) => void): () => void;
  onHealth(cb: (health: SourceHealth) => void): () => void;
  simulateSensor(): void;
  mapping?: AssetMappingConfig;
  bookmarks: ViewBookmarks;
  events: SessionEvents;
  getView(): SpatialViewV1;
  locateAsset(id: string): boolean;
  locateIfc?(building: string, globalId: string): boolean;
  applyView(view: SpatialViewV1): void;
  /** Close mobile navigation/tooltips and return a visible focus-restoration target. */
  beforeOpen(): HTMLElement | undefined;
  onOriginChange(): void;
}

type ResultSection = 'search' | 'events' | 'orders' | 'incidents' | 'inspections' | 'acceptance';
interface ResultOrigin { section: ResultSection; resultId: string; assetId: string; scrollTop: number; incidentView?:IncidentView }

export interface Workspace {
  open(section: WorkspaceSection, opener?: HTMLElement, component?: {building:string; globalId:string}): void;
  openTrend(assetId:string, opener?:HTMLElement):void;
  getReturnSection(assetId: string): ResultSection | undefined;
  returnToResults(assetId: string, opener?: HTMLElement): void;
  clearOrigin(): void;
  destroy(): void;
}

const KIND: Record<SessionEvent['kind'], string> = {
  incident: '设备状态', log: '会话记录', drill: '演练记录', test: '自检记录', 'source-alarm': '来源上报'
};
const PAGE_SIZE = 50;

type EventFilter = 'active' | 'all' | 'unread';
interface SearchRow { node: HTMLLIElement; status: HTMLSpanElement; quality: HTMLElement; qualitySummary: HTMLElement; timeLabel: HTMLElement; time: HTMLTimeElement }
interface BookmarkRow { node: HTMLLIElement; name: HTMLElement; summary: HTMLElement; remove: HTMLButtonElement }
interface EventRow {
  node: HTMLLIElement; title: HTMLElement; message: HTMLElement; meta: HTMLElement;
  status: HTMLElement; quality: HTMLElement; qualitySummary: HTMLElement; qualityTimeLabel: HTMLElement; qualityTime: HTMLTimeElement;
  readState: HTMLElement; time: HTMLTimeElement;
  locate: HTMLButtonElement; read: HTMLButtonElement;
}

function element<K extends keyof HTMLElementTagNameMap>(tag: K, className: string, text?: string): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function setText(node: HTMLElement, text: string): void {
  if (node.textContent !== text) node.textContent = text;
}

function visible(node: HTMLElement | undefined | null): node is HTMLElement {
  if (!node?.isConnected || node.closest('[hidden], [inert]') || node.matches(':disabled') || !node.getClientRects().length) return false;
  const visibility = getComputedStyle(node).visibility;
  return visibility !== 'hidden' && visibility !== 'collapse';
}

/** Do not detach unchanged rows: a focused result must survive telemetry updates. */
function reconcile(list: HTMLElement, rows: readonly HTMLElement[]): void {
  const wanted = new Set(rows);
  const focused = list.contains(document.activeElement) ? document.activeElement as HTMLElement : undefined;
  for (const child of [...list.children]) if (!wanted.has(child as HTMLElement)) child.remove();
  let cursor = list.firstElementChild;
  for (const row of rows) {
    if (row === cursor) cursor = cursor.nextElementSibling;
    else list.insertBefore(row, cursor);
  }
  if (focused && list.contains(focused) && document.activeElement !== focused) focused.focus({ preventScroll: true });
}

/** A single lazy native modal; no device state is copied into the workspace. */
export function createWorkspace(root: HTMLElement, options: WorkspaceOptions): Workspace {
  const acceptanceDraft: AcceptanceDraft = {text:'', inspected:new Set()};
  let trendId = '';
  let requestedIfc: {building:string; globalId:string} | undefined;
  let inspectionSelection:InspectionSelection | undefined;
  const incidentView:IncidentView = {offset:0, filter:'all', id:''};
  let orders: ReturnType<typeof createOrderPane>;
  let stopOperations: (()=>void) | undefined;
  let dialog: HTMLDialogElement | undefined;
  let section: WorkspaceSection = 'search';
  let destroyed = false;
  let sessionOpen = false;
  let restoreTarget: HTMLElement | undefined;
  let originalOpener: HTMLElement | undefined;
  let generation = 0;
  let copyRequest = 0;
  let frame: number | undefined;
  let pendingRenderPane: WorkspaceSection | undefined;
  let pendingQualityAll = false;
  const pendingQualityIds = new Set<string>();
  const pendingStateIds = new Set<string>();
  let search: AssetSearch;
  let searchPage = 0;
  let eventPage = 0;
  let eventFilter: EventFilter = 'active';
  let rowSequence = 0;
  // One transient origin; query, filters and pages continue to belong to the existing panes.
  let origin: ResultOrigin | undefined;
  const disposers: (() => void)[] = [];
  const listeners = new AbortController();
  const searchRows = new Map<string, SearchRow>();
  const bookmarkRows = new Map<string, BookmarkRow>();
  const eventRows = new Map<string, EventRow>();
  const eventAssetRows = new Map<string, Set<EventRow>>();
  const visibleEvents = new Map<string, SessionEvent>();
  const $ = <T extends HTMLElement = HTMLElement>(selector: string): T => dialog!.querySelector<T>(selector)!;

  const presentQuality = (id: string) => presentDataQuality({
    state: options.getState(id), freshness: options.getFreshness(id), source: options.getHealth()
  });
  const qualitySummary = (quality: ReturnType<typeof presentQuality>, includeStatus: boolean): string =>
    [includeStatus ? `设备当前数据：${quality.statusLabel}` : '', quality.syncLabel, quality.freshnessLabel,
      quality.sourceLabel, quality.sourceError].filter(Boolean).join(' · ');
  const refreshSourceStatus = (): void => {
    if (!dialog) return;
    const health = options.getHealth();
    const status = presentSourceHealth(health).sourceLabel;
    setText($('#workspace-source-status'), `数据来源：${options.getSourceLabel()} · ${status}${health.error ? ` · ${health.error}` : ''}`);
  };
  const setQualityTime = (label: HTMLElement, time: HTMLTimeElement, timestamp: ReturnType<typeof presentQuality>['timestamp']): void => {
    setText(label, timestamp.label);
    setText(time, timestamp.clock ?? '');
    time.hidden = timestamp.datetime === undefined;
    if (timestamp.datetime) {
      time.dateTime = timestamp.datetime;
      time.title = timestamp.title ?? '';
    } else {
      time.removeAttribute('datetime');
      time.removeAttribute('title');
    }
  };
  const updateSearchQuality = (id: string, row = searchRows.get(id)): void => {
    if (!row) return;
    const quality = presentQuality(id);
    setText(row.qualitySummary, qualitySummary(quality, false));
    setQualityTime(row.timeLabel, row.time, quality.timestamp);
  };
  const updateSearchRowState = (id: string, row = searchRows.get(id)): void => {
    if (!row) return;
    const currentState = options.getState(id);
    const state = currentState?.status ?? 'unknown';
    if (row.status.dataset.status !== state) row.status.dataset.status = state;
    setText(row.status, presentStatus(currentState?.status));
    updateSearchQuality(id, row);
  };
  const updateEventQuality = (event: SessionEvent, row: EventRow): void => {
    const id = event.assetId;
    if (!id || !options.assets.has(id)) {
      row.quality.hidden = true;
      setText(row.qualitySummary, '');
      setText(row.qualityTimeLabel, '');
      setText(row.qualityTime, '');
      row.qualityTime.hidden = true;
      row.qualityTime.removeAttribute('datetime');
      row.qualityTime.removeAttribute('title');
      return;
    }
    row.quality.hidden = false;
    const quality = presentQuality(id);
    setText(row.qualitySummary, qualitySummary(quality, true));
    setQualityTime(row.qualityTimeLabel, row.qualityTime, quality.timestamp);
  };
  const refreshQualityForAsset = (id: string): void => {
    if (section === 'search') updateSearchQuality(id);
    else if (section === 'events') {
      for (const row of eventAssetRows.get(id) ?? []) {
        const event = visibleEvents.get(row.node.dataset.eventId ?? '');
        if (event) updateEventQuality(event, row);
      }
    }
  };
  const refreshAllVisibleQuality = (): void => {
    if (section === 'search') for (const [id, row] of searchRows) updateSearchQuality(id, row);
    else if (section === 'events') {
      for (const [eventId, row] of eventRows) {
        const event = visibleEvents.get(eventId);
        if (event) updateEventQuality(event, row);
      }
    }
  };

  const cancelFrame = (): void => {
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
    pendingRenderPane = undefined;
    pendingQualityAll = false;
    pendingQualityIds.clear();
    pendingStateIds.clear();
  };
  const queueFrame = (): void => {
    if (destroyed || !dialog?.open || frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      const pane = pendingRenderPane;
      const allQuality = pendingQualityAll;
      const qualityIds = [...pendingQualityIds];
      const stateIds = [...pendingStateIds];
      pendingRenderPane = undefined;
      pendingQualityAll = false;
      pendingQualityIds.clear();
      pendingStateIds.clear();
      if (destroyed || !dialog?.open) return;
      if (pane === section) render(pane);
      else {
        if (allQuality) refreshAllVisibleQuality();
        const stateIdSet = new Set(stateIds);
        for (const id of stateIds) updateSearchRowState(id);
        if (!allQuality) for (const id of qualityIds) if (!stateIdSet.has(id)) refreshQualityForAsset(id);
      }
    });
  };
  const restoreFocus = (): void => {
    const targets = [restoreTarget, originalOpener, root.querySelector<HTMLElement>('#btn-nav-open'),
      ...root.querySelectorAll<HTMLElement>('button[aria-controls="workspace-dialog"]')];
    targets.find(visible)?.focus({ preventScroll: true });
  };
  const close = (restore = true): void => {
    if (!dialog?.open) return;
    sessionOpen = false;
    stopOperations?.(); stopOperations=undefined;
    orders?.stopBackupWatch();
    generation++;
    cancelFrame();
    dialog.close();
    if (restore) restoreFocus();
  };
  const reportLocateFailure = (assetId: string): void => {
    const feedback = dialog?.querySelector<HTMLElement>('#workspace-return-feedback');
    if (!feedback) return;
    setText(feedback, `无法定位设备 ${assetId}，当前列表和结果上下文已保留。`);
    feedback.hidden = false;
  };
  const tryLocateAsset = (assetId: string): boolean => {
    if (options.locateAsset(assetId)) return true;
    reportLocateFailure(assetId);
    return false;
  };
  const navigate = (action: () => boolean | void, assetTarget = true): boolean => {
    if (action() === false) return false;
    close(!assetTarget);
    if (assetTarget) {
      const detailClose = root.querySelector<HTMLElement>('#detail .d-close');
      if (visible(detailClose)) detailClose.focus({ preventScroll: true });
      else restoreFocus();
    }
    return true;
  };
  const activateResult = (pane: ResultSection, resultId: string, assetId: string): void => {
    const list = $(pane === 'search' ? '#workspace-search-list' : '#workspace-event-list');
    const next: ResultOrigin = { section: pane, resultId, assetId, scrollTop: list.parentElement!.scrollTop };
    navigate(() => {
      if (!tryLocateAsset(assetId)) return false;
      // Locating may clear the previous selection/origin. Bind the newly activated result afterwards,
      // including same-asset activations, without remounting its inspector.
      origin = next;
      options.onOriginChange();
      return true;
    });
  };
  const schedule = (pane: WorkspaceSection): void => {
    if (destroyed || !dialog?.open || section !== pane) return;
    pendingRenderPane = pane;
    queueFrame();
  };
  const scheduleSearchState = (id: string): void => {
    if (destroyed || !dialog?.open || section !== 'search') return;
    if ($<HTMLSelectElement>('#workspace-status').value) {
      schedule('search');
      return;
    }
    if (!searchRows.has(id)) return;
    pendingStateIds.add(id);
    queueFrame();
  };

  const scheduleQuality = (id?: string): void => {
    if (destroyed || !dialog?.open || (section !== 'search' && section !== 'events')) return;
    if (id !== undefined) {
      const visibleRow = section === 'search' ? searchRows.has(id) : eventAssetRows.has(id);
      if (!visibleRow) return;
      pendingQualityIds.add(id);
    } else pendingQualityAll = true;
    queueFrame();
  };

  const viewSummary = (view: SpatialViewV1): string => {
    const building = options.buildings.find(item => item.id === view.buildingId);
    const location = view.level === 'campus' ? '园区总览' : [building?.name ?? view.buildingId,
      view.level === 'floor' && view.floorIdx !== undefined ? floorLabel(view.floorIdx) : '楼栋总览'].join(' · ');
    const target = view.target.kind === 'asset' ? options.assets.get(view.target.id)?.name ?? view.target.id
      : view.target.kind === 'room' ? view.target.id : '';
    const minutes = view.timeMinutes;
    const time = `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
    return [location, target, view.view === 'top' ? '俯视' : '透视', view.exploded ? '楼层展开' : '', time].filter(Boolean).join(' · ');
  };

  const syncFloors = (): void => {
    const buildingId = $<HTMLSelectElement>('#workspace-building').value;
    const floors = buildingId ? options.buildings.find(item => item.id === buildingId)?.floors ?? 0
      : Math.max(0, ...options.buildings.map(item => item.floors));
    const select = $<HTMLSelectElement>('#workspace-floor');
    const previous = select.value;
    select.replaceChildren(new Option('全部楼层', ''));
    for (let idx = 0; idx < floors; idx++) select.add(new Option(floorLabel(idx), String(idx)));
    select.value = previous !== '' && Number(previous) < floors ? previous : '';
  };

  const renderSearch = (): void => {
    const buildingId = $<HTMLSelectElement>('#workspace-building').value;
    const floor = $<HTMLSelectElement>('#workspace-floor').value;
    const type = $<HTMLSelectElement>('#workspace-type').value;
    const status = $<HTMLSelectElement>('#workspace-status').value;
    const filters: AssetSearchFilters = {
      ...(buildingId ? { buildingId } : {}), ...(floor !== '' ? { floorIdx: Number(floor) } : {}),
      ...(type ? { type: type as AssetInfo['type'] } : {}), ...(status ? { status: status as AssetState['status'] } : {})
    };
    const result = search.query($<HTMLInputElement>('#asset-search').value, filters, options.getState, searchPage);
    searchPage = result.page;
    const ids = new Set(result.items.map(item => item.id));
    for (const id of searchRows.keys()) if (!ids.has(id)) searchRows.delete(id);
    const rows = result.items.map(asset => {
      let row = searchRows.get(asset.id);
      if (!row) {
        const node = element('li', 'workspace-search-item');
        const button = element('button', 'search-result');
        button.type = 'button';
        button.dataset.assetId = asset.id;
        const copy = element('span', 'workspace-asset-copy');
        const heading = element('span', 'workspace-asset-heading');
        heading.append(element('strong', 'workspace-row-title', asset.name), element('span', 'workspace-asset-id', asset.id));
        const quality = element('span', 'workspace-quality');
        const qualitySummary = element('span', 'workspace-quality-summary');
        const timeLabel = element('span', 'workspace-quality-time-label');
        const time = element('time', 'workspace-quality-time');
        quality.append(qualitySummary, timeLabel, time);
        copy.append(heading, element('span', 'workspace-row-meta', [ASSET_TYPE_NAME[asset.type], asset.buildingName,
          floorLabel(asset.floorIdx), asset.roomName].filter(Boolean).join(' · ')), quality);
        const state = element('span', 'workspace-status');
        const arrow = element('span', 'workspace-row-arrow', '›');
        arrow.setAttribute('aria-hidden', 'true');
        button.append(copy, state, arrow);
        node.append(button);
        row = { node, status: state, quality, qualitySummary, timeLabel, time };
        searchRows.set(asset.id, row);
      }
      updateSearchRowState(asset.id, row);
      return row.node;
    });
    reconcile($('#workspace-search-list'), rows);
    $('#workspace-search-empty').hidden = result.total !== 0;
    setText($('#workspace-search-summary'), `找到 ${result.total} 台设备`);
    setText($('#workspace-search-page'), `${result.total ? result.page + 1 : 0} / ${result.pages}`);
    $<HTMLButtonElement>('#workspace-search-prev').disabled = result.page === 0;
    $<HTMLButtonElement>('#workspace-search-next').disabled = result.page + 1 >= result.pages;
  };

  const createBookmarkRow = (item: ViewBookmark): BookmarkRow => {
    const node = element('li', 'bookmark-row');
    node.dataset.bookmarkId = item.id;
    const copy = element('div', 'workspace-row-copy');
    const name = element('strong', 'workspace-row-title');
    name.id = `workspace-row-title-${++rowSequence}`;
    const summary = element('p', 'workspace-row-meta');
    copy.append(name, summary);
    const actions = element('div', 'workspace-row-actions');
    const restore = element('button', 'workspace-button', '恢复视图');
    restore.type = 'button';
    restore.dataset.action = 'restore';
    const remove = element('button', 'workspace-text-button', '删除收藏');
    remove.type = 'button';
    remove.dataset.action = 'remove';
    restore.setAttribute('aria-describedby', name.id);
    remove.setAttribute('aria-describedby', name.id);
    actions.append(restore, remove);
    node.append(copy, actions);
    return { node, name, summary, remove };
  };

  const renderBookmarks = (): void => {
    const { bookmarks } = options;
    const readonly = bookmarks.mode === 'quarantined';
    const ids = new Set(bookmarks.items.map(item => item.id));
    for (const id of bookmarkRows.keys()) if (!ids.has(id)) bookmarkRows.delete(id);
    const rows = bookmarks.items.map(item => {
      const row = bookmarkRows.get(item.id) ?? createBookmarkRow(item);
      bookmarkRows.set(item.id, row);
      setText(row.name, item.name || '未命名视图');
      setText(row.summary, viewSummary(item.view));
      row.remove.disabled = readonly;
      return row.node;
    });
    reconcile($('#workspace-bookmark-list'), rows);
    $('#workspace-bookmark-empty').hidden = bookmarks.items.length !== 0;
    $<HTMLInputElement>('#workspace-bookmark-name').disabled = readonly;
    $<HTMLButtonElement>('#workspace-bookmark-add').disabled = readonly;
    const notice = bookmarks.notice || (readonly ? '收藏存储已只读隔离，不会覆盖原始内容。'
      : bookmarks.mode === 'memory' ? '存储不可用，收藏仅本页保留。' : '保存在此浏览器；只保存空间视图，不包含设备状态。');
    setText($('#bookmark-notice'), notice);
    $('#bookmark-notice').dataset.mode = bookmarks.mode;
    setText($('#workspace-bookmark-count'), `${bookmarks.items.length} / 50 个视图`);
  };

  const renderShare = (): void => {
    const input = $<HTMLInputElement>('#workspace-share-link');
    const link = withSpatialHash(window.location.href, options.getView());
    if (input.value !== link) input.value = link;
  };
  const copyLink = async (): Promise<void> => {
    renderShare();
    const input = $<HTMLInputElement>('#workspace-share-link');
    const link = input.value;
    const currentGeneration = generation;
    const request = ++copyRequest;
    const button = $<HTMLButtonElement>('#workspace-share-copy');
    button.disabled = true;
    setText($('#share-feedback'), '正在复制…');
    const current = (): boolean => !destroyed && !!dialog?.open && section === 'share'
      && generation === currentGeneration && copyRequest === request;
    try {
      if (!navigator.clipboard?.writeText) throw new Error('Clipboard unavailable');
      await navigator.clipboard.writeText(link);
      if (current()) {
        button.disabled = false;
        setText($('#share-feedback'), '已复制点击时的视图链接。');
      }
    } catch {
      if (!current()) return;
      button.disabled = false;
      setText($('#share-feedback'), '无法自动复制，请手动复制当前完整链接。');
      input.focus({ preventScroll: true });
      input.select();
      input.setSelectionRange(0, input.value.length);
    }
  };

  const createEventRow = (event: SessionEvent): EventRow => {
    const node = element('li', 'session-event-row');
    node.dataset.eventId = event.id;
    const heading = element('div', 'workspace-event-heading');
    const title = element('strong', 'workspace-row-title');
    title.id = `workspace-row-title-${++rowSequence}`;
    const status = element('span', 'workspace-status');
    heading.append(title, status);
    const message = element('p', 'workspace-event-message');
    const quality = element('div', 'workspace-event-quality');
    const qualitySummary = element('span', 'workspace-quality-summary');
    const qualityTimeLabel = element('span', 'workspace-quality-time-label');
    const qualityTime = element('time', 'workspace-quality-time');
    quality.append(qualitySummary, qualityTimeLabel, qualityTime);
    quality.hidden = true;
    const details = element('div', 'workspace-event-details');
    const meta = element('span', 'workspace-row-meta');
    const time = element('time', 'workspace-event-time');
    const readState = element('span', 'workspace-event-read-state');
    details.append(meta, time, readState);
    const actions = element('div', 'workspace-row-actions');
    const locate = element('button', 'workspace-button', '定位设备');
    locate.type = 'button';
    locate.dataset.action = 'locate';
    const read = element('button', 'workspace-text-button', '本会话已读');
    read.type = 'button';
    read.dataset.action = 'read';
    locate.setAttribute('aria-describedby', title.id);
    read.setAttribute('aria-describedby', title.id);
    actions.append(locate, read);
    if (event.kind === 'incident' && event.assetId) {
      const assign = element('button', 'workspace-button', '派单');
      assign.type = 'button';
      assign.dataset.action = 'assign';
      assign.setAttribute('aria-describedby', title.id);
      actions.append(assign);
    }
    node.append(heading, message, quality, details, actions);
    return { node, title, message, meta, status, quality, qualitySummary, qualityTimeLabel, qualityTime, time, readState, locate, read };
  };

  const renderEvents = (): void => {
    const demo = $<HTMLButtonElement>('#simulate-sensor');
    demo.hidden = options.getHealth().kind !== 'mock';
    demo.disabled = options.getHealth().status !== 'connected';
    const active = options.events.active;
    const all = new Map(options.events.history.map(item => [item.id, item]));
    for (const item of active) all.set(item.id, item);
    const items = (eventFilter === 'active' ? [...active] : [...all.values()].filter(item => eventFilter !== 'unread' || !item.read))
      .sort((a, b) => Number(b.active) - Number(a.active) || b.updatedAtMs - a.updatedAtMs || b.startedAtMs - a.startedAtMs || a.id.localeCompare(b.id));
    const pages = Math.ceil(items.length / PAGE_SIZE);
    eventPage = Math.max(0, Math.min(eventPage, pages - 1));
    const pageItems = items.slice(eventPage * PAGE_SIZE, (eventPage + 1) * PAGE_SIZE);
    const ids = new Set(pageItems.map(item => item.id));
    for (const id of eventRows.keys()) if (!ids.has(id)) eventRows.delete(id);
    eventAssetRows.clear();
    visibleEvents.clear();
    const rows = pageItems.map(event => {
      const row = eventRows.get(event.id) ?? createEventRow(event);
      eventRows.set(event.id, row);
      visibleEvents.set(event.id, event);
      if (event.assetId && options.assets.has(event.assetId)) {
        const matching = eventAssetRows.get(event.assetId) ?? new Set<EventRow>();
        matching.add(row);
        eventAssetRows.set(event.assetId, matching);
      }
      updateEventQuality(event, row);
      setText(row.title, event.title);
      setText(row.message, event.message ?? '');
      row.message.hidden = !event.message;
      setText(row.meta, [KIND[event.kind], event.assetId,
        event.affectedCount !== undefined ? `影响 ${event.affectedCount} 台设备` : '',
        event.highestSeverity === 'alarm' && event.severity !== 'alarm' ? '最高告警' : ''].filter(Boolean).join(' · '));
      const lifecycle = event.active ? '活动' : event.resolvedAtMs !== undefined
        ? event.kind === 'incident' ? '已恢复' : '已结束' : '记录';
      const severity = event.severity === 'alarm' ? '告警' : event.severity === 'warning' ? '预警' : '';
      setText(row.status, [lifecycle, severity].filter(Boolean).join(' · '));
      row.status.dataset.status = event.severity;
      row.node.dataset.read = String(event.read);
      row.node.dataset.active = String(event.active);
      setText(row.readState, event.read ? '本会话已读' : '未读');
      const date = new Date(event.updatedAtMs);
      row.time.dateTime = date.toISOString();
      setText(row.time, date.toLocaleTimeString('zh-CN', { hour12: false }));
      row.time.title = `本会话更新时间：${date.toLocaleString('zh-CN', { hour12: false })}`;
      row.locate.hidden = !event.assetId || !options.assets.has(event.assetId);
      row.read.disabled = event.read;
      return row.node;
    });
    reconcile($('#workspace-event-list'), rows);
    const empty = $('#workspace-event-empty');
    empty.hidden = items.length !== 0;
    setText(empty, eventFilter === 'active' ? '暂无活动告警。可查看全部事件，了解本会话记录。'
      : eventFilter === 'unread' ? '没有未读事件。已读标记仅在本会话有效。' : '本会话暂无事件记录。');
    setText($('#workspace-active-count'), `当前活动 ${active.length} 条`);
    setText($('#workspace-event-summary'), `${items.length} 条${eventFilter === 'unread' ? '未读' : ''}事件`);
    setText($('#workspace-event-page'), `${items.length ? eventPage + 1 : 0} / ${pages}`);
    $<HTMLButtonElement>('#workspace-event-prev').disabled = eventPage === 0;
    $<HTMLButtonElement>('#workspace-event-next').disabled = eventPage + 1 >= pages;
    for (const button of dialog!.querySelectorAll<HTMLButtonElement>('[data-event-filter]')) {
      button.setAttribute('aria-pressed', String(button.dataset.eventFilter === eventFilter));
    }
  };

  const openOrder = (id:string) => { showSection('orders'); void orders.list('',id); };
  const loginFor = (next:WorkspaceSection) => {
    showSection('orders');
    orders.login(() => { if (section==='orders' && dialog?.open) showSection(next); });
  };
  const render = (pane: WorkspaceSection): void => {
    if (pane === 'search') renderSearch();
    else if (pane === 'bookmarks') renderBookmarks();
    else if (pane === 'share') renderShare();
    else if (pane === 'orders') void orders.list();
    else if (pane === 'events') renderEvents();
    else if (pane === 'assets') {
      stopOperations?.();
      stopOperations = mountAssetRegistry($('#workspace-pane-assets'), options.assets, id => navigate(() => tryLocateAsset(id)),
        () => loginFor('assets'), options.locateIfc ? (building, guid) => navigate(() => {
          const located = options.locateIfc!(building, guid);
          if (!located) reportLocateFailure(guid);
          return located;
        }, false) : undefined,
        requestedIfc, () => { requestedIfc = undefined; });
    } else if (pane === 'acceptance') {
      stopOperations?.();
      stopOperations = mountAcceptance($('#workspace-pane-acceptance'), acceptanceDraft, () => loginFor(pane),
        modelId => navigate(() => {
          if (!tryLocateAsset(modelId)) return false;
          origin = { section:'acceptance',resultId:modelId,assetId:modelId,scrollTop:0 };
          options.onOriginChange();
          return true;
        }));
    } else if (pane === 'incidents') {
      stopOperations?.();
      stopOperations=mountIncidentLedger($('#workspace-pane-incidents'),event=>{showSection('orders');void orders.draft(event);},
        openOrder,()=>loginFor('incidents'),incidentView,(eventId,modelId)=>navigate(()=>{
          if (!tryLocateAsset(modelId)) return false;
          origin={section:'incidents',resultId:eventId,assetId:modelId,scrollTop:0,incidentView:{...incidentView}};
          options.onOriginChange();
          return true;
        }),options.assets);
    } else if (pane === 'inspections' || pane === 'shift' || pane === 'trends') {
      stopOperations?.();
      const node = $('#workspace-pane-'+pane);
      if (pane==='inspections') {
        stopOperations=mountInspections(node,options.buildings,()=>loginFor(pane),openOrder,inspectionSelection,
          (planId,modelId)=>navigate(()=>{
            if (!tryLocateAsset(modelId)) return false;
            origin={section:'inspections',resultId:planId,assetId:modelId,scrollTop:0};
            options.onOriginChange();
            return true;
          }));
      }
      if (pane==='trends') stopOperations=mountTrends(node,options.assets,trendId,()=>loginFor(pane));
      if (pane==='shift') stopOperations=mountShiftSummary(node,()=>loginFor(pane),id=>{
        Object.assign(incidentView,{id,offset:0,filter:'all',pinned:true});
        showSection('incidents');
      },openOrder);
    }
  };
  const showSection = (next: WorkspaceSection): void => {
    if (section !== next) {
      stopOperations?.(); stopOperations=undefined;
      if (section === 'orders') orders.stopBackupWatch();
      generation++;
      cancelFrame();
    }
    section = next;
    for (const button of dialog!.querySelectorAll<HTMLButtonElement>('[data-workspace-section]')) {
      button.setAttribute('aria-pressed', String(button.dataset.workspaceSection === section));
    }
    for (const pane of dialog!.querySelectorAll<HTMLElement>('[data-workspace-pane]')) pane.hidden = pane.dataset.workspacePane !== section;
    $('#workspace-search-page').classList.toggle('workspace-page-label', section === 'search');
    $('#workspace-event-page').classList.toggle('workspace-page-label', section === 'events');
    $<HTMLButtonElement>('#workspace-share-copy').disabled = false;
    setText($('#share-feedback'), '');
    $('#workspace-return-feedback').hidden = true;
    setText($('#workspace-return-feedback'), '');
    render(section);
  };

  const ensureDialog = (): HTMLDialogElement => {
    if (dialog) return dialog;
    dialog = document.createElement('dialog');
    dialog.id = 'workspace-dialog';
    dialog.setAttribute('aria-label', '空间工作台');
    // Only static interface copy is HTML. Catalog names, events, links and notices use textContent/value.
    dialog.innerHTML = `
      <header class="workspace-header">
        <div><p class="workspace-eyebrow">空间工具</p><h2>空间工作台</h2><p id="workspace-source-status" class="workspace-source-status" role="status" aria-live="polite"></p><p id="workspace-return-feedback" role="status" aria-live="polite" hidden></p></div>
        <button type="button" class="workspace-close" aria-label="关闭空间工作台"><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.5"><path d="m6 6 12 12M18 6 6 18"/></svg></button>
      </header>
      <nav class="workspace-tabs" aria-label="工作台栏目">
        <button type="button" id="workspace-tab-search" data-workspace-section="search" aria-controls="workspace-pane-search" aria-pressed="true">搜索设备</button>
        <button type="button" id="workspace-tab-bookmarks" data-workspace-section="bookmarks" aria-controls="workspace-pane-bookmarks" aria-pressed="false">收藏视图</button>
        <button type="button" id="workspace-tab-share" data-workspace-section="share" aria-controls="workspace-pane-share" aria-pressed="false">分享链接</button>
        <button type="button" id="workspace-tab-events" data-workspace-section="events" aria-controls="workspace-pane-events" aria-pressed="false">会话事件</button>
        <button type="button" id="workspace-tab-orders" data-workspace-section="orders" aria-controls="workspace-pane-orders" aria-pressed="false">交接台账</button>
        <button type="button" id="workspace-tab-assets" data-workspace-section="assets" aria-controls="workspace-pane-assets" aria-pressed="false">实物资产</button>
        <button type="button" id="workspace-tab-incidents" data-workspace-section="incidents" aria-controls="workspace-pane-incidents" aria-pressed="false">共享事件</button>
        <button type="button" id="workspace-tab-inspections" data-workspace-section="inspections" aria-controls="workspace-pane-inspections" aria-pressed="false">巡检计划</button>
        <button type="button" id="workspace-tab-trends" data-workspace-section="trends" aria-controls="workspace-pane-trends" aria-pressed="false">历史趋势</button>
        <button type="button" id="workspace-tab-shift" data-workspace-section="shift" aria-controls="workspace-pane-shift" aria-pressed="false">排班与交接</button>
        <button type="button" id="workspace-tab-acceptance" data-workspace-section="acceptance" aria-controls="workspace-pane-acceptance" aria-pressed="false">现场验收</button>
        <button type="button" id="workspace-tab-mapping" data-workspace-section="mapping" aria-controls="workspace-pane-mapping" aria-pressed="false">接入核对</button>
      </nav>
      <section id="workspace-pane-search" class="workspace-pane workspace-search-pane" data-workspace-pane="search" aria-labelledby="workspace-tab-search">
        <form class="workspace-search-form" role="search">
          <label class="workspace-field workspace-query" for="asset-search"><span>搜索设备</span><input type="search" id="asset-search" placeholder="设备编号、名称、类型或房间" autocomplete="off" spellcheck="false" /></label>
          <div class="workspace-filter-grid">
            <label class="workspace-field" for="workspace-building"><span>搜索楼栋</span><select id="workspace-building"><option value="">全部楼栋</option></select></label>
            <label class="workspace-field" for="workspace-floor"><span>搜索楼层</span><select id="workspace-floor"><option value="">全部楼层</option></select></label>
            <label class="workspace-field" for="workspace-type"><span>设备类型</span><select id="workspace-type"><option value="">全部类型</option></select></label>
            <label class="workspace-field" for="workspace-status"><span>设备状态</span><select id="workspace-status"><option value="">全部状态</option></select></label>
          </div>
        </form>
        <div class="workspace-list-heading"><p id="workspace-search-summary" role="status" aria-live="polite" aria-atomic="true"></p><span>选择设备，进入三维位置</span></div>
        <div class="workspace-list-scroll"><ul class="workspace-list" id="workspace-search-list" aria-label="设备搜索结果"></ul><p class="workspace-empty" id="workspace-search-empty" hidden>没有匹配的设备。试试设备编号、房间名称，或放宽筛选条件。</p></div>
        <footer class="workspace-pagination" aria-label="搜索结果分页"><button type="button" class="workspace-button" id="workspace-search-prev">上一页</button><span id="workspace-search-page" class="workspace-page-label" aria-live="polite"></span><button type="button" class="workspace-button" id="workspace-search-next">下一页</button></footer>
      </section>
      <section id="workspace-pane-bookmarks" class="workspace-pane workspace-bookmark-pane" data-workspace-pane="bookmarks" aria-labelledby="workspace-tab-bookmarks" hidden>
        <form class="workspace-bookmark-form"><label class="workspace-field" for="workspace-bookmark-name"><span>收藏名称</span><input type="text" id="workspace-bookmark-name" placeholder="例如：三层照明" maxlength="120" autocomplete="off" /></label><button type="submit" class="workspace-button workspace-primary" id="workspace-bookmark-add">收藏当前视图</button></form>
        <div class="workspace-bookmark-info"><p id="bookmark-notice" role="status"></p><span id="workspace-bookmark-count"></span></div>
        <div class="workspace-list-scroll"><ul class="workspace-list" id="workspace-bookmark-list" aria-label="已收藏的空间视图"></ul><p class="workspace-empty" id="workspace-bookmark-empty">把常用楼层、房间或设备视图收藏在这里，下次直接回到这个空间。</p></div>
        <p class="workspace-feedback" id="workspace-bookmark-feedback" role="status" aria-live="polite">按当前视口恢复构图，不保存自由旋转后的精确镜头。</p>
      </section>
      <section id="workspace-pane-share" class="workspace-pane workspace-share-pane" data-workspace-pane="share" aria-labelledby="workspace-tab-share" hidden>
        <div class="workspace-share-content"><h3>让链接指向这个空间</h3><p class="workspace-share-note">保留楼栋、楼层、房间或设备目标，以及视角、展开状态与场景时间。不包含实时设备状态，也不上传任何数据。</p><label class="workspace-field" for="workspace-share-link"><span>当前视图链接</span><input type="text" inputmode="url" id="workspace-share-link" readonly spellcheck="false" /></label><button type="button" class="workspace-button workspace-primary" id="workspace-share-copy">复制当前视图链接</button><p id="share-feedback" class="workspace-share-feedback" role="status" aria-live="polite"></p><p class="workspace-share-footnote">接收端按自己的屏幕构图；打开同一链接不代表设备状态相同。</p></div>
      </section>
      <section id="workspace-pane-events" class="workspace-pane workspace-events-pane" data-workspace-pane="events" aria-labelledby="workspace-tab-events" hidden>
        <div class="workspace-event-toolbar"><div class="workspace-event-filters" role="group" aria-label="会话事件筛选"><button type="button" data-event-filter="active" aria-pressed="true">活动告警</button><button type="button" data-event-filter="all" aria-pressed="false">全部事件</button><button type="button" data-event-filter="unread" aria-pressed="false">未读</button></div><button type="button" class="workspace-button" id="simulate-sensor" hidden>模拟传感器离线 / 恢复</button><span id="workspace-active-count" aria-live="polite"></span></div>
        <div class="workspace-event-note"><p>本会话已读不代表设备恢复或服务端确认。</p><span id="workspace-event-summary" role="status" aria-live="polite"></span></div>
        <div class="workspace-list-scroll"><ul class="workspace-list" id="workspace-event-list" aria-label="会话事件列表"></ul><p class="workspace-empty" id="workspace-event-empty"></p></div>
        <footer class="workspace-pagination" aria-label="会话事件分页"><button type="button" class="workspace-button" id="workspace-event-prev">上一页</button><span id="workspace-event-page" class="workspace-event-page-label" aria-live="polite"></span><button type="button" class="workspace-button" id="workspace-event-next">下一页</button></footer>
      </section>
      <section id="workspace-pane-inspections" class="workspace-pane order-pane" data-workspace-pane="inspections" aria-labelledby="workspace-tab-inspections" hidden></section>
      <section id="workspace-pane-trends" class="workspace-pane order-pane" data-workspace-pane="trends" aria-labelledby="workspace-tab-trends" hidden></section>
      <section id="workspace-pane-shift" class="workspace-pane order-pane" data-workspace-pane="shift" aria-labelledby="workspace-tab-shift" hidden></section>
      <section id="workspace-pane-assets" class="workspace-pane order-pane" data-workspace-pane="assets" aria-labelledby="workspace-tab-assets" hidden></section>
      <section id="workspace-pane-incidents" class="workspace-pane order-pane" data-workspace-pane="incidents" aria-labelledby="workspace-tab-incidents" hidden></section>
      <section id="workspace-pane-acceptance" class="workspace-pane order-pane" data-workspace-pane="acceptance" aria-labelledby="workspace-tab-acceptance" hidden></section>
      <section id="workspace-pane-mapping" class="workspace-pane order-pane" data-workspace-pane="mapping" aria-labelledby="workspace-tab-mapping" hidden></section>
      <section id="workspace-pane-orders" class="workspace-pane order-pane" data-workspace-pane="orders" aria-labelledby="workspace-tab-orders" hidden></section>`;
    root.append(dialog);
    refreshSourceStatus();
    mountMappingChecklist($('#workspace-pane-mapping'), options.assets, options.mapping, options.getFreshness,
      () => options.getHealth().kind === 'mock' ? '模拟数据' : options.getHealth().kind);
    orders = createOrderPane($('#workspace-pane-orders'), options.assets, () => options.getHealth().kind,
      (id, orderId) => navigate(() => {
        if (!tryLocateAsset(id)) return false;
        if (orderId) {
          origin = { section: 'orders', assetId: id, resultId: orderId, scrollTop: 0 };
          options.onOriginChange();
        }
        return true;
      }), () => options.events.history,(planId,orderId)=>{
        inspectionSelection={planId,orderId};
        showSection('inspections');
      });
    $('#simulate-sensor').addEventListener('click', () => options.simulateSensor(), { signal: listeners.signal });
    search = new AssetSearch(options.assets.values());
    const signal = listeners.signal;
    for (const type of ['popstate', 'hashchange']) window.addEventListener(type, () => schedule('share'), { signal });
    $('.workspace-close').addEventListener('click', () => close(), { signal });
    dialog.addEventListener('cancel', event => {
      event.preventDefault();
      event.stopPropagation();
      close();
    }, { signal });
    dialog.addEventListener('keydown', event => {
      if (event.key !== 'Escape' || event.isComposing) return;
      event.preventDefault();
      event.stopPropagation();
      close();
    }, { capture: true, signal });
    dialog.addEventListener('close', () => {
      if (dialog?.open || !sessionOpen) return;
      sessionOpen = false;
      stopOperations?.(); stopOperations=undefined;
      orders?.stopBackupWatch();
      generation++;
      cancelFrame();
      restoreFocus();
    }, { signal });
    const tabs = [...dialog.querySelectorAll<HTMLButtonElement>('[data-workspace-section]')];
    for (const [index, button] of tabs.entries()) {
      button.addEventListener('click', () => showSection(button.dataset.workspaceSection as WorkspaceSection), { signal });
      button.addEventListener('keydown', event => {
        const next = event.key === 'ArrowRight' ? (index + 1) % tabs.length
          : event.key === 'ArrowLeft' ? (index + tabs.length - 1) % tabs.length
            : event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 : undefined;
        if (next === undefined || event.altKey || event.ctrlKey || event.metaKey || event.isComposing) return;
        event.preventDefault();
        tabs[next].focus();
        showSection(tabs[next].dataset.workspaceSection as WorkspaceSection);
      }, { signal });
    }
    for (const building of options.buildings) $<HTMLSelectElement>('#workspace-building').add(new Option(building.name, building.id));
    for (const [type, label] of Object.entries(ASSET_TYPE_NAME)) $<HTMLSelectElement>('#workspace-type').add(new Option(label, type));
    for (const status of ['unknown', 'online', 'offline', 'warning', 'alarm'] as const) {
      $<HTMLSelectElement>('#workspace-status').add(new Option(presentStatus(status), status));
    }
    syncFloors();
    const searchChanged = (): void => { searchPage = 0; renderSearch(); };
    $<HTMLFormElement>('.workspace-search-form').addEventListener('submit', event => event.preventDefault(), { signal });
    $('#asset-search').addEventListener('input', searchChanged, { signal });
    $('#workspace-building').addEventListener('change', () => { syncFloors(); searchChanged(); }, { signal });
    for (const id of ['#workspace-floor', '#workspace-type', '#workspace-status']) $(id).addEventListener('change', searchChanged, { signal });
    $('#workspace-search-prev').addEventListener('click', () => { searchPage--; renderSearch(); $('#workspace-search-list').parentElement!.scrollTop = 0; }, { signal });
    $('#workspace-search-next').addEventListener('click', () => { searchPage++; renderSearch(); $('#workspace-search-list').parentElement!.scrollTop = 0; }, { signal });
    $('#workspace-search-list').addEventListener('click', event => {
      const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('button[data-asset-id]') : null;
      if (button?.dataset.assetId) activateResult('search', button.dataset.assetId, button.dataset.assetId);
    }, { signal });
    $<HTMLFormElement>('.workspace-bookmark-form').addEventListener('submit', event => {
      event.preventDefault();
      if (options.bookmarks.mode === 'quarantined') return;
      const result = options.bookmarks.add(options.getView(), $<HTMLInputElement>('#workspace-bookmark-name').value);
      renderBookmarks();
      setText($('#workspace-bookmark-feedback'), result.ok ? '已收藏当前空间视图。' : result.reason ?? '无法收藏当前视图。');
    }, { signal });
    $('#workspace-bookmark-list').addEventListener('click', event => {
      const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('button[data-action]') : null;
      const row = button?.closest<HTMLElement>('[data-bookmark-id]');
      const item = options.bookmarks.items.find(item => item.id === row?.dataset.bookmarkId);
      if (!item || !button || button.disabled) return;
      if (button.dataset.action === 'restore') navigate(() => options.applyView(item.view), item.view.target.kind === 'asset');
      else if (options.bookmarks.mode !== 'quarantined' && options.bookmarks.remove(item.id)) {
        renderBookmarks();
        setText($('#workspace-bookmark-feedback'), '已删除该收藏，不影响当前空间。');
        $<HTMLButtonElement>('#workspace-bookmark-add').focus({ preventScroll: true });
      }
    }, { signal });
    $('#workspace-share-copy').addEventListener('click', () => { void copyLink(); }, { signal });
    for (const button of dialog.querySelectorAll<HTMLButtonElement>('[data-event-filter]')) {
      button.addEventListener('click', () => {
        eventFilter = button.dataset.eventFilter as EventFilter;
        eventPage = 0;
        renderEvents();
        $('#workspace-event-list').parentElement!.scrollTop = 0;
      }, { signal });
    }
    $('#workspace-event-prev').addEventListener('click', () => { eventPage--; renderEvents(); $('#workspace-event-list').parentElement!.scrollTop = 0; }, { signal });
    $('#workspace-event-next').addEventListener('click', () => { eventPage++; renderEvents(); $('#workspace-event-list').parentElement!.scrollTop = 0; }, { signal });
    $('#workspace-event-list').addEventListener('click', event => {
      const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('button[data-action]') : null;
      const row = button?.closest<HTMLElement>('[data-event-id]');
      const id = row?.dataset.eventId;
      if (!id || !button || button.disabled) return;
      if (button.dataset.action === 'read') options.events.markRead(id);
      else {
        const item = [...options.events.active, ...options.events.history].find(item => item.id === id);
        if (button.dataset.action === 'assign' && item?.assetId && item.kind === 'incident') {
          showSection('orders');
          orders.draft(item);
        } else if (item?.assetId && options.assets.has(item.assetId)) activateResult('events', id, item.assetId);
      }
    }, { signal });
    disposers.push(options.onState(id => scheduleSearchState(id)),
      options.onFreshness(id => scheduleQuality(id)),
      options.onHealth(() => { refreshSourceStatus(); scheduleQuality(); }),
      options.bookmarks.onChange(() => schedule('bookmarks')),
      options.events.onChange(event => {
        if (event.kind === 'incident' && event.resolvedAtMs) void orders.recover(event);
        schedule('events');
      }));
    return dialog;
  };

  const workspace: Workspace = {
    open(next, opener, component) {
      requestedIfc = component;
      if (destroyed) return;
      const active = document.activeElement instanceof HTMLElement ? document.activeElement : undefined;
      const coordinated = options.beforeOpen();
      const modal = ensureDialog();
      if (!modal.open) {
        originalOpener = opener ?? active;
        restoreTarget = visible(coordinated) ? coordinated : originalOpener;
        generation++;
        showSection(next);
        modal.showModal();
        sessionOpen = true;
      } else showSection(next);
      const target = next === 'search' ? '#asset-search' : next === 'bookmarks' ? '#workspace-bookmark-name'
        : next === 'orders' ? '#workspace-tab-orders' : next === 'share' ? '#workspace-share-link' : '[data-event-filter][aria-pressed="true"]';
      const primary = $(target);
      (visible(primary) ? primary : $<HTMLButtonElement>(`#workspace-tab-${next}`)).focus({ preventScroll: true });
    },
    openTrend(assetId, opener) { trendId=assetId; this.open('trends',opener); },
    getReturnSection(assetId) { return origin?.assetId === assetId ? origin.section : undefined; },
    returnToResults(assetId, opener) {
      if (destroyed || !origin || origin.assetId !== assetId) return;
      const saved = origin;
      if (saved.section==='acceptance') { this.open('acceptance', opener); return; }
      if (saved.section==='inspections') {
        inspectionSelection={planId:saved.resultId,modelId:saved.assetId};
        this.open('inspections',opener); return;
      }
      if (saved.section==='incidents') {
        Object.assign(incidentView,saved.incidentView,{id:saved.resultId,pinned:true});
        this.open('incidents',opener);
        return;
      }
      this.open(saved.section, opener); // Reconcile from current data before looking up the stable ID.
      if (saved.section === 'orders') {
        void orders.list('', saved.resultId);
        return;
      }
      const row = saved.section === 'search' ? searchRows.get(saved.resultId)?.node.querySelector<HTMLButtonElement>('button')
        : eventRows.get(saved.resultId)?.locate;
      if (visible(row)) {
        row.focus({ preventScroll: true });
        row.closest('.workspace-list-scroll')!.scrollTop = saved.scrollTop;
      } else {
        // open() already focused the pane's main control. Never revive a filtered/expired row
        // or leave a stale return action on the inspector.
        origin = undefined;
        options.onOriginChange();
        setText($('#workspace-return-feedback'), '原结果已不在当前列表，已返回当前栏目。');
        $('#workspace-return-feedback').hidden = false;
      }
    },
    clearOrigin() {
      if (!origin) return;
      origin = undefined;
      options.onOriginChange();
    },
    destroy() {
      if (destroyed) return;
      this.clearOrigin();
      close();
      destroyed = true;
      generation++;
      cancelFrame();
      listeners.abort();
      for (const dispose of disposers) dispose();
      dialog?.remove();
      dialog = undefined;
      searchRows.clear();
      bookmarkRows.clear();
      eventRows.clear();
      eventAssetRows.clear();
      visibleEvents.clear();
    }
  };
  disposers.push(watchOverdueIncidents(root,button=>{
    Object.assign(incidentView,{offset:0,filter:'overdue',id:'',pinned:false});
    workspace.open('incidents',button);
  }));
  return workspace;
}
