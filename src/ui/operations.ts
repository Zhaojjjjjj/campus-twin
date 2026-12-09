import { escapeHtml as h } from './html';

export async function operationsRequest<T>(
  path: string,
  signal?: AbortSignal,
  method = 'GET',
  body?: unknown
): Promise<T> {
  const response = await fetch('./api/' + path, {
    method,
    signal,
    cache: 'no-store',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined
  });
  if (!response.headers.get('Content-Type')?.includes('application/json'))
    throw new Error('无法连接运维服务');
  const result = await response.json();
  if (!response.ok) throw Object.assign(new Error(result.error || '请求失败'), { status: response.status });
  return result as T;
}
export function showOperationError(pane: HTMLElement, error: unknown, login: () => void) {
  const message = error instanceof Error ? error.message : '读取失败，请重试';
  pane.innerHTML = '<p role="alert">' + h(message) + '</p>';
  if ((error as { status?: number })?.status === 401) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'workspace-button';
    button.textContent = '登录工单账号';
    button.onclick = login;
    pane.append(button);
  }
}
export interface AssetLocation {
  buildingId: string;
  floorIdx: number | null;
  roomId: string;
  modelId: string;
}
export function formatLocation(value: Partial<AssetLocation> | null | undefined) {
  return value
    ? [value.buildingId, value.floorIdx == null ? '' : value.floorIdx + 1 + 'F', value.roomId, value.modelId]
        .filter(Boolean)
        .join(' · ')
    : '';
}
