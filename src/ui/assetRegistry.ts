import { openIfcBindings } from './ifcBindings';
import { escapeHtml as h } from './html';
import type { AssetInfo } from '../data/types';
import { formatLocation, operationsRequest, showOperationError, type AssetLocation } from './operations';
interface PhysicalAsset extends AssetLocation {
  ifcGlobalId?: string;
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
  login: () => void,
  locateIfc?: (building: string, guid: string) => boolean,
  requestedIfc?: {building: string; globalId: string},
  openedIfc?: () => void
) {
  const controller = new AbortController();
  const { signal } = controller;
  let rows: PhysicalAsset[] = [],
    admin = false,
    selected: PhysicalAsset | undefined;
  let version = 0,
    listVersion = 0,
    page = 1;
  pane.innerHTML =
    '<div class="order-head"><h3>实物资产台账</h3><button class="workspace-button" data-add hidden>登记资产</button><button class="workspace-button" data-ifc hidden>批量绑定 IFC 构件</button><a class="workspace-button" data-space href="./space-admin.html" hidden>园区空间管理</a></div><label class="workspace-field">搜索实物资产<input type="search" placeholder="编号、名称、外部设备或位置"></label><div class="workspace-filter-grid"><label class="workspace-field">楼栋<input data-building placeholder="全部楼栋"></label><label class="workspace-field">楼层<input data-floor type="number" min="1" max="1000" placeholder="全部楼层"></label><label class="workspace-field">模型绑定<select data-binding><option value="">全部</option><option value="unbound">未绑定模型</option><option value="bound">已绑定模型</option></select></label></div><p role="status"></p><ul class="workspace-list"></ul><div><button class="workspace-button" data-prev>上一页</button> <button class="workspace-button" data-next>下一页</button></div><section data-detail></section>';
  const detail = pane.querySelector<HTMLElement>('[data-detail]')!;
  const list = pane.querySelector('ul')!;
  const status = pane.querySelector<HTMLElement>('[role=status]')!;
  const search = pane.querySelector<HTMLInputElement>('input[type=search]')!;
  function render(total: number) {
    status.textContent = total
      ? `共 ${total} 项实物资产 · 第 ${page} / ${Math.ceil(total / 20)} 页`
      : '暂无匹配的实物资产';
    pane.querySelector<HTMLButtonElement>('[data-prev]')!.disabled = page <= 1;
    pane.querySelector<HTMLButtonElement>('[data-next]')!.disabled = page * 20 >= total;
    list.innerHTML = rows
      .map(
        (a) =>
          `<li class="order-row"><button type="button" class="workspace-button" data-id="${h(a.id)}">${h(a.name)}</button><p>${h(a.id)} · ${h(formatLocation(a) || '位置待登记')}</p></li>`
      )
      .join('');
  }
  async function load() {
    const token = ++listVersion;
    const value = (key: string) => pane.querySelector<HTMLInputElement>('[data-' + key + ']')!.value.trim();
    const params = new URLSearchParams({
      page: String(page),
      q: search.value,
      building: value('building'),
      floor: value('floor'),
      binding: value('binding')
    });
    try {
      const result = await operationsRequest<{
        role: string;
        assets: PhysicalAsset[];
        total: number;
        page: number;
      }>('assets?' + params, signal);
      if (signal.aborted || token !== listVersion) return;
      page = result.page;
      rows = result.assets;
      admin = result.role === 'admin';
      pane.querySelector<HTMLButtonElement>('[data-add]')!.hidden = !admin;
      pane.querySelector<HTMLElement>('[data-space]')!.hidden = !admin;
      pane.querySelector<HTMLElement>('[data-ifc]')!.hidden = !admin;
      render(result.total);
    } catch (error) {
      if (!signal.aborted && token === listVersion) {
        rows = [];
        list.replaceChildren();
        pane.querySelector<HTMLButtonElement>('[data-prev]')!.disabled = true;
        pane.querySelector<HTMLButtonElement>('[data-next]')!.disabled = true;
        if ((error as { status?: number }).status === 401) {
          ++version;
          admin = false;
          pane.querySelector<HTMLElement>('[data-ifc]')!.hidden = true;
          pane.querySelector<HTMLElement>('[data-space]')!.hidden = true;
          selected = undefined;
          pane.querySelector<HTMLButtonElement>('[data-add]')!.hidden = true;
          detail.replaceChildren();
        }
        showOperationError(status, error, login);
      }
    }
  }
  async function show(asset: PhysicalAsset) {
    const seq = ++version;
    selected = asset;
    detail.innerHTML = `<h3>${h(asset.name)}</h3><p>${h(asset.id)} · ${h(formatLocation(asset) || '位置待登记')}</p><p>采集绑定　${h([asset.source, asset.externalId].filter(Boolean).join(' / ') || '待绑定')}</p>
      ${asset.ifcGlobalId ? '<p>IFC 构件 · ' + h(asset.ifcGlobalId) + '</p>' + (locateIfc ? '<button class="workspace-button" data-ifc-locate>定位 IFC 构件</button>' : '') + (admin ? '<button class="workspace-button" data-unbind>解除 IFC 绑定</button>' : '') : ''}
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
          (r) =>
            `<li><time>${h(new Date(r.changedAt).toLocaleString())}</time> · ${h(r.changedBy)}<p>${h(formatLocation(r.snapshot))} · ${h([r.snapshot.source, r.snapshot.externalId].filter(Boolean).join(' / '))}</p><p>${h(r.reason)} ${h(r.snapshot.ifcGlobalId)}</p></li>`
        )
        .join('');
    } catch (error) {
      if (seq === version && !signal.aborted) showOperationError(detail, error, login);
    }
  }
  async function unbind(asset: PhysicalAsset) {
    const token = ++version;
    try {
      const result = await operationsRequest<{asset:PhysicalAsset}>('assets/' + encodeURIComponent(asset.id), signal, 'PATCH',
        { ifcGlobalId:'', revision:asset.revision, reason:'解除 IFC 构件绑定' });
      await load();
      if (!signal.aborted && token === version) void show(result.asset);
    } catch (error) { if (!signal.aborted && token === version) showOperationError(detail, error, login); }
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
      Array.from(models.values(), (m) => '<option value="' + h(m.id) + '">' + h(m.name) + '</option>').join(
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
    el.onsubmit = async (e) => {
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
  for (const field of [
    search,
    ...pane.querySelectorAll('input[data-building],input[data-floor],select[data-binding]')
  ])
    field.addEventListener(
      'input',
      () => {
        page = 1;
        void load();
      },
      { signal }
    );
  pane.addEventListener(
    'click',
    (e) => {
      const button = (e.target as Element).closest('button');
      if (!button) return;
      if (button.hasAttribute('data-prev') || button.hasAttribute('data-next')) {
        page += button.hasAttribute('data-prev') ? -1 : 1;
        void load();
      } else if (button.dataset.id) {
        const asset = rows.find((r) => r.id === button.dataset.id);
        if (asset) void show(asset);
      } else if (button.hasAttribute('data-ifc') && admin) {
        ++version;
        selected = undefined;
        openIfcBindings(detail, signal, pane.querySelector<HTMLInputElement>('[data-building]')!.value, load, login);
      } else if (button.hasAttribute('data-ifc-locate') && selected?.ifcGlobalId)
        locateIfc?.(selected.buildingId, selected.ifcGlobalId);
      else if (button.hasAttribute('data-unbind') && selected) void unbind(selected);
      else if (button.hasAttribute('data-add')) form();
      else if (button.hasAttribute('data-edit') && selected) form(selected);
      else if (button.hasAttribute('data-locate') && selected) locate(selected.modelId);
    },
    { signal }
  );
  void load();
  if (requestedIfc) {
    const captured = version;
    const params = new URLSearchParams({ page:'1', building:requestedIfc.building, ifcGlobalId:requestedIfc.globalId });
    operationsRequest<{assets:PhysicalAsset[]}>('assets?' + params, signal).then(result => {
      if (signal.aborted || captured !== version) return;
      openedIfc?.();
      if (result.assets[0]) void show(result.assets[0]);
      else detail.textContent = '当前 IFC 构件尚未绑定实物资产 · ' + requestedIfc.globalId;
      detail.scrollIntoView({block:'nearest'});
    }).catch(error => { if (!signal.aborted && captured === version) showOperationError(detail, error, login); });
  }
  return () => controller.abort();
}
