import { escapeHtml as h } from './html';
import { operationsRequest, showOperationError } from './operations';

interface Receipt {
  assetId: string;
  actor: string;
  acceptedMs: number;
  revision: number;
  currentRevision: number;
  modelId: string;
}
interface PreviewRow {
  line: number;
  id: string;
  source?: string;
  externalId?: string;
  modelId?: string;
  revision?: number;
  seenMs?: number;
  location?: string;
  issue: string;
  receipt?: Receipt;
}
export interface AcceptanceDraft {
  text: string;
  inspected: Set<string>;
}
const keyFor = (r: PreviewRow) => JSON.stringify([r.id, r.revision, r.modelId]);
const stamp = (ms: number) => new Date(ms).toLocaleString('zh-CN');

export function mountAcceptance(pane: HTMLElement, draft: AcceptanceDraft, login: () => void,
  locate: (id: string) => void) {
  const controller = new AbortController();
  const { signal } = controller;
  pane.innerHTML = `<h3>现场设备接入验收</h3><form class="order-form">
    <label class="workspace-field">现场设备清单<textarea name="manifest" rows="4" required placeholder="实物编号　采集来源　外部设备编号　模型编号"></textarea></label>
    <p>从表格复制以上四列，用 Tab 分隔，无需表头。每批最多 100 行。缺失绑定可在「实物资产」登记。</p>
    <button class="workspace-button">预览并核对清单</button></form>
    <p role="status"></p><ul class="workspace-list" data-preview></ul>
    <h4>最近验收记录</h4><ul class="workspace-list" data-recent></ul>`;
  const form = pane.querySelector('form')!;
  const input = form.querySelector('textarea')!;
  const status = pane.querySelector<HTMLElement>('[role=status]')!;
  const list = pane.querySelector<HTMLElement>('[data-preview]')!;
  const recent = pane.querySelector<HTMLElement>('[data-recent]')!;
  input.value = draft.text;
  let rows: PreviewRow[] = [];
  let version = 0;
  const error = (e: unknown) => { if (!signal.aborted) showOperationError(status,e,login); };
  async function history() {
    const data = await operationsRequest<{recent: Receipt[]}>('acceptance',signal);
    if (signal.aborted) return;
    recent.innerHTML = data.recent.map(r => `<li class="order-row">${h(r.assetId)} · ${h(r.modelId)} · ${h(r.actor)} · ${h(stamp(r.acceptedMs))}
      · ${r.revision === r.currentRevision ? '当前版本已验收' : '历史版本'}</li>`).join('') || '<li>暂无验收记录</li>';
  }
  async function preview() {
    const token = ++version;
    rows = [];
    list.replaceChildren();
    status.textContent = '正在核对台账和采集记录…';
    try {
      const data = await operationsRequest<{rows: PreviewRow[]; canEdit: boolean}>('acceptance/preview',signal,'POST',{text:draft.text});
      if (signal.aborted || version !== token) return;
      rows = data.rows;
      status.textContent = `共 ${rows.length} 行 · 待处理 ${rows.filter(r => r.issue).length} 行`;
      list.innerHTML = rows.map((r, i) => {
        const canLocate = !!r.location && !!r.modelId;
        return `<li class="order-row"><b>第 ${r.line} 行 · ${h(r.id || '缺少编号')}</b>
          <p>${h([r.source,r.externalId,r.modelId].filter(Boolean).join(' / '))}</p>
          ${r.location ? '<p>' + h(r.location) + '</p>' : ''}
          <p>${h(r.issue || (r.receipt ? '已验收 · ' + r.receipt.actor : '待核验位置'))}
          ${r.seenMs ? ' · 最近有效上报 ' + h(stamp(r.seenMs)) : ''}</p>
          ${canLocate ? '<button class="workspace-button" data-locate="' + i + '">定位核对</button>' : ''}
          ${data.canEdit && !r.issue && !r.receipt ? '<button class="workspace-button" data-confirm="' + i + '" ' +
            (draft.inspected.has(keyFor(r)) ? '' : 'disabled') + '>位置已核对，确认验收</button>' : ''}</li>`;
      }).join('');
    } catch (e) { if (version === token) error(e); }
  }
  input.oninput = () => {
    ++version;
    draft.text = input.value;
    draft.inspected.clear();
    rows = [];
    list.replaceChildren();
    status.textContent = '';
  };
  form.onsubmit = e => { e.preventDefault(); void preview(); };
  list.onclick = async e => {
    const b = (e.target as Element).closest('button');
    if (!b) return;
    const row = rows[Number(b.dataset.locate ?? b.dataset.confirm)];
    if (!row || !row.modelId) return;
    if (b.hasAttribute('data-locate')) {
      draft.inspected.add(keyFor(row));
      locate(row.modelId);
    } else if (b.hasAttribute('data-confirm')) {
      b.disabled = true;
      try {
        await operationsRequest('acceptance/confirm',signal,'POST',{id:row.id,source:row.source,
          externalId:row.externalId,modelId:row.modelId,revision:row.revision,locationConfirmed:true});
        if (!signal.aborted) { await preview(); await history(); }
      } catch (e) { error(e); b.disabled = false; }
    }
  };
  void history().catch(error);
  if (draft.text) void preview();
  return () => controller.abort();
}
