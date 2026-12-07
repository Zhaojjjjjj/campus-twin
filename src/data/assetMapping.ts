/** Explicit external device identity only; no metric translation or command reverse mapping. */
import type { AssetInfo } from './types';
import { isRecord, type Validation } from './validation';

export interface AssetMappingConfig {
  entries: Array<{ externalId: string; assetId: string }>;
}

export interface CompiledAssetMapping {
  readonly size: number;
  resolve(externalId: string): string | undefined;
}

export const MAX_MAPPING_ENTRIES = 20000;
const validId = (id: unknown): id is string => typeof id === 'string' && id.length > 0 && id.length <= 160 &&
  id.trim() === id && id.trim().length > 0 && !/[\x00-\x1f\x7f-\x9f]/.test(id);

export function compileAssetMapping(input: unknown, assets: ReadonlyMap<string, AssetInfo>): Validation<CompiledAssetMapping> {
  const fail = (reason: string): Validation<never> => ({ ok: false, reason: `资产映射配置错误：${reason}` });
  if (!isRecord(input) || Object.keys(input).some(key => key !== 'entries') || !Array.isArray(input.entries)) {
    return fail('必须提供 entries 数组');
  }
  if (!input.entries.length || input.entries.length > MAX_MAPPING_ENTRIES) return fail('条目数量必须为 1–20000');
  const mapping = new Map<string, string>();
  const targets = new Set<string>();
  for (const [index, entry] of input.entries.entries()) {
    const context = `第 ${index + 1} 条`;
    if (!isRecord(entry) || Object.keys(entry).some(key => key !== 'externalId' && key !== 'assetId')) return fail(`${context}结构无效`);
    if (!validId(entry.externalId) || !validId(entry.assetId)) return fail(`${context}标识为空、过长或含无效字符`);
    if (mapping.has(entry.externalId)) return fail(`${context}外部标识重复`);
    if (targets.has(entry.assetId)) return fail(`${context}目标资产重复，不支持多点聚合`);
    if (!assets.has(entry.assetId)) return fail(`${context}目标资产未注册`);
    mapping.set(entry.externalId, entry.assetId);
    targets.add(entry.assetId);
  }
  // The mutable dictionary stays private; callers cannot weaken strict-hit semantics.
  return { ok: true, value: Object.freeze({ size: mapping.size, resolve: (externalId: string) => mapping.get(externalId) }) };
}
