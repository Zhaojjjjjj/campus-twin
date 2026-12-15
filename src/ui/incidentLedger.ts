import { mountCollectorTools } from './collectorTools';
import { escapeHtml as h } from './html';
import type { SessionEvent } from '../data/events';
import { formatLocation, operationsRequest, showOperationError, type AssetLocation } from './operations';
export type SharedEvent = SessionEvent & {
  sourceKey: string;
  externalId: string;
  location: AssetLocation | null;
  createdAtMs: number;
};
interface Entry {
  event: SharedEvent;
  claim: { claimedBy: string; team: string; claimedAtMs: number } | null;
  overdue: boolean;
  dueAtMs: number;
}
export interface IncidentView {
  offset: number;
  filter: 'all' | 'overdue';
  id: string;
  pinned?: boolean;
}
interface Detail extends Entry {
  currentLocation: AssetLocation | null;
  canClaim: boolean;
  orders: { id: string; title: string }[];
  timeline: { atMs: number; title: string; deviceMs?: number; detail?: string }[];
}
const stamp = (ms: number) => new Date(ms).toLocaleString('zh-CN', { hour12: false });
const receipt = (e: Entry) =>
  e.claim
    ? '已签收 · ' + [e.claim.team, e.claim.claimedBy].filter(Boolean).join(' · ')
    : e.overdue
      ? '超时未签收'
      : '未签收';
