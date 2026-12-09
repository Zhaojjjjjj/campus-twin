import { renderRoster, type RosterView } from './roster';
import { operationsRequest, showOperationError } from './operations';
import { escapeHtml as h } from './html';
import { localDay } from './inspections';

interface Row {
  id: string;
  title: string;
  at: number;
  owner?: string;
  status?: string;
  note?: string;
}
export function mountShiftSummary(
  pane: HTMLElement,
  login: () => void,
  incident: (id: string) => void,
  order: (id: string) => void
) {
  const controller = new AbortController(),
    signal = controller.signal;
  let version = 0;
  const now = new Date(),
    startDay = new Date(now);
  if (now.getHours() < 8) startDay.setDate(startDay.getDate() - 1);
  pane.innerHTML = `<h3>班次交接摘要</h3><form class="order-form"><div class="workspace-filter-grid">
    <label class="workspace-field">班次开始日期<input type="date" name="day" required value="${localDay(startDay)}"></label>
    <label class="workspace-field">班次<select name="shift"><option value="8">白班 08:00–20:00</option><option value="20">夜班 20:00–次日 08:00</option></select></label></div>
    <button class="workspace-button">刷新班次</button></form><section data-roster></section><div data-summary aria-live="polite"></div>`;
  const form = pane.querySelector('form')!,
    output = pane.querySelector<HTMLElement>('[data-summary]')!;
  const shift = form.elements.namedItem('shift') as HTMLSelectElement;
  shift.value = now.getHours() >= 8 && now.getHours() < 20 ? '8' : '20';
  async function load(current = false) {
    const token = ++version;
    const values = new FormData(form);
    if (!values.get('day')) {
      pane.querySelector('[data-roster]')!.replaceChildren();
      output.textContent = '请选择班次日期';
      return;
    }
    const rosterNode = pane.querySelector<HTMLElement>('[data-roster]')!;
    rosterNode.replaceChildren();
    output.replaceChildren();
    try {
      const selectedPath = 'duty-roster?' + new URLSearchParams({day:String(values.get('day')),shift:shift.value});
      const roster = await operationsRequest<RosterView>(current ? 'duty-roster' : selectedPath,signal);
      if (signal.aborted || token !== version) return;
      const { day, shift:slot } = roster.period;
      (form.elements.namedItem('day') as HTMLInputElement).value = day;
      shift.value = slot;
      const path = 'duty-roster?' + new URLSearchParams({day,shift:slot});
      renderRoster(rosterNode,roster,path,signal,login,()=>void load(),(day,slot)=>{
        (form.elements.namedItem('day') as HTMLInputElement).value=day;
        shift.value=slot;
        void load();
      });
      const {start,end} = roster.period;
      if (start > Date.now()) {
        output.textContent = '班次尚未开始。';
        return;
      }
      const data = await operationsRequest<{ until: number; incidents: Row[]; claimed: Row[]; orders: Row[] }>(
        'shift-summary?' + new URLSearchParams({ start: String(+start), end: String(+end) }),
        signal
      );
      if (signal.aborted || token !== version) return;
      const group = (name: string, rows: Row[], key: string) =>
        `<h4>${name}（${rows.length}）</h4>${rows.length ? '<ul class="workspace-list">' + rows.map((row) => `<li class="order-row"><button class="workspace-button" data-${key}="${h(row.id)}">${h(row.title)}</button> · ${row.at < +start ? '前班遗留' : '本班新增'}${row.owner ? ' · ' + h(row.owner) : ''}${row.note ? '<p>下一步 · ' + h(row.note) + '</p>' : ''}</li>`).join('') + '</ul>' : '<p>本班无此类待办</p>'}`;
      output.innerHTML =
        '<p>截至 ' +
        h(new Date(Math.min(data.until, end)).toLocaleString('zh-CN',{timeZone:roster.timezone})) +
        '</p>' +
        group('未签收异常', data.incidents, 'incident') +
        group('已签收待处理', data.claimed.map(row => ({
          ...row,
          owner: '签收人 ' + row.owner + ' · 异常持续 ' + Math.floor((data.until - row.at) / 60000) + ' 分钟',
          note: '核实现场状态，仍需处置时派单'
        })), 'incident') +
        group(
          '处理中工单',
          data.orders.filter((r) => r.status === 'open'),
          'order'
        ) +
        group(
          '待复核工单',
          data.orders.filter((r) => r.status === 'review'),
          'order'
        );
    } catch (e) {
      if (!signal.aborted && token === version) showOperationError(output, e, login);
    }
  }
  form.onchange = () => void load();
  form.onsubmit = (e) => {
    e.preventDefault();
    void load();
  };
  output.onclick = (e) => {
    const b = (e.target as Element).closest('button');
    if (b?.dataset.incident) incident(b.dataset.incident);
    if (b?.dataset.order) order(b.dataset.order);
  };
  void load(true);
  return () => controller.abort();
}
