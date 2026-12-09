import { escapeHtml as h } from './html';
import type { AssetInfo } from '../data/types';
import { formatLocation, operationsRequest, showOperationError, type AssetLocation } from './operations';
interface PhysicalAsset extends AssetLocation {
  id: string;
  name: string;
  source: string;
  externalId: string;
  revision: number;
}
interface Change {
  changedBy: string;
  changedAt: string;
  reason: string;
  snapshot: PhysicalAsset;
}

export function mountAssetRegistry(
  pane: HTMLElement,
  models: ReadonlyMap<string, AssetInfo>,
  locate: (id: string) => void,
  login: () => void
) {
  const controller = new AbortController();
  const { signal } = controller;
  let rows: PhysicalAsset[] = [],
    admin = false,
    selected: PhysicalAsset | undefined;
  let version = 0;
  pane.innerHTML =
    '<div class="order-head"><h3>实物资产台账</h3><button class="workspace-button" data-add hidden>登记资产</button></div><label class="workspace-field">搜索实物资产<input type="search" placeholder="编号、名称、外部设备或位置"></label><p role="status"></p><ul class="workspace-list"></ul><section data-detail></section>';
  const detail = pane.querySelector<HTMLElement>('[data-detail]')!;
  const list = pane.querySelector('ul')!;
  const status = pane.querySelector<HTMLElement>('[role=status]')!;
  const search = pane.querySelector<HTMLInputElement>('input[type=search]')!;
  function render() {
    const words = search.value.toLowerCase().trim().split(/\s+/).filter(Boolean);
    const matches = rows.filter(a =>
      words.every(w =>
        [a.name, a.id, a.source, a.externalId, formatLocation(a)].join(' ').toLowerCase().includes(w)
      )
    );
    status.textContent = matches.length ? '共 ' + matches.length + ' 项实物资产' : '暂无匹配的实物资产';
    list.innerHTML = matches
      .map(
        a =>
          `<li class="order-row"><button type="button" class="workspace-button" data-id="${h(a.id)}">${h(a.name)}</button><p>${h(a.id)} · ${h(formatLocation(a) || '位置待登记')}</p></li>`
      )
      .join('');
  }
  async function load() {
    try {
      const result = await operationsRequest<{ role: string; assets: PhysicalAsset[] }>('assets', signal);
      if (signal.aborted) return;
      rows = result.assets;
      admin = result.role === 'admin';
      pane.querySelector<HTMLButtonElement>('[data-add]')!.hidden = !admin;
      render();
    } catch (error) {
      if (!signal.aborted) showOperationError(status, error, login);
    }
  }
  async function show(asset: PhysicalAsset) {
    const seq = ++version;
    selected = asset;
    detail.innerHTML = `<h3>${h(asset.name)}</h3><p>${h(asset.id)} · ${h(formatLocation(asset) || '位置待登记')}</p><p>采集绑定　${h([asset.source, asset.externalId].filter(Boolean).join(' / ') || '待绑定')}</p>
      ${admin ? '<button class="workspace-button" data-edit>调整资产或位置</button>' : ''}
      ${asset.modelId && models.has(asset.modelId) ? '<button class="workspace-button" data-locate>定位当前模型</button>' : ''}<h4>位置与映射历史</h4><ol></ol>`;
    try {
      const result = await operationsRequest<{ history: Change[] }>(
        'assets/' + encodeURIComponent(asset.id) + '/history',
        signal
      );
      if (seq !== version || signal.aborted) return;
      detail.querySelector('ol')!.innerHTML = result.history
        .map(
          r =>
            `<li><time>${h(new Date(r.changedAt).toLocaleString())}</time> · ${h(r.changedBy)}<p>${h(formatLocation(r.snapshot))} · ${h([r.snapshot.source, r.snapshot.externalId].filter(Boolean).join(' / '))}</p><p>${h(r.reason)}</p></li>`
        )
        .join('');
    } catch (error) {
      if (seq === version && !signal.aborted) showOperationError(detail, error, login);
    }
  }
  function form(asset?: PhysicalAsset) {
    ++version;
    selected = asset;
    const fields = [
      ['id', '实物编号'],
      ['name', '资产名称'],
      ['source', '采集来源'],
      ['externalId', '外部设备编号'],
      ['modelId', '模型对象编号'],
      ['buildingId', '楼栋编号'],
      ['floorIdx', '楼层（1 起）'],
      ['roomId', '房间编号'],
      ['reason', '变更说明']
    ] as const;
    detail.innerHTML =
      '<h3>' +
      (asset ? '调整资产或位置' : '登记资产') +
      '</h3><form class="order-form">' +
      fields
        .map(([k, title]) => {
          const v =
            k === 'reason'
              ? ''
              : k === 'floorIdx'
                ? asset?.floorIdx == null
                  ? ''
                  : asset.floorIdx + 1
                : (asset?.[k] ?? '');
          return `<label class="workspace-field">${title}<input name="${k}" value="${h(v)}" ${k === 'id' && asset ? 'readonly' : ''} ${k === 'name' ? 'required' : ''} ${k === 'floorIdx' ? 'type="number" min="1" max="1000"' : ''} ${k === 'modelId' ? 'list="registry-models"' : ''}></label>`;
        })
        .join('') +
      '<datalist id="registry-models">' +
      Array.from(models.values(), m => '<option value="' + h(m.id) + '">' + h(m.name) + '</option>').join(
        ''
      ) +
      '</datalist><p role="alert"></p><button class="workspace-button workspace-primary">保存资产</button></form>';
    const el = detail.querySelector('form')!;
    const input = (name: string) => el.elements.namedItem(name) as HTMLInputElement;
    input('modelId').onchange = () => {
      const model = models.get(input('modelId').value);
      if (model) {
        input('buildingId').value = model.buildingId;
        input('floorIdx').value = String(model.floorIdx + 1);
        input('roomId').value = model.roomId ?? '';
      }
    };
    el.onsubmit = async e => {
      e.preventDefault();
      const save = el.querySelector('button')!;
      save.disabled = true;
      const body: Record<string, unknown> = Object.fromEntries(new FormData(el));
      if (!body.id) delete body.id;
      body.floorIdx = body.floorIdx ? Number(body.floorIdx) - 1 : null;
      if (asset) body.revision = asset.revision;
      try {
        const result = await operationsRequest<{ asset: PhysicalAsset }>(
          'assets' + (asset ? '/' + encodeURIComponent(asset.id) : ''),
          signal,
          asset ? 'PATCH' : 'POST',
          body
        );
        await load();
        if (!signal.aborted) void show(result.asset);
      } catch (error) {
        if (!signal.aborted) el.querySelector('[role=alert]')!.textContent = (error as Error).message;
      } finally {
        save.disabled = false;
      }
    };
  }
  search.oninput = render;
  pane.addEventListener(
    'click',
    e => {
      const button = (e.target as Element).closest('button');
      if (!button) return;
      if (button.dataset.id) {
        const asset = rows.find(r => r.id === button.dataset.id);
        if (asset) void show(asset);
      } else if (button.hasAttribute('data-add')) form();
      else if (button.hasAttribute('data-edit') && selected) form(selected);
      else if (button.hasAttribute('data-locate') && selected) locate(selected.modelId);
    },
    { signal }
  );
  void load();
  return () => controller.abort();
}
