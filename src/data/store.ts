/** Central asset state; business state, transport health and reception freshness are independent. */
import { isLate } from '../../shared/telemetry-order.mjs';
import type {
  AssetInfo, AssetState, AssetFreshness, AssetReception, ElevatorTelemetry, SourceCapabilities, SourceHealth,
  TwinCommand, TwinSource, CommandReturn, CommandReceipt
} from './types';
import {
  DiagnosticReporter, validateAssetPatch, validateAssetReception, validateCommand, validateElevatorAsset,
  validateStatePatch, validateTwinEvent
} from './validation';
import { SessionEvents, type StateEventContext } from './events';

type StateCb = (s: AssetState) => void;
type AnyCb = (id: string, s: AssetState) => void;
type ElevCb = (tel: ElevatorTelemetry) => void;
type LogCb = (text: string) => void;
type FreshnessCb = (id: string, freshness: AssetFreshness) => void;

class TwinStore {
  readonly assets = new Map<string, AssetInfo>();
  readonly states = new Map<string, AssetState>();
  readonly events = new SessionEvents(this.assets);
  readonly elevatorTel = new Map<string, ElevatorTelemetry>();
  alarmActive = false;
  drillActive = false;
  sourceAlarmActive = false;
  private dataRevision = 0;

  private src: TwinSource | null = null;
  private sourceGeneration = 0;
  private releaseEvents: (() => void) | undefined;
  private releaseHealth: (() => void) | undefined;
  private health: SourceHealth = { kind: 'unknown', status: 'idle' };
  private capabilities: SourceCapabilities = { readOnly: false };
  private listeners = new Map<string, Set<StateCb>>();
  private anySubs = new Set<AnyCb>();
  private elevSubs = new Set<ElevCb>();
  private alarmSubs = new Set<(on: boolean) => void>();
  private logSubs = new Set<LogCb>();
  private healthSubs = new Set<(health: SourceHealth) => void>();
  private freshnessSubs = new Set<FreshnessCb>();
  private commandSubs = new Set<(id: string) => void>();
  private pendingCommands = new Map<string, { cancel(): void }>();
  private freshness = new Map<string, AssetFreshness>();
  private staleAfterOverrides = new Map<string, number>();
  // One revision per registered asset, not a write history. Same-value status writes still take ownership.
  private statusRevisions = new Map<string, number>();
  private staleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private diagnostics = new DiagnosticReporter(text => this.publishLog(text));

  /** A stale callback remains harmless even if an older source cannot unsubscribe. */
  bindSource(src: TwinSource): void {
    if (this.src === src) return;
    const generation = ++this.sourceGeneration;
    this.releaseEvents?.();
    this.releaseHealth?.();
    this.releaseEvents = this.releaseHealth = undefined;
    const replacing = this.src !== null;
    this.src?.stop();
    this.src = src;
    this.capabilities = src.capabilities ? { ...src.capabilities } : { readOnly: false };
    if (replacing) {
      this.events.detachSource();
      this.clearSourceState();
      this.drillActive = this.sourceAlarmActive = false;
      if (this.alarmActive) {
        this.alarmActive = false;
        this.alarmSubs.forEach(cb => cb(false));
      }
    }
    this.updateHealth(src.health ?? { kind: src.kind ?? 'unknown', status: 'idle' });
    const offEvent = src.onEvent((e, reception) => {
      if (generation !== this.sourceGeneration) return;
      const accepted = this.applyEvent(e, reception);
      if (accepted && generation === this.sourceGeneration && !src.health && !src.onHealth && (e.kind === 'state' || e.kind === 'elevator')) {
        this.updateHealth({ kind: src.kind ?? 'unknown', status: 'connected', lastReceivedAtMs: Date.now() });
      }
    });
    if (typeof offEvent === 'function') this.releaseEvents = offEvent;
    const offHealth = src.onHealth?.(health => {
      if (generation === this.sourceGeneration) this.updateHealth(health);
    });
    if (typeof offHealth === 'function') this.releaseHealth = offHealth;
  }

  get sourceLabel(): string { return this.src?.label ?? '未连接'; }
  get sourceHealth(): SourceHealth { return { ...this.health }; }
  get sourceCapabilities(): SourceCapabilities { return { ...this.capabilities }; }

  isCommandPending(id: string): boolean { return this.pendingCommands.has(id); }

