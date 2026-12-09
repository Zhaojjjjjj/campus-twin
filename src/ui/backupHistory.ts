import { escapeHtml as h } from './html';
import { downloadCsv } from './download';
import { localDateRange } from './localDateRange';

export interface BackupAttempt {
  result: 'created' | 'existing' | 'failed'; checkedAt: number; snapshotAt: number | null; problem: string | null;
}
type HistoryRow = BackupAttempt & { actor?: string | null; origin: 'legacy' | 'task' | 'retry' | 'temporary' };
export const backupResults = { created: '备份成功', existing: '已有快照校验通过', failed: '备份失败' };
interface HistoryFilters { from: string; through: string; result: string }
interface HistoryPage { history: HistoryRow[]; total: number; matched: number; page: number; pageSize: number; snapshot: string }
const localTime = (ms: number) => new Date(ms).toLocaleString('zh-CN', { hour12: false });
const source = (row: HistoryRow) => row.actor ? '手动重试' : row.origin === 'legacy' ? '升级前记录' : '备份任务';

export function mountBackupHistory(details: HTMLDetailsElement, filters: HistoryFilters, endpoint: string,
  authorize: () => Promise<boolean>, sessionChanged: () => void) {
  details.innerHTML = `<summary>备份历史</summary>
    <div class="backup-history-filters">
      <label class="workspace-field"><span>检查开始日期</span><input type="date" name="from"></label>
      <label class="workspace-field"><span>检查结束日期</span><input type="date" name="through"></label>
      <label class="workspace-field"><span id="backup-history-result-label">执行结果</span><select name="result" aria-labelledby="backup-history-result-label"><option value="">全部结果</option>
      ${Object.entries(backupResults).map(([key, label]) => `<option value="${key}">${label}</option>`).join('')}</select></label>
    </div>
    <div class="workspace-row-actions"><button type="button" class="workspace-button" data-clear>清除筛选</button>
    <button type="button" class="workspace-button" data-export disabled>导出筛选结果（CSV）</button></div>
    <p data-count aria-live="polite"></p><p data-error aria-live="polite" hidden></p><ol aria-label="备份执行记录"></ol>
    <nav class="workspace-pagination" aria-label="备份历史分页" hidden><button type="button" class="workspace-button" data-prev>上一页</button>
    <span aria-live="polite"></span><button type="button" class="workspace-button" data-next>下一页</button></nav>`;
  const from = details.querySelector<HTMLInputElement>('[name=from]')!;
  const through = details.querySelector<HTMLInputElement>('[name=through]')!;
  const result = details.querySelector<HTMLSelectElement>('select')!;
  const download = details.querySelector<HTMLButtonElement>('[data-export]')!;
  const count = details.querySelector<HTMLElement>('[data-count]')!;
  const error = details.querySelector<HTMLElement>('[data-error]')!;
  const list = details.querySelector('ol')!, nav = details.querySelector('nav')!;
  const prev = nav.querySelector<HTMLButtonElement>('[data-prev]')!, next = nav.querySelector<HTMLButtonElement>('[data-next]')!;
  from.value = filters.from; through.value = filters.through; result.value = filters.result;
  let data: HistoryPage | undefined;
  let query: URLSearchParams | undefined;
  let loading: AbortController | undefined, exporting: AbortController | undefined;
  let disposed = false;

  async function response(params: URLSearchParams, signal: AbortSignal, type: string) {
    const res = await fetch(endpoint + '?' + params, { cache: 'no-store', signal });
    if (res.status === 401 || res.status === 403) { if (!disposed && !signal.aborted) sessionChanged(); }
    if (!res.ok || !res.headers.get('Content-Type')?.includes(type)) {
      throw new Error(res.status === 409 ? '历史记录已变化，请刷新台账后重试。' : '备份历史请求失败，请重试。');
    }
    return res;
  }
  function controls() {
    download.disabled = !!loading || !!exporting || !data?.matched;
    prev.disabled = !!loading || !data || data.page <= 1;
    next.disabled = !!loading || !data || data.page * data.pageSize >= data.matched;
  }
  async function load(page = 1, snapshot?: string) {
    if (!details.open || disposed) return;
    loading?.abort();
    const controller = new AbortController();
    loading = controller;
    const params = new URLSearchParams({ page: String(page) });
    if (snapshot !== undefined) params.set('snapshot', snapshot);
    const range = localDateRange(from, through);
    Object.assign(filters, { from: from.value, through: through.value, result: result.value });
    data = undefined; query = undefined; error.hidden = true;
    controls();
    list.replaceChildren();
    if (!range) {
      count.textContent = '请填写有效的日期范围，开始日期须早于或等于结束日期。';
      nav.hidden = true; loading = undefined; return;
    }
    if (from.value) params.set('from', String(range.start));
    if (through.value) params.set('until', String(range.until));
    if (result.value) params.set('result', result.value);
    count.textContent = '读取中…';
    try {
      const res = await response(params, controller.signal, 'application/json');
      const found: HistoryPage = await res.json();
      if (controller.signal.aborted || disposed) return;
      data = found; query = params;
      count.textContent = found.total ? `匹配 ${found.matched} 条，共 ${found.total} 条` : '暂无备份执行记录';
      const pages = Math.ceil(found.matched / found.pageSize);
      nav.hidden = pages <= 1;
      nav.querySelector('span')!.textContent = `第 ${found.page} / ${pages} 页`;
      list.innerHTML = found.history.map(row => `<li><time>${h(localTime(row.checkedAt))}</time> · <strong>${h(backupResults[row.result])}</strong>
        <span>${h(source(row))}${row.actor ? ' · ' + h(row.actor) : ''}</span>${row.problem ? `<p>${h(row.problem)}</p>` : ''}</li>`).join('');
      list.scrollTop = 0;
    } catch (failure) {
      if (!controller.signal.aborted && !disposed) {
        nav.hidden = true;
        count.textContent = failure instanceof Error ? failure.message : '历史记录暂不可用';
      }
    } finally {
      if (loading === controller) { loading = undefined; controls(); }
    }
  }
  prev.onclick = () => { if (data) void load(data.page - 1, data.snapshot); };
  next.onclick = () => { if (data) void load(data.page + 1, data.snapshot); };
  details.addEventListener('toggle', () => { if (details.open) void load(); });
  details.addEventListener('input', () => void load());
  details.querySelector('[data-clear]')!.addEventListener('click', () => {
    from.value = through.value = result.value = '';
    void load();
  });
  download.addEventListener('click', async () => {
    if (download.disabled || !data || !query) return;
    const params = new URLSearchParams(query);
    params.set('snapshot', data.snapshot);
    params.set('format', 'csv');
    params.set('tz', Intl.DateTimeFormat().resolvedOptions().timeZone);
    const controller = new AbortController();
    exporting = controller;
    controls(); error.hidden = true;
    try {
      if (!await authorize() || disposed) return;
      const res = await response(params, controller.signal, 'text/csv');
      const file = await res.blob();
      if (disposed) return;
      downloadCsv(file, '备份历史');
    } catch (failure) {
      if (!disposed) { error.hidden = false; error.textContent = failure instanceof Error ? failure.message : '导出失败，请重试。'; }
    } finally { exporting = undefined; controls(); }
  });
  return {
    refresh(changed: boolean) { if (!loading && (!data || (changed && data.page === 1))) void load(); },
    dispose() { disposed = true; loading?.abort(); exporting?.abort(); }
  };
}
