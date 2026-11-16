/** 资产详情面板渲染 */
import type { AssetInfo, AssetState } from '../data/types';
import { ASSET_TYPE_NAME } from '../data/types';
import { floorLabel } from '../data/types';

export interface DetailButton {
  label: string;
  kind?: 'primary' | 'warn';
  run: () => void;
}

const STATUS_TEXT: Record<string, string> = {
  online: '在线',
  offline: '离线',
  warning: '告警',
  alarm: '报警'
};

export function renderDetail(
  el: HTMLElement,
  info: AssetInfo,
  state: AssetState | undefined,
  buttons: DetailButton[],
  onClose: () => void
): void {
  const status = state?.status ?? 'online';
  const rows: string[] = [];
  for (const [k, v] of Object.entries(info.meta)) {
    rows.push(`<div class="kv"><span>${k}</span><b>${v}</b></div>`);
  }
  if (state?.metrics) {
    for (const [k, v] of Object.entries(state.metrics)) {
      rows.push(`<div class="kv live"><span>${k}</span><b>${v}</b></div>`);
    }
  }
  if (state?.occupied !== undefined) {
    rows.push(
      `<div class="kv live"><span>使用状态</span><b class="${state.occupied ? 'c-blue' : ''}">${state.occupied ? '使用中' : '空闲'}</b></div>`
    );
  }

  el.innerHTML = `
    <div class="d-head">
      <div>
        <h3>${info.name}</h3>
        <p>${ASSET_TYPE_NAME[info.type]} · ${info.id}</p>
      </div>
      <button class="d-close" title="关闭">×</button>
    </div>
    <div class="d-chips">
      <span class="chip">${info.buildingName}</span>
      <span class="chip">${floorLabel(info.floorIdx)}</span>
      ${info.roomName ? `<span class="chip">${info.roomName}</span>` : ''}
      <span class="chip st-${status}">${STATUS_TEXT[status] ?? status}</span>
    </div>
    <div class="d-body">${rows.join('')}</div>
    ${buttons.length ? `<div class="d-actions">${buttons.map((b, i) => `<button class="btn ${b.kind ?? ''}" data-act="${i}">${b.label}</button>`).join('')}</div>` : ''}
  `;
  el.querySelector('.d-close')?.addEventListener('click', onClose);
  el.querySelectorAll('button[data-act]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const i = Number((btn as HTMLElement).dataset.act);
      buttons[i]?.run();
    });
  });
}
