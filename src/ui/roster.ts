import { escapeHtml as h } from './html';
import { operationsRequest, showOperationError } from './operations';

interface Task { title:string; owner?:string; note?:string }
interface Schedule {
  outgoing:string;
  incoming:string;
  day:string;
  shift:string;
  status:'scheduled'|'submitted'|'received';
}
interface Record extends Schedule {
  revision:number;
  sentBy?:string;
  sentAt?:number;
  receivedBy?:string;
  receivedAt?:number;
  note?:string;
  snapshot?:{ incidents:Task[]; claimed:Task[]; orders:Task[]; until:number };
}
export interface RosterView {
  user:{name:string;role:string};
  staff:string[];
  timezone:string;
  ended:boolean;
  period:{day:string;shift:string;start:number;end:number};
  record:Record|null;
  week:Schedule[];
}

const labels = {scheduled:'已排班', submitted:'待接班签认', received:'已交接'};
export function renderRoster(node:HTMLElement, data:RosterView, path:string, signal:AbortSignal,
  login:()=>void, refresh:()=>void, select:(day:string,shift:string)=>void) {
  const {record:r, user} = data;
  const time = (ms:number) => h(new Date(ms).toLocaleString('zh-CN',{timeZone:data.timezone}));
  const parts = ['<h3>值班排班与签认</h3><p>园区班次时区 · '+h(data.timezone)+'</p>'];
  if (data.week.length) parts.push('<details><summary>查看本周排班</summary><ul class="workspace-list">'+
    data.week.map((w,i)=>`<li><button class="workspace-button" data-week="${i}">${h(w.day)} ${w.shift==='8'?'白班':'夜班'}</button> · ${h(w.outgoing)} → ${h(w.incoming)} · ${labels[w.status]}</li>`).join('')+'</ul></details>');
  parts.push(r ? `<p>${labels[r.status]} · 交班人 ${h(r.outgoing)} → 接班人 ${h(r.incoming)}</p>` : '<p>本班尚未排班</p>');
  if (user.role==='admin' && (!r || r.status==='scheduled')) {
    const options = (name?:string) => '<option value="">请选择</option>'+data.staff.map(s=>
      `<option value="${h(s)}" ${s===name?'selected':''}>${h(s)}</option>`).join('');
    parts.push(`<form class="order-form" data-action="schedule"><div class="workspace-filter-grid">
      <label class="workspace-field">交班账号<select required name="outgoing">${options(r?.outgoing)}</select></label>
      <label class="workspace-field">接班账号<select required name="incoming">${options(r?.incoming)}</select></label></div>
      <button class="workspace-button">保存排班</button></form>`);
  }
  if (r?.status==='scheduled' && user.name===r.outgoing && user.role!=='viewer') {
    parts.push(data.ended ? `<form class="order-form" data-action="submit">
      <label class="workspace-field">交班重点<textarea maxlength="1000" name="note"></textarea></label>
      <button class="workspace-button">签交本班记录</button></form>` : '<p>本班结束后可签交。</p>');
  }
  if (r?.snapshot) {
    const snap = r.snapshot;
    parts.push(`<h4>签交快照</h4><p>截至 ${time(snap.until)} · ${h(r.sentBy)} 于 ${time(r.sentAt!)} 签交</p>
      <p>交班重点 · ${h(r.note || '无补充事项')}</p>`);
    const canReceive = r.status==='submitted' && user.name===r.incoming && user.role!=='viewer';
    const tasks = [...snap.incidents.map(t=>({...t,category:'未签收异常'})),
      ...snap.claimed.map(t=>({...t,category:'已签收待处理'})), ...snap.orders.map(t=>({...t,category:'工单'}))];
    parts.push('<form class="order-form" data-action="receive">'+(tasks.length ? '<ul class="workspace-list">'+tasks.map((t,i)=>
      `<li><label>${canReceive?'<input required type="checkbox" name="checked" value="'+i+'"> ':''}${h(t.category)} · ${h(t.title)}${t.owner?' · '+h(t.owner):''}</label>${t.note?'<p>'+h(t.note)+'</p>':''}</li>`).join('')+'</ul>' : '<p>本班无遗留待办。</p>')+
      (canReceive?'<button class="workspace-button">签认接班</button>':'')+'</form>');
    if (r.receivedAt) parts.push(`<p>${h(r.receivedBy)} 于 ${time(r.receivedAt)} 签认 · 已核对 ${tasks.length} 项</p>`);
  }
  node.innerHTML = parts.join('')+'<div data-feedback role="status"></div>';
  for (const button of node.querySelectorAll<HTMLButtonElement>('[data-week]')) button.onclick=()=>{
    const row=data.week[Number(button.dataset.week)];
    select(row.day,row.shift);
  };
  for (const form of node.querySelectorAll<HTMLFormElement>('form')) form.onsubmit=async e=>{
    e.preventDefault();
    const button=form.querySelector('button');
    if (!button || button.disabled) return;
    button.disabled=true;
    const values=new FormData(form);
    try {
      await operationsRequest(path,signal,'POST',{action:form.dataset.action,revision:r?.revision??0,
        ...Object.fromEntries(values),checked:values.getAll('checked').map(Number)});
      if (node.contains(form) && !signal.aborted) refresh();
    } catch (error) {
      if (node.contains(form) && !signal.aborted) showOperationError(node.querySelector('[data-feedback]')!,error,login);
    } finally {button.disabled=false;}
  };
}
