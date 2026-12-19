/** 运行期数据源配置解析：优先 URL 查询参数，其次 Vite 环境变量，默认透传 campus.ts 配置。 */
import type { DataSrcCfg } from './campus';

export interface DataSourceEnv {
  VITE_DATA_SOURCE_MODE?: string;
  VITE_DATA_SOURCE?: string;
  VITE_DATA_SOURCE_WS_URL?: string;
  VITE_DATA_SOURCE_REST_URL?: string;
  VITE_DATA_SOURCE_REST_POLL_MS?: string;
}

const MAX_POLL_MS = 2_147_483_647;
const CONTROL_CHARS = /[\x00-\x1f\x7f]/;

function parseMode(raw: string | null | undefined): DataSrcCfg['mode'] | undefined {
  const value = raw?.trim().toLowerCase();
  if (value === 'mock' || value === 'ws' || value === 'rest') return value;
  return undefined;
}

function validateWsUrl(raw: string | null | undefined): string | undefined {
  const value = raw?.trim();
  if (!value || CONTROL_CHARS.test(value)) return undefined;
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'ws:' || parsed.protocol === 'wss:' ? value : undefined;
  } catch {
    return undefined;
  }
}

function validateRestUrl(raw: string | null | undefined): string | undefined {
  const value = raw?.trim();
  if (!value || CONTROL_CHARS.test(value)) return undefined;
  if (value.startsWith('/')) {
    return !value.startsWith('//') && !/\s/.test(value) ? value : undefined;
  }
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:' ? value : undefined;
  } catch {
    return undefined;
  }
}

function parsePollMs(raw: string | null | undefined): number | undefined {
  const value = raw?.trim();
  if (!value) return undefined;
  const num = Number(value);
  if (!Number.isFinite(num) || num <= 0 || num > MAX_POLL_MS) return undefined;
  return Math.round(num);
}

export function resolveDataSource(
  base: DataSrcCfg,
  search = '',
  env: DataSourceEnv = {}
): DataSrcCfg {
  const params = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search);
  const hasQuery = params.has('source') || params.has('wsUrl') || params.has('restUrl') || params.has('restPollMs');
  const hasEnv = Boolean(
    env.VITE_DATA_SOURCE_MODE || env.VITE_DATA_SOURCE ||
    env.VITE_DATA_SOURCE_WS_URL || env.VITE_DATA_SOURCE_REST_URL || env.VITE_DATA_SOURCE_REST_POLL_MS
  );
  if (!hasQuery && !hasEnv) return base;

  const queryMode = parseMode(params.get('source'));
  const envMode = parseMode(env.VITE_DATA_SOURCE_MODE ?? env.VITE_DATA_SOURCE);
  const mode = queryMode ?? envMode ?? base.mode;

  let wsUrl = base.wsUrl;
  if (env.VITE_DATA_SOURCE_WS_URL !== undefined && env.VITE_DATA_SOURCE_WS_URL !== '') {
    wsUrl = validateWsUrl(env.VITE_DATA_SOURCE_WS_URL);
  }
  if (params.has('wsUrl')) {
    wsUrl = validateWsUrl(params.get('wsUrl'));
  }

  let restUrl = base.restUrl;
  if (env.VITE_DATA_SOURCE_REST_URL !== undefined && env.VITE_DATA_SOURCE_REST_URL !== '') {
    restUrl = validateRestUrl(env.VITE_DATA_SOURCE_REST_URL);
  }
  if (params.has('restUrl')) {
    restUrl = validateRestUrl(params.get('restUrl'));
  }

  const queryPollMs = parsePollMs(params.get('restPollMs'));
  const envPollMs = parsePollMs(env.VITE_DATA_SOURCE_REST_POLL_MS);
  const restPollMs = queryPollMs ?? envPollMs ?? base.restPollMs;

  return {
    mode,
    ...(wsUrl !== undefined ? { wsUrl } : {}),
    ...(restUrl !== undefined ? { restUrl } : {}),
    ...(restPollMs !== undefined ? { restPollMs } : {})
  };
}
