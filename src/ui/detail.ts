/** Asset inspector. Parent-owned commands and state subscriptions remain unchanged. */
import type { AssetInfo, AssetState, AssetType, CommandReceipt, CommandReturn, SourceHealth } from '../data/types';
import { ASSET_TYPE_NAME, floorLabel } from '../data/types';
import { icon, type IconName } from './icons';
import { setRollingText } from './motion';
import type { SensorMetricFreshness } from '../data/sensor-readings';

export interface DetailButton {
  label: string;
  kind?: 'primary' | 'warn';
  run: () => CommandReturn;
}

export interface DetailHealth {
  source: SourceHealth;
  receivedAtMs?: number;
  synced?: boolean;
  stale?: boolean;
  pending?: boolean;
  sensorMetrics?: ReadonlyMap<string, SensorMetricFreshness>;
}

const SOURCE_STATUS_TEXT: Record<SourceHealth['status'], string> = {
  idle: '尚未连接', connecting: '正在连接', connected: '已连接', degraded: '连接中断', stopped: '连接已停止'
};

const STATUS_TEXT = {
  online: '在线', offline: '离线', warning: '告警', alarm: '报警', unknown: '状态待同步'
};
type DetailStatus = keyof typeof STATUS_TEXT;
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
const formatUpdated = (ts: number | undefined): { text: string; datetime?: string } => {
  if (ts === undefined || ts === 0) return { text: '暂无更新时间' };
  if (!Number.isFinite(ts) || ts < 0) return { text: '更新时间不可用' };
  const date = new Date(ts * 1000);
  if (!Number.isFinite(date.getTime())) return { text: '更新时间不可用' };
  return {
    text: `更新于 ${date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit' })}`,
    datetime: date.toISOString()
  };
};

