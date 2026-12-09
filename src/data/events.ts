import type { AssetInfo, AssetState } from './types';

/** Internal producer provenance, never inferred from a source label or a wire alarm. */
export type StateEventContext = 'mock-drill' | 'mock-test';

export interface SessionEvent {
  readonly id: string;
  readonly kind: 'incident' | 'log' | 'drill' | 'test' | 'source-alarm';
  readonly assetId?: string;
  readonly title: string;
  readonly message?: string;
  readonly severity: 'info' | 'warning' | 'alarm';
  readonly highestSeverity: SessionEvent['severity'];
  readonly startedAtMs: number;
  readonly updatedAtMs: number;
  readonly resolvedAtMs?: number;
  readonly read: boolean;
  readonly active: boolean;
  readonly affectedCount?: number;
}

const abnormal = (status: AssetState['status']): boolean =>
  status === 'warning' || status === 'alarm' || status === 'offline';

/** Session-local records only; the registered catalog remains owned by the caller. */
export class SessionEvents {
  // At most one incident and one simulated self-test per registered asset, plus two aggregates.
  private live = new Map<string, SessionEvent>();
  private recovered: SessionEvent[] = [];
  private drillAffected = new Set<string>();
  private listeners = new Set<(record: SessionEvent) => void>();
  private pendingChanges: SessionEvent[] = [];
  private notifying = false;
  private sequence = 0;
  private currentRevision = 0;

  constructor(private readonly assets: ReadonlyMap<string, AssetInfo>) {}

  get active(): readonly SessionEvent[] {
    return Object.freeze([...this.live.values()].map(event => this.withImpact(event)));
  }
  get history(): readonly SessionEvent[] { return Object.freeze([...this.recovered]); }
  /** Published record revisions; suppressed drill device writes do not publish changes. */
  get revision(): number { return this.currentRevision; }

