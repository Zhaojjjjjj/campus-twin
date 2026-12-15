/** Asset inspector. Parent-owned commands and state subscriptions remain unchanged. */
import type { AssetInfo, AssetState, AssetType, CommandReceipt, CommandReturn, SourceCapabilities, SourceHealth } from '../data/types';
import { ASSET_TYPE_NAME, floorLabel } from '../data/types';
import { icon, type IconName } from './icons';
import { setRollingText } from './motion';
import { presentDataQuality, presentStatus } from './dataQuality';

export interface DetailButton {
  label: string;
  kind?: 'primary' | 'warn';
  run: () => CommandReturn;
}

/** Position navigation is independent of device command availability. */
export interface DetailNavigation {
  returnLabel?: string;
  onReturn?: () => void;
  onTrend?: () => void;
  onShare: () => void;
}

export interface DetailHealth {
  source: SourceHealth;
  receivedAtMs?: number;
  synced?: boolean;
  stale?: boolean;
  pending?: boolean;
  capabilities?: SourceCapabilities;
}

const VALID_DETAIL_STATUSES = new Set<AssetState['status']>(['unknown', 'online', 'offline', 'warning', 'alarm']);
type DetailStatus = AssetState['status'];
const ASSET_ICON: Record<AssetType, IconName> = {
  desk: 'desk', light: 'light', fireExtinguisher: 'extinguisher', smokeDetector: 'smoke',
  hydrant: 'hydrant', alarmPoint: 'alarm', exitSign: 'exit', door: 'door',
  elevator: 'elevator', cctv: 'cctv', sensor: 'sensor'
};
const METRIC_UNIT: Record<string, string> = {
  '温度': '°C', '湿度': '%', 'CO2': 'ppm', 'CO₂': 'ppm', '载荷': '%', '楼层': 'F'
};
const INTERNAL_META = new Set(['floorH', 'floors']);

const formatMetric = (label: string, value: unknown): string => {
  const text = String(value);
  const unit = METRIC_UNIT[label];
  return unit && !text.endsWith(unit) ? `${text}${unit}` : text;
};

type Field = { key: string; label: string; value: string };
type FieldRow = { el: HTMLElement; label: HTMLElement; value: HTMLElement };
interface DetailRefs {
  typeIcon: HTMLElement;
  type: HTMLElement;
  name: HTMLElement;
  close: HTMLButtonElement;
  navigation: HTMLElement;
  returnResult: HTMLButtonElement;
  trend: HTMLButtonElement;
  share: HTMLButtonElement;
  id: HTMLElement;
  location: HTMLElement;
  status: HTMLElement;
  statusIcon: HTMLElement;
  statusText: HTMLElement;
  source: HTMLElement;
  health: HTMLElement;
  updated: HTMLElement;
  updatedLabel: HTMLElement;
  time?: HTMLTimeElement;
  summaryToggle: HTMLButtonElement;
  primaryState: HTMLElement;
  scroll: HTMLElement;
  stateNote: HTMLElement;
  stateSection: HTMLElement;
  stateRows: HTMLElement;
  metricSection: HTMLElement;
  metricRows: HTMLElement;
  meta: HTMLDetailsElement;
  metaHint: HTMLElement;
  metaRows: HTMLElement;
  emptyMeta: HTMLElement;
  actionSection: HTMLElement;
  actions: HTMLElement;
  actionNote: HTMLElement;
  feedback: HTMLElement;
}
interface DetailView {
  id: string;
  refs: DetailRefs;
  type?: AssetType;
  status?: DetailStatus;
  metaSignature?: string;
  actionsSignature?: string;
  stateRows: Map<string, FieldRow>;
  metricRows: Map<string, FieldRow>;
  metaRows: Map<string, FieldRow>;
  actionButtons: HTMLButtonElement[];
  buttons: DetailButton[];
  onClose: () => void;
  navigation?: DetailNavigation;
  disabled: boolean;
  actionNote: string;
  feedback: string;
  feedbackKind: 'status' | 'error';
  busy: Set<HTMLButtonElement>;
  commandToken: number;
  closed: boolean;
  expanded: boolean;
  scrollTop: number;
  scrollFrame?: number;
}
const views = new WeakMap<HTMLElement, DetailView>();
const MOBILE_DETAIL = '(max-width: 820px)';
let detailSequence = 0;
const setText = (el: HTMLElement, text: string): void => {
  if (el.textContent !== text) el.textContent = text;
};
const setAttribute = (el: HTMLElement, name: string, value: string | null): void => {
  if (el.getAttribute(name) === value) return;
  if (value === null) el.removeAttribute(name);
  else el.setAttribute(name, value);
};
const setData = (el: HTMLElement, key: string, value: string): void => {
  if (el.dataset[key] !== value) el.dataset[key] = value;
};
const readPosition = (value: string | undefined): number | undefined => {
  const number = value === undefined || value === '' ? NaN : Number(value);
  return Number.isFinite(number) && number >= 0 ? number : undefined;
};

