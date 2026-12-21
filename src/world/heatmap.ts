/** Pure spatial heatmap computation & alarm x-ray beacon projection data. Zero DOM/WebGL coupling. */
import type { AssetFreshness, AssetInfo, AssetState } from '../data/types';
import type { SensorMetricFreshness } from '../data/sensor-readings';

export type HeatmapMode = 'off' | 'temperature' | 'co2' | 'alarm';

export interface HeatmapLegend {
  mode: Exclude<HeatmapMode, 'off'>;
  title: string;
  unit: string;
  stops: { label: string; color: string }[];
  note: string;
}

export interface RoomHeatSample {
  roomId: string;
  status: 'ok' | 'stale' | 'empty';
  color: number;
  opacity: number;
  value?: number;
  label: string;
}

export interface HeatmapReader {
  getAssetsByRoom(roomId: string): AssetInfo[];
  getState(id: string): AssetState | undefined;
  getFreshness(id: string): AssetFreshness;
  getSensorMetricFreshness(id: string): ReadonlyMap<string, SensorMetricFreshness> | undefined;
}

export const HEATMAP_LEGENDS: Record<Exclude<HeatmapMode, 'off'>, HeatmapLegend> = {
  temperature: {
    mode: 'temperature',
    title: '空间温度场',
    unit: '°C',
    stops: [
      { label: '18°C', color: '#4f968f' },
      { label: '24°C', color: '#cfa954' },
      { label: '30°C+', color: '#c8503e' },
      { label: '过期/无数据', color: '#9aa29d' }
    ],
    note: '依据各房间环境传感器实时温度着色；过期数据灰显不伪造'
  },
  co2: {
    mode: 'co2',
    title: 'CO₂ 浓度场',
    unit: 'ppm',
    stops: [
      { label: '400', color: '#56987a' },
      { label: '800', color: '#d49a45' },
      { label: '1200+', color: '#c84b3c' },
      { label: '过期/无数据', color: '#9aa29d' }
    ],
    note: '依据房间 CO₂ 指标着色；超 950 ppm 标示偏高'
  },
  alarm: {
    mode: 'alarm',
    title: '异常与告警密度',
    unit: '项',
    stops: [
      { label: '正常', color: '#589779' },
      { label: '告警', color: '#d6963e' },
      { label: '报警', color: '#cf4838' },
      { label: '离线', color: '#8a928f' }
    ],
    note: '聚合房间内所有设备的报警 / 告警 / 离线状态'
  }
};

function lerpRgb(c0: number, c1: number, t: number): number {
  const k = Math.max(0, Math.min(1, t));
  const r0 = (c0 >> 16) & 0xff, g0 = (c0 >> 8) & 0xff, b0 = c0 & 0xff;
  const r1 = (c1 >> 16) & 0xff, g1 = (c1 >> 8) & 0xff, b1 = c1 & 0xff;
  const r = Math.round(r0 + (r1 - r0) * k);
  const g = Math.round(g0 + (g1 - g0) * k);
  const b = Math.round(b0 + (b1 - b0) * k);
  return (r << 16) | (g << 8) | b;
}

function rampColor(t: number, low: number, mid: number, high: number): number {
  const k = Math.max(0, Math.min(1, t));
  return k < 0.5 ? lerpRgb(low, mid, k * 2) : lerpRgb(mid, high, (k - 0.5) * 2);
}

function readNumericMetric(metrics: Record<string, number | string> | undefined, keys: readonly string[]): { key: string; value: number } | null {
  if (!metrics) return null;
  for (const key of keys) {
    const raw = metrics[key];
    if (typeof raw === 'number' && Number.isFinite(raw)) return { key, value: raw };
    if (typeof raw === 'string') {
      const parsed = Number.parseFloat(raw);
      if (Number.isFinite(parsed)) return { key, value: parsed };
    }
  }
  return null;
}

export function computeRoomHeatmap(mode: Exclude<HeatmapMode, 'off'>, roomId: string, reader: HeatmapReader): RoomHeatSample {
  const assets = reader.getAssetsByRoom(roomId);
  if (mode === 'alarm') {
    let alarm = 0, warning = 0, offline = 0;
    for (const info of assets) {
      const st = reader.getState(info.id)?.status;
      if (st === 'alarm') alarm++;
      else if (st === 'warning') warning++;
      else if (st === 'offline') offline++;
    }
    if (alarm > 0) return { roomId, status: 'ok', color: 0xcf4838, opacity: 0.54, value: alarm, label: `${alarm} 项报警` };
    if (warning > 0) return { roomId, status: 'ok', color: 0xd6963e, opacity: 0.44, value: warning, label: `${warning} 项告警` };
    if (offline > 0) return { roomId, status: 'stale', color: 0x8a928f, opacity: 0.32, value: offline, label: `${offline} 项离线` };
    return { roomId, status: 'ok', color: 0x589779, opacity: 0.14, value: 0, label: '正常' };
  }

  const metricKeys = mode === 'temperature' ? ['温度', 'temp', 'temperature'] : ['CO2', 'CO₂', 'co2'];
  const sensors = assets.filter(a => a.type === 'sensor');
  let sawStale = false;
  let total = 0;
  let count = 0;

  for (const sensor of sensors) {
    const state = reader.getState(sensor.id);
    if (!state || state.status === 'offline' || state.status === 'unknown') {
      sawStale = true;
      continue;
    }
    const reading = readNumericMetric(state.metrics, metricKeys);
    if (!reading) continue;
    const metricFresh = reader.getSensorMetricFreshness(sensor.id)?.get(reading.key);
    const assetFresh = reader.getFreshness(sensor.id);
    if (metricFresh?.status === 'stale' || assetFresh.stale) {
      sawStale = true;
      continue;
    }
    total += reading.value;
    count++;
  }

  if (count === 0) {
    return {
      roomId,
      status: sawStale ? 'stale' : 'empty',
      color: 0x9aa29d,
      opacity: 0.30,
      label: sawStale ? '数据过期' : '无读数'
    };
  }

  const avg = total / count;
  if (mode === 'temperature') {
    const t = (avg - 18) / 12; // 18°C -> 30°C
    return {
      roomId,
      status: 'ok',
      color: rampColor(t, 0x4f968f, 0xcfa954, 0xc8503e),
      opacity: 0.42,
      value: Number(avg.toFixed(1)),
      label: `${avg.toFixed(1)}°C`
    };
  }
  const t = (avg - 400) / 800; // 400 -> 1200 ppm
  return {
    roomId,
    status: 'ok',
    color: rampColor(t, 0x56987a, 0xd49a45, 0xc84b3c),
    opacity: 0.42,
    value: Math.round(avg),
    label: `${Math.round(avg)} ppm`
  };
}

export interface AlarmBeacon {
  id: string;
  buildingId: string;
  buildingName: string;
  floorIdx: number;
  roomId?: string;
  assetId: string;
  assetName: string;
  severity: 'alarm' | 'warning';
  count: number;
  worldX: number;
  worldY: number;
  worldZ: number;
}
