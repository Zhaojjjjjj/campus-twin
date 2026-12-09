import { compileAssetMapping, MAX_MAPPING_ENTRIES } from '../data/assetMapping';
import type { AssetMappingConfig } from '../data/assetMapping';
import { floorLabel, type AssetFreshness, type AssetInfo } from '../data/types';
import { escapeHtml as h } from './html';

export function mountMappingChecklist(pane: HTMLElement, assets: ReadonlyMap<string, AssetInfo>,
  configured: AssetMappingConfig | undefined, getFreshness: (id: string) => AssetFreshness, source: () => string) {
  pane.innerHTML = `<form class="order-form"><label class="workspace-field">设备对照表
    <textarea name="mapping" rows="4" maxlength="1000000" placeholder="每行两列：外部设备编号［Tab］模型资产编号"></textarea></label>
    <button class="workspace-button" type="submit">核对设备清单</button></form>
    <p class="workspace-row-meta">从表格复制两列，无需表头。核对结果仅供预览，线上映射沿用项目配置。</p>
    <p role="status"></p><label hidden><input type="checkbox" data-issues> 只看待核对行</label><ul class="workspace-list"></ul>
    <div class="order-head"><button class="workspace-button" data-page="-1">上一页</button><span></span><button class="workspace-button" data-page="1">下一页</button></div>`;
  const input = pane.querySelector('textarea')!;
  input.value = Array.isArray(configured?.entries)
    ? configured.entries.map(row => [row?.externalId, row?.assetId].join('\t')).join('\n') : '';
  let page = 0;
  const issues = pane.querySelector<HTMLInputElement>('[data-issues]')!;
  let rows: { lineNumber: number; external: string; asset: string; issue: string }[] = [];
  const renderPage = () => {
    const visible = issues.checked ? rows.filter(row => row.issue) : rows;
    const pages = Math.ceil(visible.length / 50);
    pane.querySelector('ul')!.innerHTML = visible.slice(page * 50, page * 50 + 50).map(row => {
      const info = assets.get(row.asset);
      const stamp = info && getFreshness(info.id).receivedAtMs;
      const location = info ? [info.buildingName, floorLabel(info.floorIdx), info.roomName].filter(Boolean).join(' · ') : '';
      return `<li class="order-row"><b>第 ${row.lineNumber} 行 · ${h(row.external)} → ${h(row.asset)}</b><p>${h(row.issue || '编号匹配')} · ${h(location)}</p>
        ${info ? `<p>模型资产最近接收（${h(source())}）　${stamp ? h(new Date(stamp).toLocaleString('zh-CN')) : '尚无上报'}</p>` : ''}</li>`;
    }).join('');
    pane.querySelector<HTMLElement>('.order-head')!.hidden = pages < 2;
    pane.querySelector('.order-head span')!.textContent = `${page + 1} / ${pages}`;
    pane.querySelector<HTMLButtonElement>('[data-page="-1"]')!.disabled = page === 0;
    pane.querySelector<HTMLButtonElement>('[data-page="1"]')!.disabled = page + 1 >= pages;
  };
  function check() {
    const lines = input.value.split(/\r?\n/).map((text, i) => ({ text, number: i + 1 })).filter(line => line.text.trim());
    const feedback = pane.querySelector('[role=status]')!;
    rows = []; page = 0; issues.parentElement!.hidden = true;
    if (!lines.length || lines.length > MAX_MAPPING_ENTRIES) {
      feedback.textContent = lines.length ? `单次最多核对 ${MAX_MAPPING_ENTRIES} 行` : '暂无对照数据，可粘贴现场设备清单。';
      renderPage(); return;
    }
    const pairs = lines.map(line => line.text.split('\t'));
    const externalCounts = new Map<string, number>(), assetCounts = new Map<string, number>();
    for (const [external, asset] of pairs) {
      externalCounts.set(external, (externalCounts.get(external) ?? 0) + 1);
      assetCounts.set(asset, (assetCounts.get(asset) ?? 0) + 1);
    }
    rows = pairs.map((cols, index) => {
      const [external = '', asset = ''] = cols;
      const result = compileAssetMapping({ entries: [{ externalId: external, assetId: asset }] }, assets);
      const issue = cols.length !== 2 ? '列数有误' : !result.ok ? result.reason.replace('资产映射配置错误：第 1 条', '')
        : externalCounts.get(external)! > 1 ? '外部编号重复' : assetCounts.get(asset)! > 1 ? '模型资产重复' : '';
      return { external, asset, issue, lineNumber: lines[index].number };
    }).sort((a, b) => Number(Boolean(b.issue)) - Number(Boolean(a.issue)));
    const errors = rows.filter(row => row.issue).length;
    issues.parentElement!.hidden = !errors;
    if (!errors) issues.checked = false;
    feedback.textContent = `共 ${rows.length} 行，编号匹配 ${rows.length - errors} 行，待核对 ${errors} 行`;
    renderPage();
  }
  issues.onchange = () => { page = 0; renderPage(); };
  pane.querySelector('form')!.addEventListener('submit', event => { event.preventDefault(); check(); });
  pane.addEventListener('click', e => {
    const button = (e.target as Element).closest<HTMLButtonElement>('[data-page]');
    if (button && !button.disabled) { page += Number(button.dataset.page); renderPage(); }
  });
  check();
}
