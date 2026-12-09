import { operationsRequest } from './operations';

export function watchOverdueIncidents(root: HTMLElement, open: (opener: HTMLElement) => void) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'incident-reminder';
  button.setAttribute('aria-live', 'polite');
  button.hidden = true;
  button.onclick = () => open(button);
  root.append(button);
  let active: AbortController | undefined,
    timer: number | undefined,
    disposed = false;
  async function refresh() {
    window.clearTimeout(timer);
    active?.abort();
    const controller = new AbortController();
    active = controller;
    try {
      if (document.hidden) return;
      const { count } = await operationsRequest<{ count: number }>(
        'incidents?view=overdue',
        controller.signal
      );
      if (disposed || controller !== active) return;
      button.hidden = !count;
      const copy = count ? '超时未签收 ' + count + ' 起' : '';
      if (button.textContent !== copy) button.textContent = copy;
    } catch {
      if (controller === active) button.hidden = true;
    } finally {
      if (!disposed && controller === active) timer = window.setTimeout(refresh, 30000);
    }
  }
  window.addEventListener('twin-duty-change', refresh);
  document.addEventListener('visibilitychange', refresh);
  void refresh();
  return () => {
    disposed = true;
    active?.abort();
    window.clearTimeout(timer);
    button.remove();
    window.removeEventListener('twin-duty-change', refresh);
    document.removeEventListener('visibilitychange', refresh);
  };
}
