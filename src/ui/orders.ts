import { mountBackupHistory, backupResults, type BackupAttempt } from './backupHistory';
import type { SessionEvent } from '../data/events';
import { floorLabel, type AssetInfo, type SourceHealth } from '../data/types';
import { escapeHtml as h } from './html';
import { formatLocation } from './operations';
import { showIncidentTimeline, type SharedEvent } from './incidentLedger';
import { localDateRange } from './localDateRange';

interface User { name: string; role: 'viewer' | 'operator' | 'admin' }
const roleName = { viewer: '只读', operator: '值班员', admin: '管理员' };
type Status = 'open' | 'review' | 'closed';
const labels: Record<Status, string> = { open: '处理中', review: '待复核', closed: '已结案' };
const statusFilters = { active: '未结案', all: '全部状态', ...labels };
interface BackupStatus {
  scheduling: 'enabled' | 'disabled' | 'invalid';
  history: { id?: number }[];
  last: (BackupAttempt & { failureKey?: string }) | null;
}
interface Order {
  id: string; assetId: string; source: string; title: string; eventKey: string; owner: string; status: Status;
  eventId?: string; inspectionId?: string; physicalId?: string; locationText?: string; currentModelId?:string|null; lastNote?:string;
  revision: number; startedAtMs: number; recoveredAtMs: number | null;
  history: { atMs: number; actor?: string; owner: string; status: Status; note: string }[];
}
const date = (ms: number) => new Date(ms).toLocaleString('zh-CN', { hour12: false });
const sourceNames = { mock: '模拟数据', ws: 'WebSocket', rest: 'REST', unknown: '未知来源' };
const eventKey = (e: SessionEvent) => [e.assetId, e.startedAtMs, e.id].join('/');
const api = './api/work-orders';
async function request<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await fetch(url, { method, headers: body ? { 'Content-Type': 'application/json' } : {}, body: JSON.stringify(body), cache: 'no-store' });
  if (!response.headers.get('Content-Type')?.includes('application/json')) throw new Error('无法连接交接台账，请检查工单服务');
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || '工单服务暂不可用'), { status: response.status });
  return result;
}

