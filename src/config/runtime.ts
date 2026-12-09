import { DATA_SOURCE } from './campus';

export let configurationError = '';
export async function loadRuntimeConfig() {
  try {
    const response = await fetch('./twin-config.json', {
      cache: 'no-store',
      signal: AbortSignal.timeout(8000)
    });
    if (!response.ok) throw new Error();
    const config = await response.json();
    if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error();
    if (
      Object.keys(config).some((k) => !['mode', 'wsUrl', 'restUrl', 'restPollMs', 'assetMapping'].includes(k))
    )
      throw new Error();
    const { mode, wsUrl, restUrl, restPollMs } = { ...DATA_SOURCE, ...config };
    if (!['mock', 'collector', 'ws', 'rest'].includes(mode)) throw new Error();
    if (restPollMs !== undefined && (!Number.isSafeInteger(restPollMs) || restPollMs < 1)) throw new Error();
    if (mode === 'ws' || mode === 'rest') {
      const address = mode === 'ws' ? wsUrl : restUrl;
      if (typeof address !== 'string' || !address.trim()) throw new Error();
      const url = new URL(address, document.baseURI);
      if (!(mode === 'ws' ? ['ws:', 'wss:'] : ['http:', 'https:']).includes(url.protocol)) throw new Error();
    }
    Object.assign(DATA_SOURCE, { mode, wsUrl, restUrl, restPollMs });
    if ('assetMapping' in config) DATA_SOURCE.assetMapping = config.assetMapping;
  } catch {
    configurationError = '无法读取有效的 twin-config.json，请检查部署配置';
  }
}
