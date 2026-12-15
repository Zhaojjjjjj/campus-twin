import { operationsRequest } from './operations';
import { escapeHtml as h } from './html';

export function mountCollectorTools(root: HTMLElement, signal: AbortSignal) {
  root.innerHTML = `<details open><summary>采集诊断</summary><p>连接状态、业务状态和设备新鲜度分别判断；本页不代表现场验收。</p><div class="workspace-row-actions"><label>楼栋<input data-building value="A" maxlength="8" size="5"></label><label>楼层<input data-floor type="number" min="1" max="1000" value="3"></label><button class="workspace-button" data-refresh>刷新楼层诊断</button></div><p data-diagnostic role="status"></p><details><summary>设备接收明细</summary><div data-devices></div></details></details><button class="workspace-button" data-notifications>通知与维护窗口</button><section data-notification hidden></section><p data-tool-error role="alert"></p>`;
  const error = root.querySelector<HTMLElement>('[data-tool-error]')!;
  const work = async (fn: () => Promise<void>) => { try { error.textContent = ''; await fn(); } catch (e) { if (!signal.aborted) error.textContent = (e as Error).message; } };
  const stamp = (n?: number | null) => n ? new Date(n).toLocaleString('zh-CN', { hour12: false }) : '尚无有效记录';
  const refresh = () => work(async () => {
    const building = root.querySelector<HTMLInputElement>('[data-building]')!.value.trim();
    const floor = root.querySelector<HTMLInputElement>('[data-floor]')!.valueAsNumber - 1;
    if (!Number.isInteger(floor) || floor < 0) throw Error('楼层须为正整数');
    const d = await operationsRequest<any>(`telemetry/diagnostics?building=${encodeURIComponent(building)}&floor=${floor}`, signal);
    if (signal.aborted) return;
    root.querySelector('[data-diagnostic]')!.textContent = `来源 ${d.health.source} · ${d.health.configured ? d.health.connected ? '已连接' : '未连接' : '未配置'}；有效样本 ${d.health.accepted} / 迟到或重复 ${d.health.stale} / 无效 ${d.health.invalid} / 未映射 ${d.health.unmapped}（进程累计）。最后消息：${stamp(d.health.lastReceivedAtMs)}；最后有效样本：${stamp(d.health.lastAcceptedAtMs)}。本楼层已登记 ${d.counts.registered}，已绑定 ${d.counts.bound}，有样本 ${d.counts.sampled}，过期 ${d.counts.stale}，业务状态未知 ${d.counts.unknown}。`;
    root.querySelector('[data-devices]')!.innerHTML = d.devices.map((a: any) => `<p>${h(a.id)} · ${h(a.modelId || '未绑定模型')} · ${h(a.status)} · ${a.stale ? '数据过期' : '未过期或未启用阈值'} · 服务端有效接收 ${h(stamp(a.receivedAtMs))}</p>`).join('') || '<p>该范围尚无登记实物；不以模拟资产填充。</p>';
  });
  root.querySelector('[data-refresh]')!.addEventListener('click', refresh, { signal });
  const notification = root.querySelector<HTMLElement>('[data-notification]')!;
  const loadNotifications = () => work(async () => {
    const d = await operationsRequest<any>('notifications', signal);
    if (signal.aborted) return;
    notification.hidden = false;
    notification.innerHTML = `<h4>通知投递与维护窗口</h4><p>${d.enabled ? '外发已由服务端显式启用' : '外发默认关闭'} · 签收后处理时限 ${d.resolveMinutes == null ? '未启用' : h(d.resolveMinutes) + ' 分钟'}。窗口按本机时区输入、保存为 UTC，仅延后通知，不改变事件。</p><form data-maintenance class="order-form"><label>开始时间<input type="datetime-local" name="start" required></label><label>结束时间<input type="datetime-local" name="end" required></label><label>楼栋（可空）<input name="building" maxlength="8"></label><label>采集来源（可空）<input name="source" maxlength="200"></label><label>原因<input name="reason" maxlength="200" required></label><button class="workspace-button">新增维护窗口</button></form><h5>维护窗口</h5>${d.maintenance.map((w: any) => `<p>${h(stamp(w.startMs))} — ${h(stamp(w.endMs))} · ${h(w.buildingId || '全部楼栋')} · ${h(w.reason)} <button class="workspace-button" data-remove="${h(w.id)}">取消窗口</button></p>`).join('') || '<p>暂无维护窗口</p>'}<h5>最近 100 条投递记录</h5>${d.deliveries.map((r: any) => `<p>${h(r.eventId)} · ${h(r.phase)} · ${h(r.status)} · 尝试 ${h(r.attempts)} 次 ${h(r.lastError || '')}${['failed', 'review'].includes(r.status) ? ` <button class="workspace-button" data-retry="${h(r.id)}">核对后重排队</button>` : ''}</p>`).join('') || '<p>暂无投递记录</p>'}`;
    notification.querySelector<HTMLFormElement>('form')!.onsubmit = e => { e.preventDefault(); void work(async () => {
      const data = new FormData(e.currentTarget as HTMLFormElement);
      await operationsRequest('notifications', signal, 'POST', { action: 'maintenance', startMs: new Date(String(data.get('start'))).getTime(), endMs: new Date(String(data.get('end'))).getTime(), buildingId: data.get('building'), source: data.get('source'), reason: data.get('reason') });
      await loadNotifications();
    }); };
    notification.querySelectorAll<HTMLButtonElement>('[data-remove],[data-retry]').forEach(button => button.onclick = () => void work(async () => {
      await operationsRequest('notifications', signal, 'POST', { action: button.dataset.remove ? 'remove-maintenance' : 'retry', id: button.dataset.remove ?? button.dataset.retry });
      await loadNotifications();
    }));
  });
  root.querySelector('[data-notifications]')!.addEventListener('click', loadNotifications, { signal });
  void refresh();
}