function createRefs(el: HTMLElement): DetailRefs {
  // Only trusted, fixed markup and library icons enter HTML. All asset data uses textContent.
  el.classList.add('detail-card');
  let scrollId: string;
  do { scrollId = `detail-scroll-${++detailSequence}`; } while (document.getElementById(scrollId));
  el.innerHTML = `
    <div class="d-head">
      <span class="d-type-icon"></span>
      <div class="d-heading"><p class="d-type"></p><h2></h2></div>
      <button type="button" class="icon-btn d-close" aria-label="关闭设备详情" title="关闭设备详情">${icon('close')}</button>
      <nav class="d-navigation" aria-label="位置导航" hidden>
        <button type="button" class="btn d-return" hidden></button>
        <button type="button" class="btn d-trend" hidden>历史趋势</button>
        <button type="button" class="btn d-share">分享位置</button>
      </nav>
    </div>
    <div class="d-context">
      <p class="d-id"><span>设备编号</span><code></code></p>
      <p class="d-location">${icon('pin')}<span></span></p>
      <div class="d-status-line">
        <p class="d-status" aria-live="polite"><span class="d-status-icon" aria-hidden="true"></span><span class="d-status-text"></span></p>
        <span class="d-source" title="设备状态来源"></span>
      </div>
      <p class="d-primary-state" aria-live="polite" hidden></p>
      <p class="d-health" role="status" hidden></p>
      <p class="d-state-note" role="status" hidden>尚未收到设备状态，档案信息仍可查看。</p>
      <p class="d-updated" aria-live="polite"><span class="d-updated-label"></span></p>
      <button type="button" class="btn d-summary-toggle" aria-controls="${scrollId}"></button>
    </div>
    <div class="d-scroll" id="${scrollId}">
      <section class="d-section" aria-label="设备状态"><h3>当前状态</h3><dl></dl></section>
      <section class="d-section" aria-label="运行参数"><h3>运行参数</h3><dl></dl></section>
      <details class="d-meta-details"><summary class="d-meta-summary"><span>设备档案</span><span class="d-meta-hint"></span></summary><dl></dl></details>
      <p class="empty-state" hidden>暂无补充参数</p>
    </div>
    <section class="d-action-section" aria-label="设备操作" hidden>
      <div class="d-action-heading"><h3>设备操作</h3><span class="d-action-note"></span></div>
      <div class="d-actions"></div>
      <p class="d-action-feedback" role="status" aria-live="polite" hidden></p>
    </section>`;
  const get = <T extends HTMLElement = HTMLElement>(selector: string): T => el.querySelector<T>(selector)!;
  return {
    typeIcon: get('.d-type-icon'), type: get('.d-type'), name: get('.d-heading h2'), close: get('.d-close'),
    navigation: get('.d-navigation'), returnResult: get('.d-return'), share: get('.d-share'), trend: get('.d-trend'),
    id: get('.d-id code'), location: get('.d-location span'), status: get('.d-status'), statusIcon: get('.d-status-icon'),
    statusText: get('.d-status-text'), source: get('.d-source'), health: get('.d-health'), updated: get('.d-updated'), updatedLabel: get('.d-updated-label'),
    summaryToggle: get('.d-summary-toggle'), primaryState: get('.d-primary-state'), scroll: get('.d-scroll'),
    stateNote: get('.d-state-note'), stateSection: get('[aria-label="设备状态"]'), stateRows: get('[aria-label="设备状态"] dl'),
    metricSection: get('[aria-label="运行参数"]'), metricRows: get('[aria-label="运行参数"] dl'), meta: get('.d-meta-details'),
    metaHint: get('.d-meta-hint'), metaRows: get('.d-meta-details dl'), emptyMeta: get('.empty-state'),
    actionSection: get('.d-action-section'), actions: get('.d-actions'), actionNote: get('.d-action-note'), feedback: get('.d-action-feedback')
  };
}

