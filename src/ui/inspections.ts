import { operationsRequest, showOperationError } from './operations';
import { escapeHtml as h } from './html';
import { ASSET_TYPE_NAME } from '../data/types';

interface Item {
  modelId: string;
  name: string;
  location: string;
  physicalId: string | null;
  floor: number;
  result?: string;
  actor?: string;
  note?: string;
  orderId?: string;
  at?: number;
  skippedRecord?: { at: number; actor: string; note: string };
}
interface Plan {
  id: string;
  name: string;
  owner: string;
  day: string;
  total: number;
  done: number;
  skipped: number;
  issues: number;
  items: Item[];
}
const resultNames: Record<string, string> = { normal: '正常', issue: '异常', skipped: '未检' };
function progress(plan: Plan) {
  return `${plan.done === plan.total ? '已完成 · ' : ''}实检 ${plan.done}/${plan.total} · 异常 ${plan.issues} · 待补检 ${plan.skipped}`;
}
export interface InspectionSelection {
  planId: string;
  modelId?: string;
  orderId?: string;
}
export function mountInspections(
  pane: HTMLElement,
  buildings: readonly { id: string; name: string; floors: number }[],
  login: () => void,
  order: (id: string) => void,
  selection: InspectionSelection | undefined,
  locate: (planId: string, modelId: string) => void
) {
  const controller = new AbortController(),
    signal = controller.signal;
  let canEdit = false,
    plan: Plan | undefined,
    sequence = 0;
  pane.innerHTML = `<h3>巡检计划与执行</h3><div data-plans></div><div data-record></div><p role="alert"></p>`;
  const plans = pane.querySelector<HTMLElement>('[data-plans]')!,
    record = pane.querySelector<HTMLElement>('[data-record]')!;
  const errorNode = pane.querySelector<HTMLElement>('[role=alert]')!;
  const error = (e: unknown) => {
    if (!signal.aborted) showOperationError(errorNode, e, login);
  };
  async function list() {
    const data = await operationsRequest<{ plans: Plan[]; canEdit: boolean }>('inspections', signal);
    if (signal.aborted) return;
    canEdit = data.canEdit;
    plans.innerHTML =
      (canEdit ? '<button class="workspace-button" data-create>新建巡检计划</button>' : '') +
      (data.plans.length
        ? '<ul class="workspace-list">' +
          data.plans
            .map(
              (p) =>
                `<li class="order-row"><button class="workspace-button" data-plan="${h(p.id)}">${h(p.name)}</button> · ${h(p.day)} · ${h(p.owner)} · ${progress(p)}</li>`
            )
            .join('') +
          '</ul>'
        : '<p>暂无巡检计划</p>');
  }
  function create() {
    ++sequence;
    plan = undefined;
    errorNode.replaceChildren();
    const key =
      globalThis.crypto.randomUUID?.() ?? 'plan-' + Date.now() + '-' + Math.random().toString(36).slice(2);
    record.innerHTML = `<h4>新建消防点检计划</h4><form class="order-form">
      <label class="workspace-field">计划名称<input required maxlength="120" name="name"></label>
      <label class="workspace-field">计划日期<input required type="date" name="day"></label>
      <label class="workspace-field">执行人或班组<input required maxlength="80" name="owner"></label>
      <label class="workspace-field">巡检楼栋<select name="buildingId">${buildings.map((b) => `<option value="${h(b.id)}">${h(b.name)}</option>`).join('')}</select></label>
      <label class="workspace-field">巡检楼层<select name="floor"></select></label>
      <label class="workspace-field">消防设备类型<select name="type"><option value="">全部消防设备</option>${(['fireExtinguisher', 'hydrant', 'smokeDetector', 'alarmPoint', 'exitSign'] as const).map((k) => `<option value="${k}">${ASSET_TYPE_NAME[k]}</option>`).join('')}</select></label>
      <button class="workspace-button workspace-primary">创建点检清单</button></form>`;
    const form = record.querySelector('form')!;
    const building = form.elements.namedItem('buildingId') as HTMLSelectElement;
    const floor = form.elements.namedItem('floor') as HTMLSelectElement;
    const floors = () => {
      floor.replaceChildren(new Option('全部楼层', ''));
      for (let i = 0; i < (buildings.find((b) => b.id === building.value)?.floors ?? 0); i++)
        floor.add(new Option(i + 1 + 'F', String(i)));
    };
    building.onchange = floors;
    floors();
    (form.elements.namedItem('day') as HTMLInputElement).value = localDay(new Date());
    form.onsubmit = async (e) => {
      e.preventDefault();
      const token = ++sequence,
        button = form.querySelector('button')!;
      button.disabled = true;
      try {
        const created = await operationsRequest<Plan>('inspections', signal, 'POST', {
          ...Object.fromEntries(new FormData(form)),
          floor: floor.value === '' ? null : Number(floor.value),
          requestId: key
        });
        if (token !== sequence || signal.aborted) return;
        await list();
        if (token === sequence && !signal.aborted) show(created);
      } catch (e) {
        error(e);
      } finally {
        button.disabled = false;
      }
    };
  }
  function show(current: Plan, modelId?: string) {
    plan = current;
    errorNode.replaceChildren();
    record.innerHTML = `<h4>${h(plan.name)}</h4><p>${h(plan.day)} · ${h(plan.owner)} · ${progress(plan)}</p>
      <label class="workspace-field">点检设备<select data-item>${plan.items.map((i) => `<option value="${h(i.modelId)}">${i.floor + 1}F · ${h(i.name)} · ${h(i.modelId)} · ${resultNames[i.result ?? ''] || '待检查'}</option>`).join('')}</select></label><div data-item-detail></div>`;
    const select = record.querySelector('select')!;
    select.value = modelId ?? plan.items.find((i) => !i.result)?.modelId ?? plan.items.find(i => i.result === 'skipped')?.modelId ?? plan.items[0].modelId;
    const display = () => {
      const item = current.items.find((i) => i.modelId === select.value)!;
      const slot = record.querySelector<HTMLElement>('[data-item-detail]')!;
      slot.innerHTML =
        '<p>' +
        h(item.location) +
        '</p><p>实物编号 ' +
        h(item.physicalId ?? '未登记，仅模型点位') +
        '</p><button class="workspace-button" data-locate>定位计划点位</button>';
      const recheck = item.result === 'skipped';
      if (item.skippedRecord) {
        const original = item.skippedRecord;
        slot.insertAdjacentHTML('beforeend', `<p>原未检记录 · ${h(original.actor)} · ${h(new Date(original.at).toLocaleString())} · ${h(original.note)}</p>`);
      }
      if (item.result) {
        slot.insertAdjacentHTML(
          'beforeend',
          `<p>${resultNames[item.result]} · ${h(item.actor)} · ${h(new Date(item.at!).toLocaleString())}</p><p>${h(item.note)}</p>${item.orderId ? `<button class="workspace-button" data-order="${h(item.orderId)}">查看异常工单</button>` : ''}`
        );
        if (!recheck) return;
      }
      if (!canEdit) return;
      slot.insertAdjacentHTML(
        'beforeend',
        `<form class="order-form"><label class="workspace-field">检查结果<select name="result"><option value="normal">正常</option><option value="issue">异常并派单</option>${recheck ? '' : '<option value="skipped">未检</option>'}</select></label>
        <label class="workspace-field" hidden>工单负责人<input name="owner" maxlength="80" value="${h(current.owner)}"></label>
        <label class="workspace-field">检查说明、异常下一步或未检原因<textarea name="note" maxlength="1000"></textarea></label>
        <button class="workspace-button workspace-primary">${recheck ? '提交补检结果' : '提交点检结果'}</button></form>`
      );
      const form = slot.querySelector('form')!,
        result = form.elements.namedItem('result') as HTMLSelectElement;
      const owner = form.elements.namedItem('owner') as HTMLInputElement;
      result.onchange = () => {
        owner.parentElement!.hidden = result.value !== 'issue';
        owner.required = result.value === 'issue';
        form.querySelector('textarea')!.required = result.value !== 'normal';
      };
      form.onsubmit = async (e) => {
        e.preventDefault();
        const button = form.querySelector('button')!,
          token = ++sequence;
        button.disabled = true;
        try {
          const updated = await operationsRequest<Plan>('inspections/' + current.id, signal, 'PATCH', {
            modelId: item.modelId,
            recheck,
            ...Object.fromEntries(new FormData(form))
          });
          if (token !== sequence || signal.aborted) return;
          await list();
          if (token === sequence && !signal.aborted)
            show(updated, recheck || result.value === 'issue' ? item.modelId : undefined);
        } catch (e) {
          error(e);
        } finally {
          button.disabled = false;
        }
      };
    };
    select.onchange = display;
    display();
  }
  pane.addEventListener(
    'click',
    async (e) => {
      const button = (e.target as Element).closest('button');
      if (!button) return;
      if (button.hasAttribute('data-create')) create();
      if (button.dataset.order) order(button.dataset.order);
      if (button.hasAttribute('data-locate') && plan) locate(plan.id, record.querySelector('select')!.value);
      if (button.dataset.plan) {
        const token = ++sequence;
        try {
          const data = await operationsRequest<Plan>('inspections/' + button.dataset.plan, signal);
          if (token === sequence && !signal.aborted) show(data);
        } catch (e) {
          error(e);
        }
      }
    },
    { signal }
  );
  void list()
    .then(async () => {
      if (!selection || signal.aborted || sequence) return;
      const token = ++sequence;
      const selected = await operationsRequest<Plan>(
        'inspections/' + encodeURIComponent(selection.planId),
        signal
      );
      const item =
        selection.modelId ??
        selected.items.find((i) => selection.orderId && i.orderId === selection.orderId)?.modelId;
      if (!signal.aborted && token === sequence) show(selected, item);
    })
    .catch(error);
  return () => controller.abort();
}
export function localDay(d: Date) {
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, '0'),
    String(d.getDate()).padStart(2, '0')
  ].join('-');
}