  command(c: TwinCommand): CommandReturn {
    if (this.capabilities.readOnly) return { status: 'failed', reason: this.capabilities.reason ?? '数据源为只读接入，设备操作已停用' };
    const command = validateCommand(c, this.assets);
    if (!command.ok) return { status: 'failed', reason: command.reason };
    if (!this.src) return { status: 'failed', reason: '数据源未连接' };
    const id = 'id' in command.value ? command.value.id : undefined;
    if (id && this.isCommandPending(id)) return { status: 'failed', reason: '等待上一条命令响应，请勿重复发送' };
    const generation = this.sourceGeneration;
    let result: CommandReturn;
    try { result = this.src.command(command.value); }
    catch { return { status: 'failed', reason: '命令调用失败，结果未确认' }; }
    // Synchronous sources retain their immediate return and side effects.
    if (!result || typeof (result as Promise<CommandReceipt>).then !== 'function') return result;
    const pendingResult = result as Promise<CommandReceipt>;
    return new Promise<CommandReceipt>(resolve => {
      let settled = false;
      const finish = (receipt: CommandReceipt) => {
        if (settled) return;
        settled = true;
        if (id && this.pendingCommands.get(id) === pending) {
          this.pendingCommands.delete(id);
          this.commandSubs.forEach(cb => cb(id));
        }
        resolve(generation === this.sourceGeneration ? receipt : { status: 'failed', reason: '数据源已切换，结果未确认' });
      };
      const pending = { cancel: () => finish({ status: 'failed', reason: '数据源已切换，结果未确认' }) };
      if (id && generation === this.sourceGeneration) {
        this.pendingCommands.set(id, pending);
        this.commandSubs.forEach(cb => cb(id));
      }
      void Promise.resolve(pendingResult).then(finish, () => finish({ status: 'failed', reason: '命令调用失败，结果未确认' }));
      if (generation !== this.sourceGeneration) pending.cancel();
    });
  }

  injectAlarm(on: boolean): CommandReturn {
    if (this.capabilities.readOnly) return { status: 'failed', reason: this.capabilities.reason ?? '数据源为只读接入，设备操作已停用' };
    if (typeof on !== 'boolean') return { status: 'failed', reason: '演练开关无效' };
    if (!this.src) return { status: 'failed', reason: '数据源未连接' };
    try { return this.src.injectAlarm(on); }
    catch { return { status: 'failed', reason: '演练调用失败，结果未确认' }; }
  }

  register(info: AssetInfo, initial?: AssetState): void {
    this.assets.set(info.id, info);
    this.dataRevision++;
    // Registration is not evidence that a device is online or has sent telemetry.
    if (initial) this.setState(info.id, initial);
  }

  getState(id: string): AssetState | undefined { return this.states.get(id); }

  /** Internal restoration guard; partial telemetry is not a new status owner. */
  getStatusRevision(id: string): number { return this.statusRevisions.get(id) ?? 0; }

  setState(id: string, input: Partial<AssetState>, context?: StateEventContext, receptionInput?: unknown): boolean {
    const info = this.assets.get(id);
    const parsed = validateStatePatch(input, true);
    if (!info || !parsed.ok) {
      this.diagnostics.report(!info ? '资产未注册' : !parsed.ok ? parsed.reason : '状态无效');
      return false;
    }
    const checked = validateAssetPatch(info, parsed.value);
    if (!checked.ok) { this.diagnostics.report(checked.reason); return false; }
    let reception: AssetReception | undefined;
    if (receptionInput !== undefined) {
      const parsedReception = validateAssetReception(receptionInput);
      if (!parsedReception.ok) { this.diagnostics.report(parsedReception.reason); return false; }
      reception = parsedReception.value;
    }
    const previousState = this.states.get(id);
    if (isLate(previousState, checked.value)) return false;
    const next: AssetState = { ...(previousState ?? { status: 'unknown' }), ...checked.value };
    this.states.set(id, next);
    this.dataRevision++;
    // Commit before callbacks so a reentrant explicit status write supersedes this one.
    if (checked.value.status !== undefined) this.statusRevisions.set(id, this.getStatusRevision(id) + 1);
    const generation = this.sourceGeneration;
    const statusRevision = this.getStatusRevision(id);
    const previous = this.freshness.get(id);
    const staleAfterMs = this.staleAfterOverrides.has(id) ? this.staleAfterOverrides.get(id)
      : reception ? reception.staleAfterMs : previous?.staleAfterMs;
    const meta: AssetFreshness = {
      synced: true, stale: false, receivedAtMs: reception?.receivedAtMs ?? Date.now(),
      ...(next.ts !== undefined ? { sourceTsSec: next.ts } : {}),
      ...(staleAfterMs !== undefined ? { staleAfterMs } : {})
    };
    this.freshness.set(id, meta);
    this.scheduleStale(id);
    this.listeners.get(id)?.forEach(cb => cb(next));
    this.anySubs.forEach(cb => cb(id, next));
    this.freshnessSubs.forEach(cb => cb(id, { ...meta }));
    // Metrics-only callbacks inherit this status; only a newer explicit status or source supersedes it.
    // A merged status is not new recovery evidence when the accepted patch omitted it.
    if (generation === this.sourceGeneration && statusRevision === this.getStatusRevision(id) && checked.value.status !== undefined) {
      this.events.observeState(info, previousState, next, context);
    }
    return true;
  }