function syncRows(container: HTMLElement, rows: Map<string, FieldRow>, fields: Field[], className: string, rollingKey?: string): void {
  const keys = new Set(fields.map(field => field.key));
  for (const [key, row] of rows) {
    if (!keys.has(key)) { row.el.remove(); rows.delete(key); }
  }
  fields.forEach((field, index) => {
    let row = rows.get(field.key);
    if (!row) {
      const el = document.createElement('div');
      el.className = className;
      const label = document.createElement('dt');
      const value = document.createElement('dd');
      el.append(label, value);
      row = { el, label, value };
      rows.set(field.key, row);
    }
    setText(row.label, field.label);
    // Read the real old text before changing it; the motion helper also writes the new text.
    const previous = row.value.textContent ?? '';
    if (previous !== field.value) {
      if (field.key === rollingKey) setRollingText(row.value, field.value, previous);
      else setText(row.value, field.value);
    }
    if (container.children[index] !== row.el) container.insertBefore(row.el, container.children[index] ?? null);
  });
}

function syncActions(view: DetailView): void {
  const { refs } = view;
  refs.actionSection.hidden = view.buttons.length === 0;
  setText(refs.actionNote, view.actionNote);
  for (const button of view.actionButtons) {
    const busy = view.busy.has(button);
    const disabled = view.disabled || view.busy.size > 0;
    if (button.disabled !== disabled) button.disabled = disabled;
    setAttribute(button, 'aria-disabled', disabled ? 'true' : null);
    setAttribute(button, 'aria-busy', busy ? 'true' : null);
  }
  setText(refs.feedback, view.feedback);
  const error = view.feedbackKind === 'error';
  if (refs.feedback.classList.contains('is-error') !== error) refs.feedback.classList.toggle('is-error', error);
  setAttribute(refs.feedback, 'role', error ? 'alert' : 'status');
  setAttribute(refs.feedback, 'aria-live', error ? 'assertive' : 'polite');
  refs.feedback.hidden = !view.feedback;
}

function setFeedback(el: HTMLElement, view: DetailView, text: string, kind: 'status' | 'error'): void {
  view.feedback = text;
  view.feedbackKind = kind;
  setData(el, 'detailFeedback', text);
  setData(el, 'detailFeedbackKind', kind);
  syncActions(view);
}

function syncSummary(el: HTMLElement, view: DetailView): void {
  const summary = !view.expanded;
  if (el.classList.contains('is-summary') !== summary) el.classList.toggle('is-summary', summary);
  const host = el.closest<HTMLElement>('.detail');
  if (host && host.classList.contains('is-summary') !== summary) host.classList.toggle('is-summary', summary);
  setData(el, 'detailExpanded', String(view.expanded));
  setAttribute(view.refs.summaryToggle, 'aria-expanded', String(view.expanded));
  setText(view.refs.summaryToggle, view.expanded ? '收起完整信息' : '展开完整信息');
}

