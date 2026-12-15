import { DATA_SOURCE } from '../config/campus';
import { configurationError } from '../config/runtime';
import { store } from './store';
import { MockTwinSource } from './mockSource';
import { WsTwinSource, RestTwinSource, UnavailableTwinSource } from './remoteSource';
import { compileAssetMapping, type CompiledAssetMapping } from './assetMapping';
import type { TwinSource } from './types';

export function configuredSource(): TwinSource {
  if (configurationError) return new UnavailableTwinSource('unknown', configurationError);
  let compiledAssetMapping: CompiledAssetMapping | undefined;
  let sourceConfigError: string | undefined;
  if (DATA_SOURCE.assetMapping !== undefined) {
    if (DATA_SOURCE.mode === 'mock' || DATA_SOURCE.mode === 'collector') {
      sourceConfigError = '客户端映射仅用于直接连接的 WebSocket 或 REST 来源';
    } else {
      const compiled = compileAssetMapping(DATA_SOURCE.assetMapping, store.assets);
      if (!compiled.ok) sourceConfigError = compiled.reason;
      else compiledAssetMapping = compiled.value;
    }
  }
  const sourceOptions = compiledAssetMapping ? { mapping: compiledAssetMapping } : undefined;
  let source: TwinSource;
  if (sourceConfigError) {
    source = new UnavailableTwinSource('unknown', sourceConfigError);
  } else if (DATA_SOURCE.mode === 'collector') {
    source = new RestTwinSource('./api/telemetry', DATA_SOURCE.restPollMs, undefined, {
      readOnlyReason: '常驻采集为只读数据源',
      requireReceptionMetadata: true
    });
  } else if (DATA_SOURCE.mode === 'ws') {
    source = DATA_SOURCE.wsUrl
      ? new WsTwinSource(DATA_SOURCE.wsUrl, sourceOptions)
      : new UnavailableTwinSource('ws', '配置错误：未设置 WebSocket 地址');
  } else if (DATA_SOURCE.mode === 'rest') {
    source = DATA_SOURCE.restUrl
      ? new RestTwinSource(DATA_SOURCE.restUrl, DATA_SOURCE.restPollMs, undefined, sourceOptions)
      : new UnavailableTwinSource('rest', '配置错误：未设置 REST 地址');
  } else {
    source = new MockTwinSource();
  }
  return source;
}