  /** Safe for untyped callers as well as typed source callbacks. */
  applyEvent(input: unknown, receptionInput?: unknown): boolean {
    const parsed = validateTwinEvent(input, true);
    if (!parsed.ok) { this.diagnostics.report(parsed.reason); return false; }
    const e = parsed.value;
    if (receptionInput !== undefined && e.kind !== 'state') {
      this.diagnostics.report('接收元数据只能对应资产状态');
      return false;
    }
    switch (e.kind) {
      case 'state': return this.setState(e.id, e.state, undefined, receptionInput);
      case 'elevator': {
        const info = this.assets.get(e.tel.id);
        const checked = info ? validateElevatorAsset(info, e.tel) : null;
        if (!checked?.ok) { this.diagnostics.report(checked?.reason ?? '电梯资产未注册'); return false; }
        const generation = this.sourceGeneration;
        this.elevatorTel.set(e.tel.id, e.tel);
        this.elevSubs.forEach(cb => cb(e.tel));
        if (generation !== this.sourceGeneration) return false;
        // Elevator packets use their own legacy unsequenced protocol.
        return this.setState(e.tel.id, {
          ...(this.src?.kind === 'mock' ? {seq: (this.states.get(e.tel.id)?.seq ?? 0) + 1} : {}),
          status: 'online', metrics: {
            楼层: e.tel.floor,
            状态: e.tel.status === 'moving' ? '运行中' : e.tel.status === 'doors' ? '开关门' : '待客',
            载荷: `${e.tel.loadPct}%`
          }
        });
      }
      case 'alarm': {
        const generation = this.sourceGeneration;
        if (e.context === 'mock-drill') this.drillActive = e.on;
        else this.sourceAlarmActive = e.on;
        const on = this.drillActive || this.sourceAlarmActive;
        if (this.alarmActive !== on) {
          this.alarmActive = on;
          this.alarmSubs.forEach(cb => cb(on));
        }
        if (generation === this.sourceGeneration && (e.context === 'mock-drill' ? this.drillActive : this.sourceAlarmActive) === e.on) {
          this.events.observeAlarm(e.on, e.context);
        }
        break;
      }
      case 'log': this.publishLog(e.text); break;
    }
    return true;
  }

  private publishLog(text: string): void {
    this.events.addLog(text);
    this.logSubs.forEach(cb => cb(text));
  }

  private clearSourceState(): void {
    for (const timer of this.staleTimers.values()) clearTimeout(timer);
    this.staleTimers.clear();
    const previous = [...this.states.keys()];
    this.states.clear();
    this.elevatorTel.clear();
    for (const id of this.freshness.keys()) {
      const staleAfterMs = this.staleAfterOverrides.get(id);
      this.freshness.set(id, { synced: false, stale: false, ...(staleAfterMs !== undefined ? { staleAfterMs } : {}) });
    }
    for (const pending of [...this.pendingCommands.values()]) pending.cancel();
    for (const id of previous) {
      const unknown: AssetState = { status: 'unknown' };
      this.listeners.get(id)?.forEach(cb => cb(unknown));
      this.anySubs.forEach(cb => cb(id, unknown));
    }
    this.freshness.forEach((meta, id) => this.freshnessSubs.forEach(cb => cb(id, { ...meta })));
  }

  getFreshness(id: string): AssetFreshness {
    const meta = this.freshness.get(id);
    if (!meta) return { synced: false, stale: false };
    return { ...meta, stale: meta.synced && meta.receivedAtMs !== undefined && meta.staleAfterMs !== undefined && Date.now() - meta.receivedAtMs >= meta.staleAfterMs };
  }