type Field = { key: string; label: string; value: string };
type FieldRow = { el: HTMLElement; label: HTMLElement; value: HTMLElement };
interface DetailRefs {
  typeIcon: HTMLElement;
  type: HTMLElement;
  name: HTMLElement;
  close: HTMLButtonElement;
  id: HTMLElement;
  location: HTMLElement;
  focus: HTMLButtonElement;
  status: HTMLElement;
  statusIcon: HTMLElement;
  statusText: HTMLElement;
  source: HTMLElement;
  health: HTMLElement;
  updated: HTMLElement;
  time?: HTMLTimeElement;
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
  onFocus?: () => void;
  disabled: boolean;
  actionNote: string;
  feedback: string;
  feedbackKind: 'status' | 'error';
  busy: Set<HTMLButtonElement>;
  commandToken: number;
  closed: boolean;
  scrollFrame?: number;
}
const views = new WeakMap<HTMLElement, DetailView>();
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
  el.innerHTML = `
    <div class="d-head">
      <span class="d-type-icon"></span>
      <div class="d-heading"><p class="d-type"></p><h2></h2></div>
      <button type="button" class="icon-btn d-close" aria-label="关闭设备详情" title="关闭设备详情">${icon('close')}</button>
    </div>
    <div class="d-context">
      <p class="d-id"><span>设备编号</span><code></code></p>
      <div class="d-location">${icon('pin')}<span class="d-location-text"></span><button type="button" class="d-focus" aria-label="聚焦到该设备" title="聚焦镜头到该设备" hidden>${icon('focus')}<span>聚焦</span></button></div>
      <div class="d-status-line">
        <p class="d-status" aria-live="polite"><span class="d-status-icon" aria-hidden="true"></span><span class="d-status-text"></span></p>
        <span class="d-source" title="设备状态来源"></span>
      </div>
      <p class="d-health" role="status" hidden></p>
      <p class="d-updated" aria-live="polite"></p>
    </div>
    <div class="d-scroll">
      <p class="d-state-note" role="status" hidden>尚未收到设备状态，档案信息仍可查看。</p>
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
    id: get('.d-id code'), location: get('.d-location-text'), focus: get<HTMLButtonElement>('.d-focus'),
    status: get('.d-status'), statusIcon: get('.d-status-icon'),
    statusText: get('.d-status-text'), source: get('.d-source'), health: get('.d-health'), updated: get('.d-updated'), scroll: get('.d-scroll'),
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

function installEvents(el: HTMLElement): void {
  // The element owns exactly one delegation; neither buttons nor telemetry close over old callbacks.
  el.addEventListener('click', event => {
    const view = views.get(el);
    const button = event.target instanceof Element ? event.target.closest<HTMLButtonElement>('button') : null;
    if (!view || !button || !el.contains(button)) return;
    if (button === view.refs.close) {
      view.closed = true;
      view.commandToken++;
      view.busy.clear();
      syncActions(view);
      view.onClose();
      return;
    }
    if (button === view.refs.focus) {
      view.onFocus?.();
      return;
    }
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
    if (view && event.target === view.refs.scroll && el.dataset.restoreScrollTop === undefined) {
      setData(el, 'scrollTop', String(view.refs.scroll.scrollTop));
    }
  }, { capture: true, passive: true });
}

function restoreScroll(el: HTMLElement, view: DetailView, scrollTop: number): void {
  view.refs.scroll.scrollTop = scrollTop;
  setData(el, 'scrollTop', String(scrollTop));
  setData(el, 'restoreScrollTop', String(scrollTop));
  if (view.scrollFrame !== undefined) cancelAnimationFrame(view.scrollFrame);
  const restore = (): boolean => {
    if (views.get(el) !== view) return false;
    view.refs.scroll.scrollTop = scrollTop;
    return true;
  };
  view.scrollFrame = requestAnimationFrame(() => {
    if (!restore()) return;
    view.scrollFrame = requestAnimationFrame(() => {
      if (!restore()) return;
      setData(el, 'scrollTop', String(view.refs.scroll.scrollTop));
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
  onFocus?: () => void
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
      buttons, onClose, onFocus, disabled: false, actionNote: '', feedback: el.dataset.detailFeedback ?? '',
      feedbackKind: el.dataset.detailFeedbackKind === 'error' ? 'error' : 'status', busy: new Set(), commandToken: 0, closed: false
    };
    views.set(el, view);
    if (!previous) installEvents(el);
    view.refs.meta.open = el.dataset.metaOpen === 'true';
  }
  // Always refresh command references, including when the visible action signature is unchanged.
  const current = view!;
  current.buttons = buttons;
  current.onClose = onClose;
  current.onFocus = onFocus;
  current.closed = false;
  const { refs } = current;
  refs.focus.hidden = !onFocus;
  const pendingScroll = readPosition(el.dataset.restoreScrollTop);
  const scrollTop = initial ? readPosition(el.dataset.scrollTop) ?? 0 : pendingScroll ?? refs.scroll.scrollTop;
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
  const status: DetailStatus = health?.synced !== false && state && Object.hasOwn(STATUS_TEXT, state.status) ? state.status : 'unknown';
  if (current.status !== status) {
    refs.status.className = `d-status st-${status}`;
    refs.statusIcon.innerHTML = icon(status === 'online' ? 'check' : status === 'warning' || status === 'alarm' ? 'warning' : 'clock');
    setText(refs.statusText, STATUS_TEXT[status]);
    current.status = status;
  }
  const connectionText = health?.source.kind === 'mock'
    ? '本地模拟 · 状态仅供演示'
    : health ? [SOURCE_STATUS_TEXT[health.source.status], health.source.error].filter(Boolean).join(' · ') : '';
  setText(refs.health, [connectionText, health?.stale ? '状态已过期' : ''].filter(Boolean).join(' · '));
  refs.health.hidden = !refs.health.textContent;
  const received = state !== undefined && state.ts === undefined && health?.synced !== false && health?.receivedAtMs !== undefined;
  const updated = formatUpdated(received ? health.receivedAtMs! / 1000 : state?.ts);
  if (received) updated.text = updated.text.replace('更新于', '接收于');
  if (updated.datetime) {
    if (!refs.time) {
      refs.time = document.createElement('time');
      refs.updated.replaceChildren(refs.time);
    }
    setAttribute(refs.time, 'datetime', updated.datetime);
    setText(refs.time, updated.text);
  } else {
    setText(refs.updated, updated.text);
    refs.time = undefined;
  }
  refs.stateNote.hidden = Boolean(state && status !== 'unknown');
  const fields: Field[] = [];
  if (state?.on !== undefined) fields.push({ key: 'on', label: info.type === 'light' ? '照明状态' : '开关状态', value: state.on ? '已开启' : '已关闭' });
  if (state?.open !== undefined) fields.push({ key: 'open', label: info.type === 'door' ? '门体状态' : info.type === 'hydrant' ? '箱门状态' : '开合状态', value: state.open ? '已打开' : '已关闭' });
  if (state?.occupied !== undefined) fields.push({ key: 'occupied', label: '使用状态', value: state.occupied ? '使用中' : '空闲' });
  const metrics = Object.entries(state?.metrics ?? {}).map(([label, raw]) => {
    const value = formatMetric(label, raw);
    const sample = health?.sensorMetrics?.get(label);
    if (!sample) return { key: label, label, value };
    const time = sample.sourceTsSec === undefined
      ? formatUpdated(sample.receivedAtMs / 1000).text.replace('更新于', '接收于')
      : formatUpdated(sample.sourceTsSec).text.replace('更新于', '采样于');
    const notes = [
      sample.status === 'stale' ? '已过期' : '',
      sample.sourceTsSec === undefined ? '采样时间未知' : '',
      time
    ].filter(Boolean);
    return { key: label, label, value: [value, ...notes].join(' · ') };
  });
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
  current.disabled = status === 'unknown' || status === 'offline' || sourceLabel === '未连接' || Boolean(unavailable || health?.stale || health?.pending);
  current.actionNote = sourceLabel === '未连接' ? '数据源未连接'
    : unavailable ? `数据源${health.source.status === 'degraded' ? '连接中断' : health.source.status === 'connecting' ? '正在连接' : '未连接'}，操作已停用`
      : status === 'unknown' ? '等待设备状态同步'
        : status === 'offline' ? '设备离线，操作已停用'
          : health?.stale ? '状态已过期，等待新数据'
            : health?.pending ? '等待上一条命令响应'
              : info.type === 'elevator' ? '选择目标楼层' : `指令发送至${sourceLabel}`;
  syncActions(current);
  setData(el, 'metaOpen', String(refs.meta.open));
  refs.scroll.scrollTop = scrollTop;
  setData(el, 'scrollTop', String(scrollTop));
  // Restore seeded positions after mounting, but do not queue a default zero that could
  // overwrite a user who starts reading before the next animation frame.
  if ((initial && scrollTop > 0) || pendingScroll !== undefined) restoreScroll(el, current, scrollTop);
}
