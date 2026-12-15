import { createWorkspace, type WorkspaceSection } from './workspace';
import { store } from '../data/store';
import { getModelAssets } from '../data/modelCatalog';
import { ViewBookmarks } from '../data/bookmarks';
import { configuredSource } from '../data/configuredSource';
import { MockTwinSource } from '../data/mockSource';
import { CAMPUS, DATA_SOURCE } from '../config/campus';
import {
  decodeSpatialHash,
  encodeSpatialHash,
  normalizeSpatialView,
  type SpatialViewV1,
  type SpatialCatalog
} from '../navigation';
import { createInteriorPlan } from '../world/interior-plan';
import { presentSourceHealth } from './dataQuality';

export function mountNoWebGL() {
  const root = document.getElementById('ui')!;
  document.getElementById('boot-status')?.remove();
  document.getElementById('webgl-error')!.hidden = true;
  document.getElementById('viewport')!.hidden = true;
  document.body.classList.add('no-webgl-mode');
  for (const asset of getModelAssets()) store.register(asset);
  const source = configuredSource();
  store.bindSource(source);
  source.start();
  window.addEventListener('pagehide', () => source.stop());
  window.addEventListener('pageshow', e => {
    if (e.persisted) source.start();
  });
  const catalog: SpatialCatalog = {
    buildings: CAMPUS.buildings,
    assets: store.assets,
    hasRoom: (bid, f, id) => {
      const b = CAMPUS.buildings.find(b => b.id === bid);
      return !!b && createInteriorPlan(b, f).rooms.some(room => room.id === id);
    },
    elevatorFloor: id => store.elevatorTel.get(id)?.floor
  };
  const home = document.createElement('main');
  home.className = 'no-webgl-home';
  home.innerHTML =
    '<h1>智谷科创园运维工作台</h1><p>当前浏览器无法显示三维场景。仍可按设备位置查询和交接工单。</p><p data-source role="status" aria-live="polite"></p><nav aria-label="工作台入口"><button data-tab="search">搜索设备</button><button data-tab="assets">实物资产</button><button data-tab="incidents">共享事件</button><button data-tab="orders">交接台账</button></nav><h2>当前位置</h2><p data-position role="status"></p><p data-feedback role="status" aria-live="polite"></p><button data-return hidden>返回搜索结果</button><button data-trend hidden>历史趋势</button>';
  root.append(home);
  const sourceStatus = home.querySelector<HTMLElement>('[data-source]')!;
  const feedback = home.querySelector<HTMLElement>('[data-feedback]')!;
  function refreshSourceStatus() {
    const health = store.sourceHealth;
    sourceStatus.textContent = `数据来源：${store.sourceLabel} · ${presentSourceHealth(health).sourceLabel}${health.error ? ' · ' + health.error : ''}`;
  }
  store.onHealth(refreshSourceStatus);
  refreshSourceStatus();
  function read() {
    return location.hash
      ? decodeSpatialHash(location.hash, catalog)
      : normalizeSpatialView({ version: 1, level: 'campus' }, catalog);
  }
  let route = read();
  function render() {
    const view = route.view;
    const asset = view.target.kind === 'asset' ? store.assets.get(view.target.id) : undefined;
    const building = CAMPUS.buildings.find(b => b.id === view.buildingId);
    const room = view.target.kind === 'room' ? view.target.id : asset?.roomName;
    const back = home.querySelector<HTMLButtonElement>('[data-return]')!;
    const origin = asset && workspace.getReturnSection(asset.id);
    const returnLabels: Partial<Record<NonNullable<typeof origin>, string>> = {
      search: '返回搜索结果', events: '返回会话事件', orders: '返回当前工单',
      incidents: '返回共享事件', inspections: '返回巡检项', acceptance: '返回现场验收'
    };
    back.hidden = !origin || !returnLabels[origin];
    back.textContent = origin ? returnLabels[origin] ?? '返回结果' : '返回结果';
    back.onclick = () => { if(asset) workspace.returnToResults(asset.id,back); };
    const trend = home.querySelector<HTMLButtonElement>('[data-trend]')!;
    trend.hidden = asset?.type!=='sensor';
    trend.onclick = () => { if(asset) workspace.openTrend(asset.id,trend); };
    home.querySelector('[data-position]')!.textContent = [
      building?.name ?? '园区总览',
      view.floorIdx == null ? '' : view.floorIdx + 1 + 'F',
      room,
      asset?.name,
      asset?.id,
      route.warning
    ]
      .filter(Boolean)
      .join(' · ');
  }
  function applyView(view: SpatialViewV1): boolean {
    route = normalizeSpatialView(view, catalog);
    history.pushState(null, '', encodeSpatialHash(route.view));
    render();
    return true;
  }
  const workspace = createWorkspace(root, {
    buildings: CAMPUS.buildings,
    assets: store.assets,
    events: store.events,
    bookmarks: new ViewBookmarks(catalog),
    mapping: DATA_SOURCE.assetMapping,
    getState: id => store.getState(id),
    getFreshness: id => store.getFreshness(id),
    getHealth: () => store.sourceHealth,
    getSourceLabel: () => store.sourceLabel,
    onState: cb => store.onAny(id => cb(id)),
    onFreshness: cb => store.onFreshness(cb),
    onHealth: cb => store.onHealth(cb),
    simulateSensor() {
      if (source instanceof MockTwinSource) source.toggleDemoSensor();
    },
    getView: () => route.view,
    applyView,
    locateAsset(id) {
      const asset = store.assets.get(id);
      const building = asset && CAMPUS.buildings.find(item => item.id === asset.buildingId);
      if (!asset || !building || !Number.isInteger(asset.floorIdx) || asset.floorIdx < 0 || asset.floorIdx >= building.floors) {
        feedback.textContent = `无法定位设备 ${id}：资产或楼层登记无效。`;
        return false;
      }
      applyView({
        ...route.view,
        level: 'floor',
        buildingId: asset.buildingId,
        floorIdx: asset.floorIdx,
        target: { kind: 'asset', id }
      });
      feedback.textContent = '';
      return true;
    },
    beforeOpen: () => (document.activeElement instanceof HTMLElement ? document.activeElement : undefined),
    onOriginChange:render
  });
  for (const button of home.querySelectorAll<HTMLButtonElement>('[data-tab]'))
    button.onclick = () => workspace.open(button.dataset.tab as WorkspaceSection, button);
  window.addEventListener('keydown', e => {
    if (e.key === '/' && !document.querySelector('dialog[open]')) {
      e.preventDefault();
      workspace.open('search');
    }
  });
  window.addEventListener('hashchange', () => {
    route = read();
    render();
  });
  render();
}
