/** Shared, side-effect-free presentation of business state and source quality. */
import type { AssetFreshness, AssetState, SourceHealth } from '../data/types';

const STATUS_LABEL: Record<AssetState['status'], string> = {
  unknown: '待同步', online: '在线', offline: '离线', warning: '预警', alarm: '告警'
};

const SOURCE_STATUS_LABEL: Record<SourceHealth['status'], string> = {
  idle: '来源未连接', connecting: '来源连接中', connected: '来源已连接',
  degraded: '来源异常', stopped: '来源已停止'
};
const DETAIL_SOURCE_STATUS_LABEL: Record<SourceHealth['status'], string> = {
  idle: '尚未连接', connecting: '正在连接', connected: '已连接',
  degraded: '来源异常', stopped: '连接已停止'
};

export interface QualityTimestamp {
  kind: 'device' | 'received' | 'invalid' | 'none';
  label: string;
  text: string;
  datetime?: string;
  title?: string;
  clock?: string;
}

export interface DataQualityPresentation {
  statusLabel: string;
  syncLabel: string;
  freshnessLabel: string;
  sourceLabel: string;
  sourceError?: string;
  timestamp: QualityTimestamp;
}

export interface DataQualityInput {
  state?: AssetState;
  freshness?: Partial<AssetFreshness>;
  source?: SourceHealth;
  sourceContext?: 'workspace' | 'detail';
}

/** The same business status vocabulary is used in detail, search and event rows. */
export function presentStatus(status?: AssetState['status'], unknownLabel = '待同步'): string {
  return status === undefined || status === 'unknown' ? unknownLabel : STATUS_LABEL[status];
}

export function presentSourceHealth(
  source?: SourceHealth,
  context: DataQualityInput['sourceContext'] = 'workspace'
): Pick<DataQualityPresentation, 'sourceLabel' | 'sourceError'> {
  return {
    sourceLabel: source ? (context === 'detail' ? DETAIL_SOURCE_STATUS_LABEL : SOURCE_STATUS_LABEL)[source.status] : '来源状态未知',
    ...(source?.error ? { sourceError: source.error } : {})
  };
}

function timestampFor(dateMs: number, kind: 'device' | 'received'): QualityTimestamp {
  const date = new Date(dateMs);
  if (!Number.isFinite(date.getTime())) {
    return { kind: 'invalid', label: kind === 'device' ? '设备时间不可用' : '接收时间不可用', text: '更新时间不可用' };
  }
  const clock = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false });
  return {
    kind,
    label: kind === 'device' ? '设备时间' : '接收时间',
    text: `${kind === 'device' ? '更新于' : '接收于'} ${clock}`,
    datetime: date.toISOString(),
    title: `${kind === 'device' ? '设备上报时间' : '设备接收时间'}：${date.toLocaleString('zh-CN', { hour12: false })}`,
    clock
  };
}

/** Device telemetry time and per-asset receive time are deliberately separate domains. */
export function presentTimestamp(state?: AssetState, freshness?: Partial<AssetFreshness>): QualityTimestamp {
  if (state?.ts !== undefined) {
    if (state.ts === 0) return { kind: 'none', label: '暂无设备时间或接收时间', text: '暂无更新时间' };
    if (!Number.isFinite(state.ts) || state.ts < 0) {
      return { kind: 'invalid', label: '设备时间不可用', text: '更新时间不可用' };
    }
    return timestampFor(state.ts * 1000, 'device');
  }
  if (freshness?.synced && freshness.receivedAtMs !== undefined) {
    if (!Number.isFinite(freshness.receivedAtMs) || freshness.receivedAtMs < 0) {
      return { kind: 'invalid', label: '接收时间不可用', text: '更新时间不可用' };
    }
    return timestampFor(freshness.receivedAtMs, 'received');
  }
  return { kind: 'none', label: '暂无设备时间或接收时间', text: '暂无更新时间' };
}

export function presentDataQuality(input: DataQualityInput): DataQualityPresentation {
  const { state, freshness, source, sourceContext } = input;
  const sourcePresentation = presentSourceHealth(source, sourceContext);
  return {
    statusLabel: presentStatus(state?.status),
    syncLabel: freshness?.synced ? '已同步' : '尚未同步',
    freshnessLabel: freshness?.synced
      ? freshness.stale ? '数据已过期' : freshness.staleAfterMs === undefined ? '未配置过期判断' : '已配置过期判断，数据未过期'
      : freshness?.staleAfterMs === undefined ? '未配置过期判断' : '等待接收数据',
    ...sourcePresentation,
    timestamp: presentTimestamp(state, freshness)
  };
}