function timeline(d: Detail) {
  return (
    '<ol class="order-history">' +
    d.timeline
      .map(
        (row) =>
          `<li><b>${h(row.title)}</b> · ${h(stamp(row.atMs))}${row.deviceMs != null ? '<p>设备时间 ' + h(stamp(row.deviceMs)) + '</p>' : ''}<p>${h(row.detail)}</p></li>`
      )
      .join('') +
    '</ol>'
  );
}
export async function showIncidentTimeline(node: HTMLElement, id: string) {
  try {
    const d = await operationsRequest<Detail>('incidents/' + encodeURIComponent(id));
    node.innerHTML = timeline(d);
  } catch (error) {
    node.textContent = (error as Error).message;
  }
}
export function mountIncidentLedger(
  pane: HTMLElement,
  onDraft: (e: SharedEvent) => void,
  onOrder: (id: string) => void,
  login: () => void,
  view: IncidentView,
  locate: (eventId: string, modelId: string) => void,
  models: ReadonlyMap<string, unknown>
) {
  const controller = new AbortController(),
    signal = controller.signal;
  let offset = view.offset,
    id = view.id,
    selected: Detail | undefined,
    version = 0,
    requestNo = 0;
  pane.innerHTML =
    '<h3>共享事件台账</h3><section data-collector-tools></section><p data-source></p><label class="workspace-field">事件范围<select data-filter><option value="all">全部共享事件</option><option value="overdue">超时未签收（等待最久优先）</option></select></label><p role="status"></p><div data-list></div><div class="workspace-row-actions"><button class="workspace-button" data-prev>上一页</button><button class="workspace-button" data-next>下一页</button></div><section data-detail></section><form class="order-form" hidden><label class="workspace-field">签收班组（可选）<input maxlength="80" name="team"></label><button class="workspace-button workspace-primary">签收事件</button></form><p role="alert"></p>';
  mountCollectorTools(pane.querySelector<HTMLElement>('[data-collector-tools]')!, signal);
  const list = pane.querySelector<HTMLElement>('[data-list]')!,
    detail = pane.querySelector<HTMLElement>('[data-detail]')!,
    form = pane.querySelector('form')!;
  const notice = pane.querySelector<HTMLElement>('[role=status]')!,
    errorNode = pane.querySelector<HTMLElement>('[role=alert]')!;
  const filter = pane.querySelector<HTMLSelectElement>('[data-filter]')!;
  filter.value = view.filter;
  filter.onchange = () => {
    view.filter = filter.value === 'overdue' ? 'overdue' : 'all';
    offset = view.offset = 0;
    view.id = '';
    view.pinned = false;
    id = '';
    selected = undefined;
    form.hidden = true;
    detail.replaceChildren();
    void refresh();
  };
  async function select(key: string) {
    view.id = key;
    const seq = ++version;
    if (id !== key) {
      id = key;
      selected = undefined;
      form.hidden = true;
      form.reset();
      detail.textContent = '';
    }
    if (!id) return;
    try {
      const d = await operationsRequest<Detail>('incidents/' + encodeURIComponent(key), signal);
      if (signal.aborted || seq !== version) return;
      selected = d;
      const e = d.event,
        html = `<h4>${h(e.title)}</h4><p>事件编号 ${h(e.id)}</p><p>${h([e.sourceKey, e.externalId, e.assetId].filter(Boolean).join(' · '))}</p><p>${h(receipt(d))} · 签收期限 ${h(stamp(d.dueAtMs))}</p>
        <p>发生位置 ${h(formatLocation(e.location) || '未登记')}</p><p>当前位置 ${h(formatLocation(d.currentLocation) || '未绑定')}</p>
        ${d.currentLocation?.modelId && models.has(d.currentLocation.modelId) ? '<button class="workspace-button" data-locate>定位设备</button>' : ''}
        ${d.canClaim && !d.orders.length && e.assetId ? '<button class="workspace-button" data-draft>从事件派单</button>' : ''}
        ${!e.assetId ? '<p>发生时没有绑定实物资产</p>' : ''}
        ${d.orders.map((o) => '<button class="workspace-button" data-order="' + h(o.id) + '">查看关联工单</button>').join('')}<h4>事件时间线</h4>${timeline(d)}`;
      if (detail.innerHTML !== html) detail.innerHTML = html;
      form.hidden = !d.canClaim || !!d.claim;
    } catch (error) {
      if (!signal.aborted && seq === version) showOperationError(errorNode, error, login);
    }
  }
  async function refresh(): Promise<void> {
    const seq = ++requestNo;
    try {
      const r = await operationsRequest<{
        incidents: Entry[];
        canClaim: boolean;
        hasMore: boolean;
        health: { configured: boolean; connected: boolean; source: string; lastError?: string };
      }>('incidents?offset=' + offset + '&filter=' + view.filter, signal);
      if (signal.aborted || seq !== requestNo) return;
      errorNode.replaceChildren();
      pane.querySelector('[data-source]')!.textContent = !r.health.configured
        ? '尚未配置常驻采集地址'
        : r.health.source + ' · ' + (r.health.lastError || (r.health.connected ? '采集中' : '正在连接'));
      if (!r.incidents.length && offset > 0) {
        offset = view.offset = Math.max(0, offset - 30);
        return refresh();
      }
      notice.textContent = r.incidents.length
        ? '本页超时未签收 ' + r.incidents.filter((i) => i.overdue).length + ' 起'
        : view.filter === 'overdue'
          ? '没有超时未签收事件'
          : '暂无共享事件';
      const html = r.incidents
        .map(
          (i) =>
            `<button type="button" class="workspace-button incident-row" data-event="${h(i.event.id)}">${h(i.event.title)} · ${h(receipt(i))} · ${i.event.active ? '活动中' : '已恢复'} · ${h(formatLocation(i.event.location) || '位置未登记')}${i.overdue ? ' · 已等待 ' + Math.max(0, Math.floor((Date.now() - i.event.createdAtMs) / 60000)) + ' 分钟' : ''}</button>${view.filter === 'overdue' && r.canClaim ? '<button class="workspace-button" data-quick="' + h(i.event.id) + '">签收</button>' : ''}`
        )
        .join('');
      if (list.innerHTML !== html) list.innerHTML = html;
      pane.querySelector<HTMLButtonElement>('[data-prev]')!.disabled = offset === 0;
      pane.querySelector<HTMLButtonElement>('[data-next]')!.disabled = !r.hasMore;
      await select(
        id && (view.pinned || r.incidents.some((i) => i.event.id === id))
          ? id
          : (r.incidents[0]?.event.id ?? '')
      );
    } catch (error) {
      if (!signal.aborted && seq === requestNo) {
        if ((error as { status?: number }).status === 401) {
          list.replaceChildren();
          detail.replaceChildren();
          notice.textContent = '';
          form.hidden = true;
          selected = undefined;
          ++version;
        }
        showOperationError(errorNode, error, login);
      }
    }
  }
  pane.addEventListener(
    'click',
    (e) => {
      const b = (e.target as Element).closest('button');
      if (!b) return;
      if (b.dataset.event) {
        view.pinned = false;
        void select(b.dataset.event);
      }
      if (b.hasAttribute('data-locate') && selected?.currentLocation?.modelId)
        locate(id, selected.currentLocation.modelId);
      if (b.dataset.quick) {
        b.disabled = true;
        void operationsRequest(
          'incidents/' + encodeURIComponent(b.dataset.quick) + '/claim',
          signal,
          'POST',
          { team: '' }
        )
          .then(() => {
            window.dispatchEvent(new Event('twin-duty-change'));
            return refresh();
          })
          .catch((error) => {
            if (!signal.aborted) {
              b.disabled = false;
              showOperationError(errorNode, error, login);
            }
          });
      }
      if (b.dataset.order) onOrder(b.dataset.order);
      if (b.hasAttribute('data-draft') && selected) onDraft(selected.event);
      if (b.hasAttribute('data-prev') || b.hasAttribute('data-next')) {
        id = view.id = '';
        view.pinned = false;
        selected = undefined;
        form.hidden = true;
        detail.replaceChildren();
        offset = view.offset = Math.max(0, offset + (b.hasAttribute('data-next') ? 30 : -30));
        void refresh();
      }
    },
    { signal }
  );
  form.onsubmit = async (e) => {
    e.preventDefault();
    const button = form.querySelector('button')!;
    button.disabled = true;
    try {
      await operationsRequest('incidents/' + id + '/claim', signal, 'POST', {
        team: new FormData(form).get('team')
      });
      window.dispatchEvent(new Event('twin-duty-change'));
      await refresh();
    } catch (error) {
      if (!signal.aborted) {
        await refresh();
        errorNode.textContent = (error as Error).message;
      }
    } finally {
      button.disabled = false;
    }
  };
  void refresh();
  const timer = setInterval(() => {
    if (!document.hidden) void refresh();
  }, 10000);
  return () => {
    clearInterval(timer);
    controller.abort();
  };
}
