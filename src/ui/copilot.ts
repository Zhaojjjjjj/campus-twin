/** Spatial Copilot drawer UI: natural-language spatial queries, quick prompts and one-click 3D jump cards. */
import type { CopilotResponse, SpatialCopilot } from '../core/copilot';
import { icon } from './icons';

export interface CopilotOverlay {
  readonly isOpen: boolean;
  open(): void;
  close(restoreFocus?: boolean): void;
  toggle(): void;
  submit(prompt: string): Promise<CopilotResponse>;
  dispose(): void;
}

const SUGGESTIONS = [
  '全园区状态概览',
  'B座温度最高的房间',
  '哪些传感器数据过期了',
  '打开温度热力图',
  '查看异常告警设备',
  '打开 4D 时间轴回放'
];

export function createCopilotOverlay(
  root: HTMLElement,
  copilot: SpatialCopilot,
  callbacks: { onOpenChange?(open: boolean): void } = {}
): CopilotOverlay {
  const panel = document.createElement('section');
  panel.id = 'copilot-panel';
  panel.className = 'panel copilot-panel';
  panel.setAttribute('aria-label', '空间指令助手');
  panel.hidden = true;

  panel.innerHTML = `
    <div class="copilot-head">
      <div class="copilot-title">${icon('spark')}<div><strong>空间指令助手</strong><span>自然语言查态势 · 一步直达 3D 位置</span></div></div>
      <button type="button" class="icon-btn copilot-close" aria-label="关闭空间助手">${icon('close')}</button>
    </div>
    <div class="copilot-prompts" role="group" aria-label="常用指令"></div>
    <div class="copilot-thread" id="copilot-thread" role="log" aria-live="polite">
      <p class="copilot-welcome">可输入房间、资产、传感器排序或视图指令，例如“B座温度最高的房间”、“打开CO2热力图”、“飞到A座3楼”。</p>
    </div>
    <form class="copilot-form" id="copilot-form">
      <input type="text" id="copilot-input" class="copilot-input" placeholder="输入空间指令…" autocomplete="off" aria-label="输入空间指令" />
      <button type="submit" class="btn primary copilot-send">执行</button>
    </form>
  `;
  root.appendChild(panel);

  const promptsEl = panel.querySelector<HTMLElement>('.copilot-prompts')!;
  const threadEl = panel.querySelector<HTMLElement>('#copilot-thread')!;
  const formEl = panel.querySelector<HTMLFormElement>('#copilot-form')!;
  const inputEl = panel.querySelector<HTMLInputElement>('#copilot-input')!;
  const closeBtn = panel.querySelector<HTMLButtonElement>('.copilot-close')!;

  for (const text of SUGGESTIONS) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'copilot-chip';
    chip.textContent = text;
    chip.addEventListener('click', () => { void submit(text); });
    promptsEl.appendChild(chip);
  }

  let openState = false;
  let opener: HTMLElement | null = null;

  function renderTurn(prompt: string, res: CopilotResponse): void {
    const welcome = threadEl.querySelector('.copilot-welcome');
    if (welcome) welcome.remove();

    const turn = document.createElement('article');
    turn.className = 'copilot-turn';

    const qEl = document.createElement('p');
    qEl.className = 'copilot-q';
    qEl.textContent = prompt;
    turn.appendChild(qEl);

    const aEl = document.createElement('p');
    aEl.className = 'copilot-a';
    aEl.textContent = res.answer;
    turn.appendChild(aEl);

    if (res.items.length) {
      const list = document.createElement('div');
      list.className = 'copilot-items';
      for (const item of res.items) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'copilot-item';
        const main = document.createElement('span');
        main.className = 'copilot-item-main';
        const title = document.createElement('strong');
        title.textContent = item.label;
        const sub = document.createElement('span');
        sub.textContent = item.detail;
        main.append(title, sub);
        btn.appendChild(main);
        if (item.badge) {
          const badge = document.createElement('span');
          badge.className = `copilot-badge is-${item.severity ?? 'normal'}`;
          badge.textContent = item.badge;
          btn.appendChild(badge);
        }
        btn.addEventListener('click', () => item.run());
        list.appendChild(btn);
      }
      turn.appendChild(list);
    }

    threadEl.appendChild(turn);
    // Keep thread bounded to recent 16 turns.
    while (threadEl.children.length > 16) threadEl.firstElementChild?.remove();
    threadEl.scrollTop = threadEl.scrollHeight;
  }

  async function submit(prompt: string): Promise<CopilotResponse> {
    const trimmed = prompt.trim();
    const res = await copilot.ask(trimmed);
    renderTurn(trimmed || '全园区状态概览', res);
    return res;
  }

  function open(): void {
    if (openState) { inputEl.focus(); return; }
    opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    openState = true;
    panel.hidden = false;
    callbacks.onOpenChange?.(true);
    inputEl.focus();
  }

  function close(restoreFocus = true): void {
    if (!openState) return;
    openState = false;
    panel.hidden = true;
    callbacks.onOpenChange?.(false);
    if (restoreFocus && opener && opener.isConnected) opener.focus();
    opener = null;
  }

  const onSubmit = (event: Event) => {
    event.preventDefault();
    const value = inputEl.value.trim();
    if (!value) return;
    inputEl.value = '';
    void submit(value);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }
  };
  const onCloseClick = () => close(true);

  formEl.addEventListener('submit', onSubmit);
  panel.addEventListener('keydown', onKeyDown);
  closeBtn.addEventListener('click', onCloseClick);

  return {
    get isOpen() { return openState; },
    open,
    close,
    toggle() { if (openState) close(true); else open(); },
    submit,
    dispose() {
      formEl.removeEventListener('submit', onSubmit);
      panel.removeEventListener('keydown', onKeyDown);
      closeBtn.removeEventListener('click', onCloseClick);
      panel.remove();
    }
  };
}