  onChange(cb: (record: SessionEvent) => void): () => void {
    const listener = (record: SessionEvent) => cb(record);
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  detachSource(): void {
    const active = [...this.live.values()].map(event => this.withImpact(event));
    this.live.clear();
    this.drillAffected.clear();
    for (const event of active) {
      this.archive({ ...event, active: false, updatedAtMs: Date.now(), message: '数据源已切换，恢复状态未确认' });
    }
  }

  addLog(text: string): void {
    const title = text.trim().slice(0, 1000);
    if (!title) return;
    const now = Date.now();
    this.archive({
      id: `event-${++this.sequence}`, kind: 'log', title,
      severity: 'info', highestSeverity: 'info', startedAtMs: now, updatedAtMs: now,
      read: false, active: false
    });
  }

  /** A local reading marker, never a device command or a server acknowledgement. */
  markRead(id: string): void {
    for (const [key, event] of this.live) {
      if (event.id !== id) continue;
      if (!event.read) this.publish(key, { ...this.withImpact(event), read: true });
      return;
    }
    const index = this.recovered.findIndex(event => event.id === id);
    if (index < 0 || this.recovered[index].read) return;
    const record = Object.freeze({ ...this.recovered[index], read: true });
    this.recovered[index] = record;
    this.changed(record);
  }

  observeState(info: AssetInfo, _previous: AssetState | undefined, next: AssetState, context?: StateEventContext): void {
    const registered = this.assets.get(info.id);
    if (!registered) return;
    if (context === 'mock-drill') {
      // Count the batch without publishing a device row or notifying once per device.
      // Start/end publish the aggregate; opening a list can also read the current count.
      if (this.live.has('drill') && abnormal(next.status)) this.drillAffected.add(info.id);
      return;
    }
    if (context === 'mock-test') {
      if (abnormal(next.status)) this.observeTest(registered, true);
      else if (next.status === 'online') this.observeTest(registered, false);
      return;
    }

    const key = `incident:${info.id}`;
    const current = this.live.get(key);
    if (next.status === 'online') {
      if (!current) return;
      const now = Date.now();
      this.live.delete(key);
      this.archive({
        ...current, title: `${registered.name} · 已恢复`, message: '设备已明确上报正常在线', severity: 'info',
        updatedAtMs: now, resolvedAtMs: now, active: false
      });
      return;
    }
    // Unknown, missing status and transport disconnection are not recovery evidence.
    if (!abnormal(next.status)) return;
    const label = next.status === 'alarm' ? '报警' : next.status === 'offline' ? '离线' : '预警';
    const message = `设备状态：${label}`;
    if (current?.message === message) return;
    const now = Date.now();
    const severity = next.status === 'alarm' ? 'alarm' : 'warning';
    this.publish(key, {
      id: current?.id ?? `event-${++this.sequence}`, kind: 'incident', assetId: info.id,
      title: `${registered.name} · ${label}`, message,
      severity, highestSeverity: current?.highestSeverity === 'alarm' ? 'alarm' : severity,
      startedAtMs: current?.startedAtMs ?? now, updatedAtMs: now,
      read: severity === 'alarm' && current?.severity !== 'alarm' ? false : current?.read ?? false,
      active: true
    });
  }

  /** Explicit completion is required after a mock test restores an abnormal baseline. */
  observeTest(info: AssetInfo, on: boolean): void {
    const registered = this.assets.get(info.id);
    if (!registered) return;
    const key = `test:${info.id}`;
    const current = this.live.get(key);
    const now = Date.now();
    if (on) {
      if (current) return;
      this.publish(key, {
        id: `event-${++this.sequence}`, kind: 'test', assetId: info.id,
        title: `${registered.name} · 模拟自检`, message: '模拟自检进行中，不代表真实火警',
        severity: 'info', highestSeverity: 'info', startedAtMs: now, updatedAtMs: now,
        read: false, active: true
      });
    } else if (current) {
      this.live.delete(key);
      this.archive({
        ...current, title: `${registered.name} · 模拟自检结束`, message: '模拟自检结束，不代表独立设备告警已恢复',
        updatedAtMs: now, resolvedAtMs: now, active: false
      });
    }
  }

  /** No context means an unclassified source report, not a local drill or a verified fire. */
  observeAlarm(on: boolean, context?: 'mock-drill'): void {
    const drill = context === 'mock-drill';
    const kind = drill ? 'drill' : 'source-alarm';
    const current = this.live.get(kind);
    const now = Date.now();
    if (on) {
      if (current) return;
      if (drill) this.drillAffected.clear();
      const severity = drill ? 'info' : 'warning';
      this.publish(kind, {
        id: `event-${++this.sequence}`, kind,
        title: drill ? '模拟消防演练开始' : '远端上报 · 用途未标明',
        message: drill ? '模拟演练进行中，影响 0 台已注册设备；不代表真实火警' : '远端上报，用途未标明；不能认定为演练或真实火警',
        severity, highestSeverity: severity, startedAtMs: now, updatedAtMs: now,
        read: false, active: true, ...(drill ? { affectedCount: 0 } : {})
      });
    } else if (current) {
      const record = this.withImpact(current);
      this.live.delete(kind);
      if (drill) this.drillAffected.clear();
      this.archive({
        ...record, title: drill ? '模拟消防演练结束' : '远端上报已解除 · 用途未标明',
        message: drill ? `模拟演练结束，影响 ${record.affectedCount} 台已注册设备；不代表独立设备告警已恢复` : '远端上报已解除，用途未标明；不代表设备状态已恢复',
        severity: 'info', updatedAtMs: now, resolvedAtMs: now, active: false
      });
    }
  }

  private withImpact(event: SessionEvent): SessionEvent {
    if (event.kind !== 'drill' || !event.active) return event;
    const affectedCount = this.drillAffected.size;
    return Object.freeze({
      ...event, affectedCount,
      message: `模拟演练进行中，影响 ${affectedCount} 台已注册设备；不代表真实火警`
    });
  }

  private publish(key: string, event: SessionEvent): void {
    const record = Object.freeze(event);
    this.live.set(key, record);
    this.changed(record);
  }

  private archive(event: SessionEvent): void {
    const record = Object.freeze(event);
    this.recovered.unshift(record);
    if (this.recovered.length > 200) this.recovered.length = 200;
    this.changed(record);
  }

  private changed(record: SessionEvent): void {
    this.currentRevision++;
    this.pendingChanges.push(record);
    if (this.notifying) return;
    this.notifying = true;
    try {
      while (this.pendingChanges.length) {
        const next = this.pendingChanges.shift()!;
        // Finish the current row for every listener before delivering nested changes.
        for (const cb of [...this.listeners]) cb(next);
      }
    } finally {
      this.notifying = false;
    }
  }
}