function readingVisible(view: DetailView): boolean {
  // CSS only hides the reading region on mobile; desktop always exposes full details.
  return (view.expanded || !window.matchMedia(MOBILE_DETAIL).matches) && view.refs.scroll.getClientRects().length > 0;
}

function rememberScroll(el: HTMLElement, view: DetailView): void {
  // A hidden native scroller reports zero. The WeakMap keeps the expanded reading position.
  if (view.scrollFrame === undefined && readingVisible(view)) view.scrollTop = view.refs.scroll.scrollTop;
  setData(el, 'scrollTop', String(view.scrollTop));
}

function installEvents(el: HTMLElement): void {
  // The element owns exactly one delegation; neither buttons nor telemetry close over old callbacks.
  el.addEventListener('click', event => {
    const view = views.get(el);
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('button') : null;
    if (!view || !button || !el.contains(button)) return;
    if (button === view.refs.summaryToggle) {
      rememberScroll(el, view);
      if (view.scrollFrame !== undefined) cancelAnimationFrame(view.scrollFrame);
      view.scrollFrame = undefined;
      delete el.dataset.restoreScrollTop;
      const returnFocus = view.expanded && view.refs.scroll.contains(document.activeElement);
      view.expanded = !view.expanded;
      if (returnFocus) button.focus({ preventScroll: true });
      syncSummary(el, view);
      if (view.expanded && view.scrollTop > 0) restoreScroll(el, view, view.scrollTop);
      return;
    }
    if (button === view.refs.close) {
      view.closed = true;
      view.commandToken++;
      view.busy.clear();
      syncActions(view);
      view.onClose();
      return;
    }
    if (button === view.refs.returnResult) { view.navigation?.onReturn?.(); return; }
    if (button === view.refs.trend) { view.navigation?.onTrend?.(); return; }
    if (button === view.refs.share) { view.navigation?.onShare(); return; }
    const index = Number(button.dataset.act);
    const action = view.buttons[index];
    if (!action || view.actionButtons[index] !== button || button.disabled) return;
    const token = ++view.commandToken;
    const current = () => views.get(el) === view && view.commandToken === token && !view.closed;
    const finish = (receipt: CommandReceipt | void): void => {
      if (!current()) return;
      view.busy.delete(button);
      if (receipt?.status === 'failed') {
        setFeedback(el, view, `操作未完成：${receipt.reason || '请求失败，结果未确认'}`, 'error');
      } else {
        const text = receipt?.status === 'sent'
          ? `已发送：${action.label}；设备执行结果以回传状态为准。`
          : receipt?.status === 'http-ok'
            ? `服务端已响应：${action.label}；设备执行结果以回传状态为准。`
            : `已调用：${action.label}`;
        setFeedback(el, view, text, 'status');
      }
    };
    const fail = (error: unknown): void => finish({ status: 'failed', reason: error instanceof Error ? error.message : '请求失败，结果未确认' });
    view.busy.add(button);
    setFeedback(el, view, `已调用：${action.label}`, 'status');
    try {
      const result = action.run();
      if (result && typeof (result as Promise<CommandReceipt>).then === 'function') {
        if (current()) setFeedback(el, view, `正在发送：${action.label}`, 'status');
        // Keep the synchronous branch immediate; consume rejected and stale promises too.
        void Promise.resolve(result).then(receipt => {
          if (!el.isConnected) { if (current()) view.busy.delete(button); return; }
          finish(receipt);
        }, error => {
          if (!el.isConnected) { if (current()) view.busy.delete(button); return; }
          fail(error);
        });
      } else finish(result as CommandReceipt | void);
    } catch (error) { fail(error); }
  });
  el.addEventListener('toggle', event => {
    const view = views.get(el);
    if (view && event.target === view.refs.meta) setData(el, 'metaOpen', String(view.refs.meta.open));
  }, true);
  el.addEventListener('scroll', event => {
    const view = views.get(el);
    if (view && event.target === view.refs.scroll) rememberScroll(el, view);
  }, { capture: true, passive: true });
}