export function createOrderPane(pane: HTMLElement, assets: ReadonlyMap<string, AssetInfo>,
  getSource: () => SourceHealth['kind'], locate: (id: string, orderId?: string) => void, history: () => readonly SessionEvent[], inspection:(planId:string,orderId:string)=>void) {
  let version = 0;
  let user: User | null = null;
  let resumeAfterLogin: (() => void) | undefined;
  let queryVersion=0;
  let statusFilter: keyof typeof statusFilters = 'active';
  let orderFrom = '', orderThrough = '';
  let orderQuery = '', orderPage = 1;
  let editing: Order | undefined;
  let incident: SessionEvent | SharedEvent | undefined;
  let draftSource: SourceHealth['kind'] = 'unknown';
  const tracked = new Map<string, string>();
  const message = (value: string) => { pane.querySelector<HTMLElement>('[role=status]')!.textContent = value; };
  const errorText = (error: unknown) => error instanceof Error ? error.message : '工单服务暂不可用';

  function loginForm(resume: () => void) {
    Object.assign(historyFilters, { from: '', through: '', result: '' });
    user = null;
     orderQuery = ''; orderPage = 1; statusFilter = 'active';
    orderFrom = orderThrough = '';
    resumeAfterLogin = resume;
    pane.innerHTML = `<h3>登录交接台账</h3><form class="order-form" data-login>
      <label class="workspace-field">工单账号<input name="name" autocomplete="username" required maxlength="64"></label>
      <label class="workspace-field">密码<input name="password" type="password" autocomplete="current-password" required maxlength="256"></label>
      <p class="workspace-row-meta">请使用服务管理员为你创建的工单账号。</p>
      <button class="workspace-button workspace-primary">登录</button></form><p role="status"></p>`;
    pane.querySelector('input')?.focus();
  }
  async function identify(token: number, resume: () => void) {
    const current = await request<User | null>(api + '/session');
    if (token !== version) return false;
    if (!current) { loginForm(resume); return false; }
    user = current;
    return true;
  }
  function accountBar() {
    return `<div class="order-head"><span>${h(user!.name)} · ${roleName[user!.role]}</span>
      <div>${user!.role === 'admin' ? '<a class="workspace-button" href="./api/work-orders/backup" download>下载工单备份</a>' : ''}
      <button type="button" class="workspace-button" data-act="logout">退出登录</button></div></div>`;
  }
  const historyFilters = { from: '', through: '', result: '' };
  let backupTimer: number | undefined;
  let backupGeneration = 0;
  let historyView: ReturnType<typeof mountBackupHistory> | undefined;
  function stopBackupWatch() {
    historyView?.dispose(); historyView = undefined;
    backupGeneration++;
    window.clearTimeout(backupTimer);
  }
  function showBackupStatus() {
    if (user?.role !== 'admin' || pane.hidden || !pane.closest('dialog')?.open) return;
    const section = document.createElement('section');
    section.className = 'order-backup-status';
    section.setAttribute('aria-label', '自动备份状态');
    section.innerHTML = `<h3>自动备份</h3><dl>
      <div><dt>最近备份时间</dt><dd data-snapshot>读取中…</dd></div>
      <div><dt>最近检查时间</dt><dd data-checked>读取中…</dd></div>
      <div><dt>备份结果</dt><dd data-outcome>读取中…</dd></div></dl>
      <p data-fetch hidden></p><p role="alert" hidden></p>
      <button type="button" class="workspace-button" data-retry hidden>重试备份</button><p data-retry-feedback aria-live="polite" hidden></p>
      <details></details>`;
    pane.querySelector('.order-head')!.after(section);
    const generation = backupGeneration;
    const current = () => generation === backupGeneration && section.isConnected && !pane.hidden && pane.closest('dialog')?.open;
    historyView = mountBackupHistory(section.querySelector('details')!, historyFilters, api + '/backup-history', async () => {
      const account = await request<User | null>(api + '/session');
      if (!current()) return false;
      if (account?.role === 'admin' && account.name === user?.name) return true;
      void list();
      return false;
    }, () => void list());
    const update = (selector: string, text: string) => {
      const node = section.querySelector<HTMLElement>(selector)!;
      if (node.textContent !== text) node.textContent = text;
      node.hidden = !text;
    };
    const retry = section.querySelector<HTMLButtonElement>('[data-retry]')!;
    let failureKey: string | null = null;
    let refreshId = 0, retrying = false;
    let lastHistoryKey: string | undefined;
    retry.addEventListener('click', async () => {
      if (!current() || retrying || failureKey === null) return;
      retrying = true;
      retry.disabled = true;
      retry.textContent = '重试中…';
      update('[data-retry-feedback]', '');
      try {
        await request(api + '/backup-retry', 'POST', { failureKey });
        if (current()) update('[data-retry-feedback]', '备份重试完成');
      } catch (error) {
        if (current()) update('[data-retry-feedback]', errorText(error));
      } finally {
        retrying = false;
        if (current()) { retry.textContent = '重试备份'; await refresh(); }
      }
    });
    async function refresh() {
      if (!current()) return;
      const id = ++refreshId;
      window.clearTimeout(backupTimer);
      try {
        const { scheduling, last, history } = await request<BackupStatus>(api + '/backup-status?summary=1');
        if (!current() || id !== refreshId) return;
        update('[data-snapshot]', last?.snapshotAt ? date(last.snapshotAt) : '暂无快照时间记录');
        update('[data-checked]', last ? date(last.checkedAt) : '尚无执行记录');
        const result = last ? backupResults[last.result] : '尚无执行记录';
        update('[data-outcome]', result);
        failureKey = scheduling === 'enabled' && last?.result === 'failed' ? last.failureKey ?? null : null;
        retry.hidden = failureKey === null;
        retry.disabled = retrying || retry.hidden;
        const historyKey = String(history[0]?.id ?? last?.failureKey ?? last?.checkedAt ?? '');
        historyView?.refresh(historyKey !== lastHistoryKey);
        lastHistoryKey = historyKey;
        const policy = scheduling === 'invalid' ? '自动备份配置无效，请检查服务端备份设置。' : '';
        update('[data-fetch]', scheduling === 'disabled' ? '自动备份已关闭' : '');
        update('[role=alert]', [policy, last?.result === 'failed' ? '最近一次自动备份失败。' + (last.problem ?? '') : ''].filter(Boolean).join(' '));
      } catch (error) {
        if (!current() || id !== refreshId) return;
        retry.disabled = true;
        const status = (error as { status?: number }).status;
        if (status === 401 || status === 403) { void list(); return; }
        for (const cell of section.querySelectorAll('dd')) if (cell.textContent === '读取中…') cell.textContent = '暂无数据';
        update('[data-fetch]', '备份状态读取失败。可刷新台账重试。');
      }
      if (current() && id === refreshId) backupTimer = window.setTimeout(refresh, 60000);
    }
    void refresh();
  }
  async function recover(event: SessionEvent) {
    const key = eventKey(event), id = tracked.get(key);
    if (!user || user.role === 'viewer' || !event.resolvedAtMs) return;
    try {
      if(!id) {
        await request(api+'/observed-recoveries','POST',{events:[{key,at:event.resolvedAtMs}]});
        return;
      }
      await request(api + '/' + id, 'PATCH', { eventKey: key, recoveredAtMs: event.resolvedAtMs });
      tracked.delete(key);
    } catch { /* Opening the ledger retries observed recoveries retained in session history. */ }
  }
  function track(order: Order) {
    if (!user || user.role === 'viewer' || order.eventId || order.recoveredAtMs != null) return;
    tracked.set(order.eventKey, order.id);
    const recovered = history().find(event => eventKey(event) === order.eventKey && event.resolvedAtMs);
    if (recovered) return recover(recovered);
  }
  function locationText(id: string) {
    const info = assets.get(id);
    return info ? [info.buildingName, floorLabel(info.floorIdx), info.roomName, id].filter(Boolean).join(' · ') : id;
  }
  function editor() {
    stopBackupWatch();
    ++version;
    const item = editing, closed = item?.status === 'closed', id = item?.assetId ?? incident!.assetId!;
    const choices: Status[] = item?.status === 'review' && user?.role === 'admin' ? ['review', 'closed', 'open'] : ['open', 'review'];
    const shared = incident && 'sourceKey' in incident ? incident : undefined;
    const source = item?.source ?? shared?.sourceKey ?? draftSource;
    const modelId = item?.eventId || item?.physicalId ? item.currentModelId : shared ? shared.location?.modelId : id;
    const canLocate = !!modelId && assets.has(modelId);
    pane.innerHTML = `${accountBar()}<div class="order-head"><button class="workspace-button" data-act="list">返回台账</button>
      <button class="workspace-button" data-act="locate" ${!canLocate ? 'disabled title="当前实物尚未绑定可定位的模型"' : ''}>定位设备</button></div>
      <h3>${h(item?.title ?? incident?.title)}</h3><p class="workspace-row-meta">${h(item?.locationText ?? (shared ? formatLocation(shared.location) : locationText(id)))} · ${h(sourceNames[source as keyof typeof sourceNames] ?? source)}</p>
      <p>异常发生 ${h(date(item?.startedAtMs ?? incident!.startedAtMs))}</p>
      ${item ? `<p>工单编号 ${h(item.id)}</p>${item.inspectionId ? '<button class="workspace-button" data-act="inspection">查看原巡检项</button>' : ''}<p>设备恢复时间　${item.recoveredAtMs ? h(date(item.recoveredAtMs)) : '暂无恢复记录'}</p>
      <ol class="order-history">${item.history.map(entry => `<li><b>${h(labels[entry.status])} · ${h(entry.owner)}</b> · 操作人 ${h(entry.actor ?? '历史记录未登记')} <time>${h(date(entry.atMs))}</time><p>${h(entry.note)}</p></li>`).join('')}</ol>` : ''}
      ${closed || user?.role === 'viewer' ? '' : `<form class="order-form"><label class="workspace-field">负责人或班组<input name="owner" required maxlength="80" value="${h(item?.owner)}"></label>
      ${item ? `<label class="workspace-field">处理状态<select name="status">${choices.map(status => `<option value="${status}" ${item.status === status ? 'selected' : ''}>${labels[status]}</option>`).join('')}</select></label>` : ''}
      <label class="workspace-field">处理说明与下一步<textarea name="note" required maxlength="1000" rows="3"></textarea></label>
      <button class="workspace-button workspace-primary" type="submit">${item ? '保存交接记录' : '确认派单'}</button></form>`}
      <section data-timeline></section><p role="status"></p>`;
    if(item?.eventId) void showIncidentTimeline(pane.querySelector('[data-timeline]')!,item.eventId);
  }
  function filters() {
    const range = localDateRange(pane.querySelector<HTMLInputElement>('[name=orderFrom]')!,pane.querySelector<HTMLInputElement>('[name=orderThrough]')!);
    if (!range) return;
    const params = new URLSearchParams({view:'summary',status:statusFilter,q:orderQuery,page:String(orderPage)});
    if(Number.isFinite(range.start)) params.set('from',String(range.start));
    if(Number.isFinite(range.until)) params.set('until',String(range.until));
    return params;
  }
  async function exportOrders(button:HTMLButtonElement) {
    const params=filters();
    if(!params || button.disabled) return;
    const token=version;
    button.disabled=true;
    params.set('format','csv');params.set('tz',Intl.DateTimeFormat().resolvedOptions().timeZone);
    try {
      const account = await request<User|null>(api+'/session');
      if(token!==version || !button.isConnected)return;
      if(!account || account.name!==user?.name || account.role!==user.role){void list();return;}
      const link=document.createElement('a');
      link.href=api+'?'+params;link.download='工单台账.csv';
      document.body.append(link);link.click();link.remove();
    } catch(error){if(token===version)message('导出工单失败：'+errorText(error));}
    finally{if(token===version&&button.isConnected)button.disabled=false;}
  }
  async function renderOrders(feedback='') {
    const params=filters(), seq=++queryVersion, token=version;
    const ul=pane.querySelector('ul')!;
    const nav=pane.querySelector<HTMLElement>('[aria-label="工单分页"]')!;
    const download=pane.querySelector<HTMLButtonElement>('[data-act=export]')!;
    download.disabled=true;
    if(!params){ul.replaceChildren();nav.hidden=true;message('请填写有效的日期范围，开始日期须早于或等于结束日期。');return;}
    try{
      const data=await request<{rows:Order[];total:number;matched:number;page:number;pages:number}>(api+'?'+params);
      if(seq!==queryVersion||token!==version)return;
      orderPage=data.page;
      message(feedback||(data.matched?'共 '+data.matched+' 张工单':data.total?'没有匹配的工单，可调整日期、状态或搜索词。':'暂无工单，可从设备异常派单。'));
      ul.innerHTML=data.rows.map(r=>`<li class="order-row"><button class="workspace-button" data-order="${h(r.id)}">${h(r.title)}</button><p>${h(labels[r.status])} · ${h(r.owner)} · ${h(r.locationText||locationText(r.assetId))}</p><p>${h(r.lastNote)}</p></li>`).join('');
      nav.hidden=data.pages<=1;nav.querySelector('span')!.textContent='第 '+data.page+' / '+data.pages+' 页';
      nav.querySelector<HTMLButtonElement>('[data-act=prev]')!.disabled=data.page<=1;
      nav.querySelector<HTMLButtonElement>('[data-act=next]')!.disabled=data.page>=data.pages;
      download.disabled=!data.matched;
    } catch(error){
      if(token!==version||seq!==queryVersion)return;
      if((error as {status?:number}).status===401){loginForm(()=>void list());return;}
      ul.replaceChildren();nav.hidden=true;message(errorText(error));
    }
  }
  async function openOrder(id:string) {
    const token=++version;
    try {
      const order=await request<Order>(api+'/'+encodeURIComponent(id));
      if(token!==version)return;
      editing=order;void track(order);editor();
    } catch(error){if(token===version)void list(errorText(error));}
  }
  async function list(feedback = '', orderId?: string) {
    stopBackupWatch();
    const token = ++version;
    incident = undefined; editing = undefined;
    pane.innerHTML = `<div class="order-filters">
      <label class="workspace-field">搜索工单<input type="search" data-order-query placeholder="工单编号、标题、负责人或设备位置" value="${h(orderQuery)}" disabled></label>
      <label class="workspace-field"><span id="order-status-label">工单状态</span><select aria-labelledby="order-status-label" data-order-status disabled>
      ${Object.entries(statusFilters).map(([value, label]) => `<option value="${value}" ${statusFilter === value ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
      </div><div class="order-date-range">
      <label class="workspace-field"><span>异常发生开始日期</span><input type="date" name="orderFrom" value="${h(orderFrom)}" disabled></label>
      <label class="workspace-field"><span>异常发生结束日期</span><input type="date" name="orderThrough" value="${h(orderThrough)}" disabled></label>
      </div><div class="workspace-row-actions"><button type="button" class="workspace-button" data-act="list">刷新台账</button>
      <button type="button" class="workspace-button" data-act="export" disabled>导出工单（CSV）</button></div>
      <p role="status">读取台账中…</p><ul class="workspace-list"></ul>
      <nav class="workspace-pagination" aria-label="工单分页" hidden><button type="button" class="workspace-button" data-act="prev">上一页</button>
      <span aria-live="polite"></span><button type="button" class="workspace-button" data-act="next">下一页</button></nav>`;
    try {
      if (!await identify(token, () => void list(feedback, orderId))) return;
      pane.insertAdjacentHTML('afterbegin', accountBar());
      showBackupStatus();
      if (orderId) { await openOrder(orderId); return; }
      if(user?.role !== 'viewer') {
        const retained=history().filter(e=>e.kind==='incident'&&e.resolvedAtMs);
        for(let i=0;i<retained.length;i+=20) {
          void request(api+'/observed-recoveries','POST',{events:retained.slice(i,i+20).map(e=>({key:eventKey(e),at:e.resolvedAtMs}))}).catch(()=>{});
        }
      }
      for (const field of pane.querySelectorAll<HTMLInputElement | HTMLSelectElement>('.order-filters :disabled, .order-date-range :disabled')) field.disabled = false;
      await renderOrders(feedback);
    } catch (error) { if (token === version) message(errorText(error)); }
  }
  pane.addEventListener('click', e => {
    const button = (e.target as Element).closest<HTMLButtonElement>('button');
    if (!button) return;
    if (button.dataset.act === 'logout') {
      stopBackupWatch();
      const token = ++version;
      button.disabled = true;
      void request(api + '/session', 'DELETE').then(() => {
        user = null; window.dispatchEvent(new Event('twin-duty-change')); tracked.clear();  incident = undefined; editing = undefined;
        void list();
      }).catch(error => { if (token === version) message(errorText(error)); button.disabled = false; });
      return;
    }
    if (button.dataset.act === 'inspection' && editing?.inspectionId) inspection(editing.inspectionId,editing.id);
    if (button.dataset.act === 'list') void list();
    if (button.dataset.act === 'export') void exportOrders(button);
    if (button.dataset.act === 'prev' || button.dataset.act === 'next') {
      orderPage += button.dataset.act === 'prev' ? -1 : 1;
      renderOrders();
      pane.querySelector('[data-order-query]')?.scrollIntoView({ block: 'nearest' });
    }
    if (button.dataset.act === 'locate') {
      const shared = incident && 'sourceKey' in incident ? incident : undefined;
      const modelId = editing?.currentModelId ?? shared?.location?.modelId ?? editing?.assetId ?? incident?.assetId;
      if(modelId && assets.has(modelId)) locate(modelId,editing?.id);
    }
    if (button.dataset.order) {
      void openOrder(button.dataset.order);
    }
  });
  pane.addEventListener('input', e => {
    const input = e.target;
    if (!(input instanceof HTMLInputElement)) return;
    if (input.hasAttribute('data-order-query')) orderQuery = input.value;
    else if (input.name === 'orderFrom') orderFrom = input.value;
    else if (input.name === 'orderThrough') orderThrough = input.value;
    else return;
    orderPage = 1;
    renderOrders();
  });
  pane.addEventListener('change', e => {
    if (e.target instanceof HTMLSelectElement && e.target.hasAttribute('data-order-status')) {
      statusFilter = e.target.value as keyof typeof statusFilters;
      orderPage = 1;
      renderOrders();
    }
  });
  pane.addEventListener('submit', async e => {
    e.preventDefault();
    const form = e.target as HTMLFormElement, submit = form.querySelector('button')!;
    if (submit.disabled) return;
    const fields = Object.fromEntries(new FormData(form));
    const token = version, event = incident, item = editing;
    submit.disabled = true;
    try {
      if (form.hasAttribute('data-login')) {
        const current = await request<User>(api + '/session', 'POST', fields);
        if (token !== version) return;
        user = current;
        window.dispatchEvent(new Event('twin-duty-change'));
        const resume = resumeAfterLogin;
        resumeAfterLogin = undefined;
        if (resume) resume(); else void list();
        return;
      }
      const order = item ? await request<Order>(api + '/' + item.id, 'PATCH', { ...fields, revision: item.revision })
        : await request<Order>(api, 'POST', { ...fields, assetId: event!.assetId, title: event!.title, startedAtMs: event!.startedAtMs,
          eventKey: eventKey(event!), source: draftSource,locationText:locationText(event!.assetId!),
          ...('sourceKey' in event! ? {eventId:event!.id} : {}) });
      await track(order);
      if (token === version) await list(item ? '已保存交接记录' : '工单已登记');
    } catch (error) {
      if (token === version && !form.hasAttribute('data-login') && (error as {status?: number}).status === 401) {
        loginForm(() => {
          if (user?.role === 'viewer') { void list(); return; }
          editor();
          const restored = pane.querySelector<HTMLFormElement>('.order-form');
          if (restored) for (const [name, value] of Object.entries(fields)) {
            const input = restored.elements.namedItem(name);
            if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement || input instanceof HTMLSelectElement) input.value = String(value);
          }
        });
      } else if (token === version) message(errorText(error));
    }
    finally { submit.disabled = false; }
  });
  async function draft(event: SessionEvent) {
    const token = ++version;
    editing = undefined; incident = event; draftSource = getSource();
    pane.innerHTML = '<p role="status">正在读取账号…</p>';
    try {
      if (!await identify(token, () => void draft(event))) return;
      if (user?.role === 'viewer') { await list('当前账号仅可查阅工单'); return; }
      editor();
      pane.querySelector<HTMLInputElement>('input[name=owner]')?.focus();
    } catch (error) { if (token === version) message(errorText(error)); }
  }
  return { list, recover, draft, stopBackupWatch, login(resume:()=>void) { ++version; loginForm(resume); } };
}
