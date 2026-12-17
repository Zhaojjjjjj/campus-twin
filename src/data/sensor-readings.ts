/** Read-only, per-metric evidence for remote environmental sensors. */
export const SENSOR_SAMPLE_MAX_AGE_MS = 60_000;
const MAX_CLOCK_LEAD_MS = 5_000;
const MAX_METRICS = 64;

type Metrics = Record<string, number | string>;
type MetricStamp = { receivedAtMs: number; sourceTsSec?: number };
export type SensorMetricFreshness = MetricStamp & {
  status: 'fresh' | 'unverified' | 'stale';
  expiresAtMs: number;
};

export class SensorReadings {
  private readonly stamps = new Map<string, MetricStamp>();

  /** A timestamped sample supersedes unversioned data, never the other way around. */
  merge(previous: Metrics | undefined, incoming: Metrics, ts: number | undefined, now: number): Metrics | undefined {
    // Zero is not a usable sample time. A future timestamp must not pin a metric's watermark.
    const sourceTsSec = ts === 0 ? undefined : ts;
    if (sourceTsSec !== undefined && sourceTsSec * 1000 > now + MAX_CLOCK_LEAD_MS) return undefined;
    let values: Metrics | undefined;
    for (const [name, value] of Object.entries(incoming)) {
      const current = this.stamps.get(name);
      if (current?.sourceTsSec !== undefined && (sourceTsSec === undefined || sourceTsSec <= current.sourceTsSec)) continue;
      if (!current && this.stamps.size >= MAX_METRICS) continue;
      if (!values) values = { ...previous };
      values[name] = value;
      this.stamps.set(name, {
        receivedAtMs: now,
        ...(sourceTsSec !== undefined ? { sourceTsSec } : {})
      });
    }
    return values;
  }

  freshness(now: number): ReadonlyMap<string, SensorMetricFreshness> {
    const result = new Map<string, SensorMetricFreshness>();
    for (const [name, stamp] of this.stamps) {
      const { sourceTsSec, receivedAtMs } = stamp;
      const sampleOrReceiveAtMs = sourceTsSec === undefined ? receivedAtMs : Math.min(receivedAtMs, sourceTsSec * 1000);
      const expiresAtMs = sampleOrReceiveAtMs + SENSOR_SAMPLE_MAX_AGE_MS;
      result.set(name, {
        ...stamp, expiresAtMs,
        status: now >= expiresAtMs ? 'stale' : sourceTsSec === undefined ? 'unverified' : 'fresh'
      });
    }
    return result;
  }
}
