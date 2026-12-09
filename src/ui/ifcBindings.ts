import { CAMPUS } from '../config/campus';
import type { IfcComponent } from '../../shared/space-model.mjs';
import { escapeHtml as h } from './html';
import { operationsRequest, showOperationError } from './operations';

type Candidate = IfcComponent & { floor: number | null };
const statuses = { unique: '唯一匹配', ambiguous: '编号重复', unmatched: '未匹配', occupied: '构件已占用' };
interface Row {
  id: string;
  name: string;
  number: string;
  buildingId: string;
  revision: number;
  status: keyof typeof statuses;
  suggestion: string;
}
interface Preview {
  rows: Row[];
  components: Candidate[];
  totalComponents: number;
  spaceRevision: number;
}
const label = (c: Candidate) =>
  [c.name || c.type, c.tag, c.floor === null ? '整栋' : c.floor + 1 + 'F'].filter(Boolean).join(' · ');

export function openIfcBindings(
  host: HTMLElement,
  signal: AbortSignal,
  initialBuilding: string,
  refreshAssets: () => Promise<void>,
  login: () => void,
) {
  const root = document.createElement('section');
  host.replaceChildren(root);
  root.className = 'ifc-bindings';
  root.innerHTML = `<h3 tabindex="-1">批量绑定 IFC 构件</h3>
    <fieldset class="order-form"><div class="workspace-filter-grid">
      <label class="workspace-field">匹配楼栋<select data-site></select></label>
      <label class="workspace-field">用于匹配的设备编号<select data-field><option value="id">实物编号</option><option value="externalId">外部设备编号</option></select></label></div>
      <p>按所选编号与 IFC Tag 精确匹配，忽略大小写和首尾空格。无楼栋的资产会在保存时归入所选楼栋。</p>
      <div><button class="workspace-button" data-refresh>重新匹配</button> <button class="workspace-button" data-close>返回资产列表</button></div>
      <p data-message role="status"></p><div data-preview></div></fieldset>`;
  root.querySelector('h3')!.focus();
  const site = root.querySelector<HTMLSelectElement>('[data-site]')!,
    field = root.querySelector<HTMLSelectElement>('[data-field]')!;
  for (const b of CAMPUS.buildings) site.add(new Option(b.name + ' · ' + b.id, b.id));
  const preferred =
    CAMPUS.buildings.find((b) => b.id === initialBuilding) ??
    CAMPUS.buildings.find((b) => b.imports?.some((m) => m.components?.length));
  if (preferred) site.value = preferred.id;
  const message = root.querySelector<HTMLElement>('[data-message]')!,
    panel = root.querySelector<HTMLElement>('[data-preview]')!;
  const selected = new Map<string, string>();
  const manual = new Set<string>();
  let data: Preview | undefined,
    components = new Map<string, Candidate>(),
    page = 0,
    sequence = 0;
  const size = 20;
  function render() {
    if (!data) return;
    const rows = data.rows.slice(page * size, (page + 1) * size);
    panel.innerHTML = `<p>${data.rows.length} 项待绑定 · ${data.components.length} 个可用构件</p>
      <ul class="workspace-list">${rows
        .map((r) => {
          const guid = selected.get(r.id),
            c = guid && components.get(guid);
          return `<li class="order-row"><strong>${h(r.name)}</strong> · ${h(r.id)}
          <p>${h(r.buildingId || '未登记楼栋')} · 匹配编号 ${h(r.number || '未填写')} · ${statuses[r.status]}</p>
          ${c ? '<p>已选 ' + h(label(c)) + ' · ' + h(c.globalId) + '</p>' : ''}
          <button class="workspace-button" data-choose="${h(r.id)}" aria-label="为 ${h(r.id)} 选择构件">选择构件</button>
          ${guid ? '<button class="workspace-button" data-skip="' + h(r.id) + '">跳过</button>' : ''}<div data-picker></div></li>`;
        })
        .join('')}</ul>
      ${
        data.rows.length > size
          ? `<div><button class="workspace-button" data-back ${page === 0 ? 'disabled' : ''}>上页设备</button>
      第 ${page + 1} / ${Math.ceil(data.rows.length / size)} 页 <button class="workspace-button" data-forward ${(page + 1) * size >= data.rows.length ? 'disabled' : ''}>下页设备</button></div>`
          : ''
      }
      <button class="workspace-button workspace-primary" data-save ${selected.size ? '' : 'disabled'}>保存 ${selected.size} 项绑定</button>`;
  }
  async function load(note = '') {
    const token = ++sequence;
    selected.clear();
    manual.clear();
    data = undefined;
    panel.replaceChildren();
    page = 0;
    message.textContent = '正在读取已发布构件和台账…';
    try {
      const result = await operationsRequest<Preview>(
        'ifc-bindings?' + new URLSearchParams({ building: site.value, field: field.value }),
        signal,
      );
      if (token !== sequence || !root.isConnected || signal.aborted) return;
      data = result;
      components = new Map(result.components.map((c) => [c.globalId, c]));
      for (const row of data.rows) if (row.suggestion) selected.set(row.id, row.suggestion);
      message.textContent =
        note ||
        (!result.totalComponents
          ? '尚无可绑定构件，请重新导入带 GlobalId 的 IFC 并发布。'
          : !data.rows.length
            ? '此楼栋没有待绑定资产。'
            : '核对已选构件后保存，其余设备可稍后处理。');
      render();
    } catch (error) {
      if (token === sequence && !signal.aborted) showOperationError(message, error, login);
    }
  }
  function pick(button: HTMLButtonElement, id: string) {
    for (const slot of panel.querySelectorAll('[data-picker]')) slot.replaceChildren();
    const slot = button.closest('li')!.querySelector<HTMLElement>('[data-picker]')!;
    slot.innerHTML =
      '<label class="workspace-field">搜索 IFC 构件<input type="search" placeholder="编号、名称、类型或 GlobalId"></label><div data-options></div>';
    const input = slot.querySelector('input')!,
      options = slot.querySelector<HTMLElement>('[data-options]')!;
    const taken = new Set(selected.values());
    const current = selected.get(id);
    if (current) taken.delete(current);
    let offset = 0;
    function choices() {
      const query = input.value.trim().toLowerCase();
      const matches = data!.components.filter(
        (c) =>
          !taken.has(c.globalId) &&
          [c.globalId, c.tag, c.name, c.type].some((v) => v.toLowerCase().includes(query)),
      );
      options.replaceChildren();
      for (const c of matches.slice(offset, offset + size)) {
        const option = document.createElement('button');
        option.type = 'button';
        option.className = 'workspace-button';
        option.textContent = label(c) + ' · ' + c.type + ' · ' + c.globalId;
        option.onclick = () => {
          selected.set(id, c.globalId);
          manual.add(id);
          render();
        };
        options.append(option);
      }
      if (!matches.length) options.textContent = '没有可用的匹配构件';
      for (const [delta, title] of [
        [-size, '上页构件'],
        [size, '下页构件'],
      ] as const) {
        if (offset + delta < 0 || offset + delta >= matches.length) continue;
        const more = document.createElement('button');
        more.className = 'workspace-button';
        more.textContent = title;
        more.onclick = () => {
          offset += delta;
          choices();
        };
        options.append(more);
      }
    }
    input.oninput = () => {
      offset = 0;
      choices();
    };
    choices();
    input.focus();
  }
  async function save() {
    if (!data || !selected.size) return;
    const bindings = data.rows
      .filter((r) => selected.has(r.id))
      .map((r) => ({
        id: r.id,
        revision: r.revision,
        globalId: selected.get(r.id),
        automatic: !manual.has(r.id),
      }));
    const controls = root.querySelector('fieldset')!;
    controls.disabled = true;
    try {
      const result = await operationsRequest<{ saved: number }>('ifc-bindings', signal, 'POST', {
        building: site.value,
        field: field.value,
        spaceRevision: data.spaceRevision,
        bindings,
      });
      await refreshAssets();
      if (!signal.aborted && root.isConnected) await load('已保存 ' + result.saved + ' 项绑定');
    } catch (error) {
      if (!signal.aborted) showOperationError(message, error, login);
    } finally {
      controls.disabled = false;
    }
  }
  site.onchange = field.onchange = () => void load();
  root.onclick = (event) => {
    const b = (event.target as Element).closest<HTMLButtonElement>('button');
    if (!b) return;
    if (b.hasAttribute('data-close')) {
      root.remove();
      return;
    }
    if (b.hasAttribute('data-refresh')) void load();
    if (b.hasAttribute('data-save')) void save();
    if (b.dataset.choose) pick(b, b.dataset.choose);
    if (b.dataset.skip) {
      selected.delete(b.dataset.skip);
      render();
    }
    if (b.hasAttribute('data-back')) {
      page--;
      render();
    }
    if (b.hasAttribute('data-forward')) {
      page++;
      render();
    }
  };
  void load();
}