  /** No default TTL, especially for mock assets that legitimately remain silent. */
  setStaleAfter(id: string, milliseconds?: number): void {
    if (!this.assets.has(id) || (milliseconds !== undefined && (!Number.isFinite(milliseconds) || milliseconds <= 0 || milliseconds > 2_147_483_647))) return;
    if (milliseconds === undefined) this.staleAfterOverrides.delete(id);
    else this.staleAfterOverrides.set(id, milliseconds);
    const meta = this.getFreshness(id);
    if (milliseconds === undefined) delete meta.staleAfterMs;
    else meta.staleAfterMs = milliseconds;
    meta.stale = meta.synced && meta.receivedAtMs !== undefined && milliseconds !== undefined && Date.now() - meta.receivedAtMs >= milliseconds;
    this.freshness.set(id, meta);
    this.scheduleStale(id);
    this.freshnessSubs.forEach(cb => cb(id, { ...meta }));
  }

  private scheduleStale(id: string): void {
    const old = this.staleTimers.get(id);
    if (old !== undefined) clearTimeout(old);
    this.staleTimers.delete(id);
    const meta = this.freshness.get(id);
    if (!meta?.synced || meta.receivedAtMs === undefined || meta.staleAfterMs === undefined) return;
    const delay = meta.receivedAtMs + meta.staleAfterMs - Date.now();
    // Callers publish this same metadata after scheduling, including an already elapsed deadline.
    meta.stale = delay <= 0;
    if (meta.stale) return;
    this.staleTimers.set(id, setTimeout(() => {
      this.staleTimers.delete(id);
      if (this.freshness.get(id) !== meta) return;
      // Timers may run early relative to wall time (clock rollback, clamping, suspension).
      this.scheduleStale(id);
      if (meta.stale) this.freshnessSubs.forEach(cb => cb(id, this.getFreshness(id)));
    }, Math.min(delay, 2_147_483_647)));
  }

  private updateHealth(health: SourceHealth): void {
    this.health = { ...health };
    this.healthSubs.forEach(cb => cb({ ...this.health }));
  }

  on(id: string, cb: StateCb): () => void {
    let set = this.listeners.get(id);
    if (!set) { set = new Set(); this.listeners.set(id, set); }
    set.add(cb);
    let subscribed = true;
    return () => {
      if (!subscribed) return;
      subscribed = false;
      set.delete(cb);
      if (!set.size && this.listeners.get(id) === set) this.listeners.delete(id);
    };
  }
  onAny(cb: AnyCb): () => void { this.anySubs.add(cb); return () => { this.anySubs.delete(cb); }; }
  onElevator(cb: ElevCb): () => void { this.elevSubs.add(cb); return () => { this.elevSubs.delete(cb); }; }
  onAlarm(cb: (on: boolean) => void): () => void { this.alarmSubs.add(cb); return () => { this.alarmSubs.delete(cb); }; }
  onLog(cb: LogCb): () => void { this.logSubs.add(cb); return () => { this.logSubs.delete(cb); }; }
  onHealth(cb: (health: SourceHealth) => void): () => void { this.healthSubs.add(cb); return () => { this.healthSubs.delete(cb); }; }
  onFreshness(cb: FreshnessCb): () => void { this.freshnessSubs.add(cb); return () => { this.freshnessSubs.delete(cb); }; }
  onCommand(cb: (id: string) => void): () => void { this.commandSubs.add(cb); return () => { this.commandSubs.delete(cb); }; }

  countByType(type: string): { total: number; warning: number } {
    let total = 0, warning = 0;
    for (const [id, info] of this.assets) {
      if (info.type !== type) continue;
      total++;
      const st = this.states.get(id);
      if (st && (st.status === 'warning' || st.status === 'alarm')) warning++;
    }
    return { total, warning };
  }

  get revision(): number { return this.dataRevision; }

  countTypes(types: Iterable<string>): Map<string, { total: number; warning: number }> {
    const wanted = new Set(types);
    const result = new Map<string, { total: number; warning: number }>();
    for (const type of wanted) result.set(type, { total: 0, warning: 0 });
    for (const [id, info] of this.assets) {
      const count = result.get(info.type);
      if (!count) continue;
      count.total++;
      const status = this.states.get(id)?.status;
      if (status === 'warning' || status === 'alarm') count.warning++;
    }
    return result;
  }
}

export const store = new TwinStore();