function restoreScroll(el: HTMLElement, view: DetailView, scrollTop: number): void {
  view.scrollTop = scrollTop;
  view.refs.scroll.scrollTop = scrollTop;
  setData(el, 'scrollTop', String(scrollTop));
  setData(el, 'restoreScrollTop', String(scrollTop));
  if (view.scrollFrame !== undefined) cancelAnimationFrame(view.scrollFrame);
  const restore = (): boolean => {
    if (views.get(el) !== view) return false;
    if (!readingVisible(view)) {
      delete el.dataset.restoreScrollTop;
      view.scrollFrame = undefined;
      return false;
    }
    view.refs.scroll.scrollTop = scrollTop;
    return true;
  };
  view.scrollFrame = requestAnimationFrame(() => {
    if (!restore()) return;
    view.scrollFrame = requestAnimationFrame(() => {
      if (!restore()) return;
      view.scrollTop = view.refs.scroll.scrollTop;
      setData(el, 'scrollTop', String(view.scrollTop));
      delete el.dataset.restoreScrollTop;
      view.scrollFrame = undefined;
    });
  });
}

export function renderDetail(
  el: HTMLElement,
  info: AssetInfo,
  state: AssetState | undefined,
  buttons: DetailButton[],
  onClose: () => void,
  sourceLabel = '数据源',
  health?: DetailHealth,
  navigation?: DetailNavigation
): void {
  let view = views.get(el);
  const previous = view;
  const changedAsset = view !== undefined && view.id !== info.id;
  const initial = !view || changedAsset;
  if (initial) {
    if (view?.scrollFrame !== undefined) cancelAnimationFrame(view.scrollFrame);
    if (changedAsset) {
      delete el.dataset.detailFeedback;
      delete el.dataset.detailFeedbackKind;
      delete el.dataset.restoreScrollTop;
      setData(el, 'scrollTop', '0');
      setData(el, 'metaOpen', 'false');
    }
    view = {
      id: info.id, refs: createRefs(el), stateRows: new Map(), metricRows: new Map(), metaRows: new Map(), actionButtons: [],
      buttons, onClose, disabled: false, actionNote: '', feedback: el.dataset.detailFeedback ?? '',
      feedbackKind: el.dataset.detailFeedbackKind === 'error' ? 'error' : 'status', busy: new Set(), commandToken: 0, closed: false,
      expanded: !window.matchMedia(MOBILE_DETAIL).matches, scrollTop: readPosition(el.dataset.scrollTop) ?? 0
    };
    views.set(el, view);
    if (!previous) installEvents(el);
    view.refs.meta.open = el.dataset.metaOpen === 'true';
  }
  // Always refresh command references, including when the visible action signature is unchanged.
  const current = view!;
  current.buttons = buttons;
  current.onClose = onClose;
  current.navigation = navigation;
  current.closed = false;
  const { refs } = current;
  refs.navigation.hidden = !navigation;
  refs.trend.hidden = !navigation?.onTrend;
  refs.returnResult.hidden = !navigation?.returnLabel || !navigation.onReturn;
  setText(refs.returnResult, navigation?.returnLabel ?? '');
  const pendingScroll = current.scrollFrame !== undefined;
  if (!initial) rememberScroll(el, current);
  const scrollTop = current.scrollTop;
  syncSummary(el, current);
  if (current.type !== info.type) {
    refs.typeIcon.innerHTML = icon(ASSET_ICON[info.type] ?? 'sensor');
    setText(refs.type, ASSET_TYPE_NAME[info.type] ?? '设备');
    refs.actions.classList.toggle('elevator-actions', info.type === 'elevator');
    current.type = info.type;
  }
  setText(refs.name, info.name);
  setAttribute(refs.name, 'title', info.name);
  setText(refs.id, info.id);
  setText(refs.location, [info.buildingName, floorLabel(info.floorIdx), info.roomName].filter(Boolean).join(' · '));
  setText(refs.source, sourceLabel);
  setAttribute(refs.source, 'title', `设备状态来源：${sourceLabel}`);
  const quality = presentDataQuality({
    state,
    freshness: state ? { ...health, synced: health?.synced !== false } : undefined,
    source: health?.source,
    sourceContext: 'detail'
  });
  const status: DetailStatus = health?.synced !== false && state && VALID_DETAIL_STATUSES.has(state.status) ? state.status : 'unknown';
  if (current.status !== status) {
    refs.status.className = `d-status st-${status}`;
    refs.statusIcon.innerHTML = icon(status === 'online' ? 'check' : status === 'warning' || status === 'alarm' ? 'warning' : 'clock');
    setText(refs.statusText, presentStatus(status, '状态待同步'));
    current.status = status;
  }
  const sourceQuality = health?.source.kind === 'mock' ? '本地模拟 · 状态仅供演示'
    : [quality.sourceLabel, quality.sourceError].filter(Boolean).join(' · ');
  setText(refs.health, [sourceQuality, health?.stale ? '状态已过期' : '', health?.capabilities?.readOnly ? health.capabilities.reason ?? '只读接入，设备操作已停用' : ''].filter(Boolean).join(' · '));
  let reception = el.querySelector<HTMLElement>('[data-reception-time]');
  if (!reception) { reception = document.createElement('p'); reception.dataset.receptionTime = ''; reception.className='d-health'; refs.updated.after(reception); }
  reception.textContent = health?.synced && health.receivedAtMs !== undefined ? '有效接收时间：' + new Date(health.receivedAtMs).toLocaleString('zh-CN', {hour12:false}) : '有效接收时间：尚未同步';
  refs.health.hidden = !refs.health.textContent;
  const timestamp = quality.timestamp;
  setText(refs.updatedLabel, timestamp.datetime
    ? timestamp.kind === 'device' ? '更新于' : '接收于'
    : timestamp.text);
  if (timestamp.datetime) {
    if (!refs.time) {
      refs.time = document.createElement('time');
      refs.updated.append(refs.time);
    }
    setAttribute(refs.time, 'datetime', timestamp.datetime);
    setAttribute(refs.time, 'title', timestamp.title ?? null);
    setText(refs.time, timestamp.clock ?? timestamp.text);
  } else {
    refs.time?.remove();
    refs.time = undefined;
  }
  refs.stateNote.hidden = Boolean(state && status !== 'unknown');
  const fields: Field[] = [];
  if (state?.on !== undefined) fields.push({ key: 'on', label: info.type === 'light' ? '照明状态' : '开关状态', value: state.on ? '已开启' : '已关闭' });
  if (state?.open !== undefined) fields.push({ key: 'open', label: info.type === 'door' ? '门体状态' : info.type === 'hydrant' ? '箱门状态' : '开合状态', value: state.open ? '已打开' : '已关闭' });
  if (state?.occupied !== undefined) fields.push({ key: 'occupied', label: '使用状态', value: state.occupied ? '使用中' : '空闲' });
  const metrics = Object.entries(state?.metrics ?? {}).map(([label, value]) => ({ key: label, label, value: formatMetric(label, value) }));
  const primaryFields = info.type === 'elevator' ? metrics.filter(field => field.key === '楼层' || field.key === '状态') : fields.slice(0, 1);
  const primary = status === 'unknown' ? [] : primaryFields.length ? primaryFields : metrics.slice(0, 1);
  setText(refs.primaryState, primary.map(field => `${field.label}：${field.value}`).join(' · '));
  refs.primaryState.hidden = !primary.length;
  syncRows(refs.stateRows, current.stateRows, fields, 'kv state-row');
  syncRows(refs.metricRows, current.metricRows, metrics, 'kv state-row d-metric-row', info.type === 'elevator' ? '楼层' : undefined);
  // Empty live sections leave the scroll layout, but their cached containers can be reused.
  if (metrics.length) {
    if (refs.metricSection.parentElement !== refs.scroll) refs.scroll.insertBefore(refs.metricSection, refs.meta);
  } else refs.metricSection.remove();
  if (fields.length) {
    if (refs.stateSection.parentElement !== refs.scroll) refs.scroll.insertBefore(refs.stateSection, metrics.length ? refs.metricSection : refs.meta);
  } else refs.stateSection.remove();
  const meta = Object.entries(info.meta ?? {})
    .filter(([label, value]) => !INTERNAL_META.has(label) && !(label === '编号' && String(value) === info.id))
    .map(([label, value]) => ({ key: `meta:${label}`, label, value: String(value) }));
  if (info.name.length > 24) meta.unshift({ key: 'name', label: '设备名称', value: info.name });
  const metaSignature = JSON.stringify(meta);
  if (current.metaSignature !== metaSignature) {
    syncRows(refs.metaRows, current.metaRows, meta, 'kv');
    setText(refs.metaHint, `${meta.length} 项`);
    refs.meta.hidden = !meta.length;
    refs.emptyMeta.hidden = Boolean(meta.length);
    current.metaSignature = metaSignature;
  }
  const actionsSignature = JSON.stringify({ t: info.type, labels: buttons.map(button => [button.label, button.kind ?? '']) });
  if (current.actionsSignature !== actionsSignature) {
    while (current.actionButtons.length > buttons.length) current.actionButtons.pop()!.remove();
    buttons.forEach((action, index) => {
      let button = current.actionButtons[index];
      if (!button) {
        button = document.createElement('button');
        button.type = 'button';
        button.dataset.act = String(index);
        current.actionButtons.push(button);
        refs.actions.append(button);
      }
      setText(button, action.label);
      setAttribute(button, 'class', `btn${action.kind === 'primary' || action.kind === 'warn' ? ` ${action.kind}` : ''}`);
    });
    current.actionsSignature = actionsSignature;
    setData(el, 'actionsSig', actionsSignature);
  }
  const unavailable = health && health.source.status !== 'connected';
  const readOnly = health?.capabilities?.readOnly;
  current.disabled = status === 'unknown' || status === 'offline' || sourceLabel === '未连接' || Boolean(unavailable || health?.stale || health?.pending || readOnly);
  current.actionNote = sourceLabel === '未连接' ? '数据源未连接'
    : readOnly ? health?.capabilities?.reason ?? '只读接入，设备操作已停用'
      : unavailable ? `${health.source.status === 'degraded' ? '来源异常' : health.source.status === 'connecting' ? '正在连接' : health.source.status === 'stopped' ? '连接已停止' : '未连接'}，操作已停用`
        : status === 'unknown' ? '等待设备状态同步'
          : status === 'offline' ? '设备离线，操作已停用'
            : health?.stale ? '状态已过期，等待新数据'
              : health?.pending ? '等待上一条命令响应'
                : info.type === 'elevator' ? '选择目标楼层' : `指令发送至${sourceLabel}`;
  syncActions(current);
  setData(el, 'metaOpen', String(refs.meta.open));
  setData(el, 'scrollTop', String(scrollTop));
  if (current.expanded || !window.matchMedia(MOBILE_DETAIL).matches) {
    refs.scroll.scrollTop = scrollTop;
    // Restore seeded positions after mounting, but never submit hidden native zero or
    // queue a default zero that could overwrite someone who immediately starts reading.
    if ((initial && scrollTop > 0) || pendingScroll) restoreScroll(el, current, scrollTop);
  }
}
