/** URL hash 深链解析与格式化，纯函数，无副作用。格式：#b=A&f=3&r=A-F3-R1&a=A-F3-SE-1 */

export interface DeepLinkState {
  buildingId?: string;
  /** 0-based floor index (encoded as 1-based `f` in URL hash). */
  floorIdx?: number;
  roomId?: string;
  assetId?: string;
}

const VALID_ID = /^[A-Za-z0-9_-]{1,64}$/;

function sanitizeId(raw: string | null): string | undefined {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  return VALID_ID.test(trimmed) ? trimmed : undefined;
}

export function parseDeepLink(hash: string): DeepLinkState | null {
  if (!hash) return null;
  let body = hash.startsWith('#') ? hash.slice(1) : hash;
  if (body.startsWith('?')) body = body.slice(1);
  if (!body) return null;

  let params: URLSearchParams;
  try {
    params = new URLSearchParams(body);
  } catch {
    return null;
  }

  const buildingId = sanitizeId(params.get('b'));
  const roomId = sanitizeId(params.get('r'));
  const assetId = sanitizeId(params.get('a'));

  let floorIdx: number | undefined;
  const rawFloor = params.get('f');
  if (rawFloor !== null && /^\d{1,3}$/.test(rawFloor.trim())) {
    const floorNum = Number(rawFloor.trim());
    if (Number.isInteger(floorNum) && floorNum >= 1) floorIdx = floorNum - 1;
  }

  const state: DeepLinkState = {};
  if (buildingId) state.buildingId = buildingId;
  if (floorIdx !== undefined) state.floorIdx = floorIdx;
  if (roomId) state.roomId = roomId;
  if (assetId) state.assetId = assetId;

  if (!state.buildingId && state.floorIdx === undefined && !state.roomId && !state.assetId) {
    return null;
  }
  return state;
}

export function formatDeepLink(state: DeepLinkState): string {
  const params = new URLSearchParams();
  if (state.buildingId && VALID_ID.test(state.buildingId)) {
    params.set('b', state.buildingId);
    if (state.floorIdx !== undefined && Number.isInteger(state.floorIdx) && state.floorIdx >= 0) {
      params.set('f', String(state.floorIdx + 1));
      if (state.roomId && VALID_ID.test(state.roomId)) {
        params.set('r', state.roomId);
      }
    }
  }
  if (state.assetId && VALID_ID.test(state.assetId)) {
    params.set('a', state.assetId);
  }
  const encoded = params.toString();
  return encoded ? `#${encoded}` : '';
}
