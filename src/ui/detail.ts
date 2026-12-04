/** Asset inspector. Parent-owned commands and state subscriptions remain unchanged. */
import type { AssetInfo, AssetState, AssetType } from '../data/types';
import { ASSET_TYPE_NAME, floorLabel } from '../data/types';
import { escapeHtml } from './html';
import { icon, type IconName } from './icons';
import { setRollingText } from './motion';

export interface DetailButton {
  label: string;
  kind?: 'primary' | 'warn';
  run: () => void;
}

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
const row = (label: string, value: unknown, state = false, className = ''): string =>
  `<div class="kv${state ? ' state-row' : ''}${className ? ` ${className}` : ''}"><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(value)}</dd></div>`;

export function renderDetail(
  el: HTMLElement,
  info: AssetInfo,
  state: AssetState | undefined,
  buttons: DetailButton[],
  onClose: () => void,
  sourceLabel = '数据源'
): void {
  const previousFloor = [...el.querySelectorAll<HTMLElement>('.d-metric-row')].find(row => row.querySelector('dt')?.textContent === '楼层')?.querySelector('dd')?.textContent ?? undefined;
  const active = el.contains(document.activeElement) ? document.activeElement as HTMLElement : null;
  const focusedAction = active?.dataset.act;
  const focusedClose = active?.classList.contains('d-close');
  const focusedMeta = active?.classList.contains('d-meta-summary');
  const scrollContainer = el.querySelector<HTMLElement>('.d-scroll');
  const pendingScrollTop = Number(el.dataset.restoreScrollTop);
  const scrollTop = Number.isFinite(pendingScrollTop) ? pendingScrollTop : scrollContainer?.scrollTop ?? Number(el.dataset.scrollTop ?? 0);
  const metaOpen = el.querySelector<HTMLDetailsElement>('.d-meta-details')?.open ?? el.dataset.metaOpen === 'true';
  const status: DetailStatus = state && Object.hasOwn(STATUS_TEXT, state.status) ? state.status : 'unknown';
  const typeIcon = ASSET_ICON[info.type] ?? 'sensor';
  const statusIcon: IconName = status === 'online' ? 'check' : status === 'warning' || status === 'alarm' ? 'warning' : 'clock';
  const stateRows: string[] = [];
  const feedbackText = el.dataset.detailFeedback ?? '';
  const feedbackKind = el.dataset.detailFeedbackKind ?? 'status';
  const updated = formatUpdated(state?.ts);
  const actionDisabled = !state || state.status === 'offline' || sourceLabel === '未连接';
  if (state?.on !== undefined) {
    stateRows.push(row(info.type === 'light' ? '照明状态' : '开关状态', state.on ? '已开启' : '已关闭', true));
  }
  if (state?.open !== undefined) {
    const label = info.type === 'door' ? '门体状态' : info.type === 'hydrant' ? '箱门状态' : '开合状态';
    stateRows.push(row(label, state.open ? '已打开' : '已关闭', true));
  }
  if (state?.occupied !== undefined) {
    stateRows.push(row('使用状态', state.occupied ? '使用中' : '空闲', true));
  }
  const metaRows = Object.entries(info.meta ?? {})
    .filter(([label, value]) => !INTERNAL_META.has(label) && !(label === '编号' && String(value) === info.id))
    .map(([label, value]) => row(label, value));
  if (info.name.length > 24) metaRows.unshift(row('设备名称', info.name));
  const metricRows = Object.entries(state?.metrics ?? {})
    .map(([label, value]) => row(label, formatMetric(label, value), true, 'd-metric-row'));
  const location = [info.buildingName, floorLabel(info.floorIdx), info.roomName].filter(Boolean).join(' · ');
  const actionNote = sourceLabel === '未连接'
    ? '数据源未连接'
    : !state
      ? '等待设备状态同步'
      : state.status === 'offline'
        ? '设备离线，操作已停用'
        : info.type === 'elevator' ? '选择目标楼层' : `指令发送至${sourceLabel}`;
  const actionsHtml = buttons.length ? `<section class="d-action-section" aria-label="设备操作"><div class="d-action-heading"><h3>设备操作</h3><span class="d-action-note">${escapeHtml(actionNote)}</span></div><div class="d-actions${info.type === 'elevator' ? ' elevator-actions' : ''}">${buttons.map((button, index) => `<button type="button" class="btn ${button.kind === 'primary' || button.kind === 'warn' ? button.kind : ''}" data-act="${index}"${actionDisabled ? ' disabled aria-disabled="true"' : ''}>${escapeHtml(button.label)}</button>`).join('')}</div><p class="d-action-feedback${feedbackKind === 'error' ? ' is-error' : ''}" role="${feedbackKind === 'error' ? 'alert' : 'status'}" aria-live="${feedbackKind === 'error' ? 'assertive' : 'polite'}"${feedbackText ? '' : ' hidden'}>${escapeHtml(feedbackText)}</p></section>` : '';
  // Buttons never depend on live state (labels/order fixed per asset type) except `disabled`.
  // Signature excludes disabled/feedback so an in-transit elevator's once-a-second telemetry
  // tick does not tear down and recreate the floor buttons a user or test is mid-click on.
  const actionsSig = JSON.stringify({ t: info.type, n: buttons.length, labels: buttons.map(b => b.label + '|' + (b.kind ?? '')) });
  const prevActionsSig = el.dataset.actionsSig;
  const prevActionsNode = el.querySelector<HTMLElement>('.d-action-section');
  el.classList.add('detail-card');
  el.dataset.scrollTop = String(scrollTop);
  el.dataset.restoreScrollTop = String(scrollTop);
  el.dataset.metaOpen = String(metaOpen);
  el.dataset.actionsSig = actionsSig;
  el.innerHTML = `
    <div class="d-head">
      <span class="d-type-icon">${icon(typeIcon)}</span>
      <div class="d-heading"><p class="d-type">${escapeHtml(ASSET_TYPE_NAME[info.type] ?? '设备')}</p><h2 title="${escapeHtml(info.name)}">${escapeHtml(info.name)}</h2></div>
      <button type="button" class="icon-btn d-close" aria-label="关闭设备详情" title="关闭设备详情">${icon('close')}</button>
    </div>
    <div class="d-context">
      <p class="d-id"><span>设备编号</span><code>${escapeHtml(info.id)}</code></p>
      <p class="d-location">${icon('pin')}<span>${escapeHtml(location)}</span></p>
      <div class="d-status-line">
        <p class="d-status st-${status}" aria-live="polite">${icon(statusIcon)}<span>${STATUS_TEXT[status]}</span></p>
        <span class="d-source" title="设备状态来源">${escapeHtml(sourceLabel)}</span>
      </div>
      <p class="d-updated" aria-live="polite">${updated.datetime ? `<time datetime="${updated.datetime}">${escapeHtml(updated.text)}</time>` : escapeHtml(updated.text)}</p>
    </div>
    <div class="d-scroll">
      ${!state ? '<p class="d-state-note" role="status">尚未收到设备状态，档案信息仍可查看。</p>' : ''}
      ${stateRows.length ? `<section class="d-section" aria-label="设备状态"><h3>当前状态</h3><dl>${stateRows.join('')}</dl></section>` : ''}
      ${metricRows.length ? `<section class="d-section" aria-label="运行参数"><h3>运行参数</h3><dl>${metricRows.join('')}</dl></section>` : ''}
      ${metaRows.length ? `<details class="d-meta-details"${metaOpen ? ' open' : ''}><summary class="d-meta-summary"><span>设备档案</span><span class="d-meta-hint">${metaRows.length} 项</span></summary><dl>${metaRows.join('')}</dl></details>` : '<p class="empty-state">暂无补充参数</p>'}
    </div>
      ${actionsHtml}
  `;
  // If the action button set is unchanged from the previous render, swap the freshly built
  // `.d-action-section` out for the previous one so the actual button DOM nodes stay stable
  // across ticks (telemetry re-renders this card ~1/s; recreating buttons breaks mid-click
  // interactions and automation waiting on element stability).
  let reusedActions = false;
  if (prevActionsSig !== undefined && prevActionsSig === actionsSig && prevActionsNode) {
    const freshActions = el.querySelector<HTMLElement>('.d-action-section');
    if (freshActions) {
      freshActions.replaceWith(prevActionsNode);
      prevActionsNode.querySelectorAll<HTMLButtonElement>('button[data-act]').forEach((button, index) => {
        const disabled = buttons.length ? actionDisabled : false;
        button.disabled = disabled;
        if (disabled) button.setAttribute('aria-disabled', 'true'); else button.removeAttribute('aria-disabled');
        void index;
      });
      const note = prevActionsNode.querySelector<HTMLElement>('.d-action-note');
      if (note) note.textContent = actionNote;
      const feedback = prevActionsNode.querySelector<HTMLElement>('.d-action-feedback');
      if (feedback) {
        feedback.textContent = feedbackText;
        feedback.classList.toggle('is-error', feedbackKind === 'error');
        feedback.setAttribute('role', feedbackKind === 'error' ? 'alert' : 'status');
        feedback.setAttribute('aria-live', feedbackKind === 'error' ? 'assertive' : 'polite');
        feedback.hidden = !feedbackText;
      }
      reusedActions = true;
    }
  }
  if (info.type === 'elevator' && previousFloor !== undefined) {
    const floor = [...el.querySelectorAll<HTMLElement>('.d-metric-row')].find(row => row.querySelector('dt')?.textContent === '楼层')?.querySelector('dd');
    if (floor) setRollingText(floor, floor.textContent ?? '', previousFloor);
  }

  el.querySelector<HTMLButtonElement>('.d-close')!.addEventListener('click', onClose);
  el.querySelector<HTMLDetailsElement>('.d-meta-details')?.addEventListener('toggle', (event) => {
    el.dataset.metaOpen = String((event.currentTarget as HTMLDetailsElement).open);
  });
  el.querySelector<HTMLElement>('.d-scroll')?.addEventListener('scroll', (event) => {
    if (!el.dataset.restoreScrollTop) el.dataset.scrollTop = String((event.currentTarget as HTMLElement).scrollTop);
  }, { passive: true });
  if (!reusedActions) el.querySelectorAll<HTMLButtonElement>('button[data-act]').forEach((button) => {
    button.addEventListener('click', () => {
      const action = buttons[Number(button.dataset.act)];
      if (!action || button.disabled) return;
      const feedback = el.querySelector<HTMLElement>('.d-action-feedback');
      const message = `已调用：${action.label}`;
      el.dataset.detailFeedback = message;
      el.dataset.detailFeedbackKind = 'status';
      if (feedback) {
        feedback.textContent = message;
        feedback.classList.remove('is-error');
        feedback.setAttribute('role', 'status');
        feedback.setAttribute('aria-live', 'polite');
        feedback.hidden = false;
      }
      button.disabled = true;
      button.setAttribute('aria-busy', 'true');
      try {
        action.run();
      } catch (error) {
        const errorMessage = error instanceof Error ? `操作未完成：${error.message}` : '操作未完成，请重试。';
        el.dataset.detailFeedback = errorMessage;
        el.dataset.detailFeedbackKind = 'error';
        const currentFeedback = el.querySelector<HTMLElement>('.d-action-feedback');
        if (currentFeedback) {
          currentFeedback.textContent = errorMessage;
          currentFeedback.classList.add('is-error');
          currentFeedback.setAttribute('role', 'alert');
          currentFeedback.setAttribute('aria-live', 'assertive');
          currentFeedback.hidden = false;
        }
      } finally {
        if (button.isConnected) {
          button.disabled = false;
          button.removeAttribute('aria-busy');
        }
      }
    });
  });

  // State subscriptions re-render this node. Keep the keyboard on the same real control.
  if (focusedAction !== undefined) el.querySelector<HTMLButtonElement>(`button[data-act="${focusedAction}"]`)?.focus({ preventScroll: true });
  else if (focusedClose) el.querySelector<HTMLButtonElement>('.d-close')?.focus({ preventScroll: true });
  else if (focusedMeta) el.querySelector<HTMLElement>('.d-meta-summary')?.focus({ preventScroll: true });
  const nextScroll = el.querySelector<HTMLElement>('.d-scroll');
  if (nextScroll) {
    nextScroll.scrollTop = scrollTop;
    requestAnimationFrame(() => {
      nextScroll.scrollTop = scrollTop;
      requestAnimationFrame(() => {
        if (!nextScroll.isConnected) return;
        nextScroll.scrollTop = scrollTop;
        el.dataset.scrollTop = String(scrollTop);
        delete el.dataset.restoreScrollTop;
      });
    });
  }
}
