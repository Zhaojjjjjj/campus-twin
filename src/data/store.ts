/** Central asset state; business state, transport health and reception freshness are independent. */
import type {
  AssetInfo, AssetState, AssetFreshness, CommandReceipt, CommandReturn, CommandTransaction, CommandTxState,
  ElevatorTelemetry, SourceHealth, TwinCommand, TwinSource
} from './types';
import { SensorReadings } from './sensor-readings';
import {
  DiagnosticReporter, validateAssetPatch, validateCommand, validateElevatorAsset,
  validateStatePatch, validateTwinEvent
} from './validation';

type StateCb = (s: AssetState) => void;
type AnyCb = (id: string, s: AssetState) => void;
type ElevCb = (tel: ElevatorTelemetry) => void;
type LogCb = (text: string) => void;
type FreshnessCb = (id: string, freshness: AssetFreshness) => void;

const isWarningStatus = (status: AssetState['status'] | undefined): boolean =>
  status === 'warning' || status === 'alarm';

export class TwinStore {
  readonly assets = new Map<string, AssetInfo>();
  readonly states = new Map<string, AssetState>();
  readonly elevatorTel = new Map<string, ElevatorTelemetry>();
  alarmActive = false;
  drillActive = false;
  sourceAlarmActive = false;

  private src: TwinSource | null = null;
  private sourceGeneration = 0;
  private releaseEvents: (() => void) | undefined;
  private releaseHealth: (() => void) | undefined;
  private health: SourceHealth = { kind: 'unknown', status: 'idle' };
  private listeners = new Map<string, Set<StateCb>>();
  private anySubs = new Set<AnyCb>();
  private elevSubs = new Set<ElevCb>();
  private alarmSubs = new Set<(on: boolean) => void>();
  private logSubs = new Set<LogCb>();
  private healthSubs = new Set<(health: SourceHealth) => void>();
  private freshnessSubs = new Set<FreshnessCb>();
  private commandSubs = new Set<(id: string) => void>();
  private txSubs = new Set<(tx: CommandTransaction) => void>();
  private statsSubs = new Set<() => void>();
  private txSeq = 0;
  private txHistory: CommandTransaction[] = [];
  private txById = new Map<string, CommandTransaction>();
  private latestTxByAsset = new Map<string, CommandTransaction>();
  private awaitingAcks = new Map<string, { resolve(tx: CommandTransaction): void; timer: ReturnType<typeof setTimeout> }>();
  private typeTotals = new Map<string, number>();
  private warningIdsByType = new Map<string, Set<string>>();
  private byBuilding = new Map<string, Set<string>>();
  private byFloor = new Map<string, Set<string>>();
  private byRoom = new Map<string, Set<string>>();
  private pendingCommands = new Map<string, { cancel(): void }>();
  private freshness = new Map<string, AssetFreshness>();
  private readonly sensorReadings = new Map<string, SensorReadings>();
  private staleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private diagnostics = new DiagnosticReporter(text => this.logSubs.forEach(cb => cb(text)));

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
    if (replacing) {
      this.clearSourceState();
      this.drillActive = this.sourceAlarmActive = false;
      if (this.alarmActive) {
        this.alarmActive = false;
        this.alarmSubs.forEach(cb => cb(false));
      }
    }
    this.updateHealth(src.health ?? { kind: src.kind ?? 'unknown', status: 'idle' });
    const offEvent = src.onEvent(e => {
      if (generation !== this.sourceGeneration) return;
      const accepted = this.applyEvent(e);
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

  isCommandPending(id: string): boolean { return this.pendingCommands.has(id); }

  private recordTx(tx: CommandTransaction): void {
    this.txById.set(tx.commandId, tx);
    if (tx.assetId) this.latestTxByAsset.set(tx.assetId, tx);
    this.txHistory.push(tx);
    if (this.txHistory.length > 100) {
      const evicted = this.txHistory.shift()!;
      if (this.txById.get(evicted.commandId) === evicted) this.txById.delete(evicted.commandId);
    }
    this.txSubs.forEach(cb => cb({ ...tx }));
  }

  private transitionTx(commandId: string, state: CommandTxState, reason?: string, notifyCommandSub = false): CommandTransaction | undefined {
    const tx = this.txById.get(commandId);
    if (!tx) return undefined;
    // Do not downgrade an already acknowledged/rejected terminal transaction back to 'sent'.
    if (state === 'sent' && (tx.state === 'acked' || tx.state === 'rejected')) return tx;
    tx.state = state;
    tx.updatedAtMs = Date.now();
    if (reason !== undefined) tx.reason = reason;
    this.txSubs.forEach(cb => cb({ ...tx }));
    if (notifyCommandSub && tx.assetId) this.commandSubs.forEach(cb => cb(tx.assetId!));
    if (state === 'acked' || state === 'rejected' || state === 'timeout' || state === 'failed') {
      const waiter = this.awaitingAcks.get(commandId);
      if (waiter) {
        clearTimeout(waiter.timer);
        this.awaitingAcks.delete(commandId);
        waiter.resolve({ ...tx });
      }
    }
    return tx;
  }

  getTransaction(commandId: string): CommandTransaction | undefined {
    const tx = this.txById.get(commandId);
    return tx ? { ...tx } : undefined;
  }

  getLatestTransaction(assetId: string): CommandTransaction | undefined {
    const tx = this.latestTxByAsset.get(assetId);
    return tx ? { ...tx } : undefined;
  }

  getRecentTransactions(limit = 20): CommandTransaction[] {
    return this.txHistory.slice(-Math.max(1, limit)).map(tx => ({ ...tx }));
  }

  command(c: TwinCommand): CommandReturn {
    const command = validateCommand(c, this.assets);
    if (!command.ok) return { status: 'failed', reason: command.reason };
    if (!this.src) return { status: 'failed', reason: '数据源未连接' };
    const id = 'id' in command.value ? command.value.id : undefined;
    if (id && this.isCommandPending(id)) return { status: 'failed', reason: '等待上一条命令响应，请勿重复发送' };
    const commandId = command.value.commandId ?? `tx-${++this.txSeq}`;
    const now = Date.now();
    this.recordTx({
      commandId,
      assetId: id,
      command: command.value,
      state: 'pending',
      createdAtMs: now,
      updatedAtMs: now
    });
    const applyReceipt = (receipt: CommandReceipt | void) => {
      if (!receipt) { this.transitionTx(commandId, 'sent'); return; }
      if (receipt.status === 'simulated') this.transitionTx(commandId, 'acked');
      else if (receipt.status === 'sent' || receipt.status === 'http-ok') this.transitionTx(commandId, 'sent');
      else this.transitionTx(commandId, 'failed', receipt.reason);
    };
    const generation = this.sourceGeneration;
    let result: CommandReturn;
    try { result = this.src.command(command.value); }
    catch {
      this.transitionTx(commandId, 'failed', '命令调用失败，结果未确认');
      return { status: 'failed', reason: '命令调用失败，结果未确认' };
    }
    // Synchronous sources retain their immediate return and side effects.
    if (!result || typeof (result as Promise<CommandReceipt>).then !== 'function') {
      applyReceipt(result as CommandReceipt | void);
      return result;
    }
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
        const finalReceipt = generation === this.sourceGeneration ? receipt : { status: 'failed' as const, reason: '数据源已切换，结果未确认' };
        applyReceipt(finalReceipt);
        resolve(finalReceipt);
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

  /** Dispatch a command with an explicit transaction ID and wait for device/gateway ACK or timeout. */
  async commandWithAck(c: TwinCommand, options: { timeoutMs?: number } = {}): Promise<CommandTransaction> {
    const commandId = c.commandId ?? `cmd-${++this.txSeq}-${Date.now().toString(36)}`;
    const timeoutMs = options.timeoutMs !== undefined && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0
      ? Math.min(options.timeoutMs, 2_147_483_647)
      : 8000;
    const withId = { ...c, commandId } as TwinCommand;
    const ret = this.command(withId);
    const receipt = ret && typeof (ret as Promise<CommandReceipt>).then === 'function' ? await ret : (ret as CommandReceipt | void);
    const current = this.txById.get(commandId);
    if (!current) {
      const now = Date.now();
      return {
        commandId,
        assetId: 'id' in c ? c.id : undefined,
        command: withId,
        state: 'failed',
        createdAtMs: now,
        updatedAtMs: now,
        reason: receipt?.reason ?? '命令未受理'
      };
    }
    if (current.state === 'acked' || current.state === 'rejected' || current.state === 'failed' || current.state === 'timeout') {
      return { ...current };
    }
    return new Promise<CommandTransaction>(resolve => {
      const timer = setTimeout(() => {
        this.awaitingAcks.delete(commandId);
        const timedOut = this.transitionTx(commandId, 'timeout', `等待设备执行回执超时（${timeoutMs}ms）`, true);
        resolve(timedOut ? { ...timedOut } : { ...current, state: 'timeout', updatedAtMs: Date.now() });
      }, timeoutMs);
      this.awaitingAcks.set(commandId, { resolve, timer });
    });
  }

  injectAlarm(on: boolean): CommandReturn {
    if (typeof on !== 'boolean') return { status: 'failed', reason: '演练开关无效' };
    if (!this.src) return { status: 'failed', reason: '数据源未连接' };
    try { return this.src.injectAlarm(on); }
    catch { return { status: 'failed', reason: '演练调用失败，结果未确认' }; }
  }

  register(info: AssetInfo, initial?: AssetState): void {
    const previous = this.assets.get(info.id);
    if (previous) this.removeFromIndexes(previous);
    this.assets.set(info.id, info);
    this.addToIndexes(info);
    // Registration is not evidence that a device is online or has sent telemetry.
    const existingState = this.states.get(info.id);
    if (existingState && isWarningStatus(existingState.status)) {
      this.setWarningIndex(info.type, info.id, true);
    }
    this.notifyStats();
    if (initial) this.setState(info.id, initial);
  }

  /** Atomically unregister all non-elevator assets on a floor before dynamically rebuilding that floor. */
  unregisterFloor(buildingId: string, floorIdx: number): string[] {
    const key = this.floorKey(buildingId, floorIdx);
    const ids = [...(this.byFloor.get(key) ?? [])];
    const removed: string[] = [];
    for (const id of ids) {
      const info = this.assets.get(id);
      if (!info || info.type === 'elevator') continue;
      this.removeFromIndexes(info);
      this.assets.delete(id);
      this.states.delete(id);
      this.freshness.delete(id);
      this.sensorReadings.delete(id);
      this.listeners.delete(id);
      const timer = this.staleTimers.get(id);
      if (timer !== undefined) clearTimeout(timer);
      this.staleTimers.delete(id);
      const pending = this.pendingCommands.get(id);
      if (pending) {
        this.pendingCommands.delete(id);
        pending.cancel();
      }
      removed.push(id);
    }
    if (removed.length) this.notifyStats();
    return removed;
  }

  private floorKey(buildingId: string, floorIdx: number): string {
    return `${buildingId}:${floorIdx}`;
  }

  private addToSetMap(map: Map<string, Set<string>>, key: string, id: string): void {
    let set = map.get(key);
    if (!set) { set = new Set(); map.set(key, set); }
    set.add(id);
  }

  private removeFromSetMap(map: Map<string, Set<string>>, key: string, id: string): void {
    const set = map.get(key);
    if (!set) return;
    set.delete(id);
    if (!set.size) map.delete(key);
  }

  private addToIndexes(info: AssetInfo): void {
    this.typeTotals.set(info.type, (this.typeTotals.get(info.type) ?? 0) + 1);
    this.addToSetMap(this.byBuilding, info.buildingId, info.id);
    this.addToSetMap(this.byFloor, this.floorKey(info.buildingId, info.floorIdx), info.id);
    if (info.roomId) this.addToSetMap(this.byRoom, info.roomId, info.id);
  }

  private removeFromIndexes(info: AssetInfo): void {
    const nextTotal = (this.typeTotals.get(info.type) ?? 0) - 1;
    if (nextTotal > 0) this.typeTotals.set(info.type, nextTotal);
    else this.typeTotals.delete(info.type);
    this.setWarningIndex(info.type, info.id, false);
    this.removeFromSetMap(this.byBuilding, info.buildingId, info.id);
    this.removeFromSetMap(this.byFloor, this.floorKey(info.buildingId, info.floorIdx), info.id);
    if (info.roomId) this.removeFromSetMap(this.byRoom, info.roomId, info.id);
  }

  private setWarningIndex(type: string, id: string, warning: boolean): boolean {
    if (warning) {
      let set = this.warningIdsByType.get(type);
      if (!set) { set = new Set(); this.warningIdsByType.set(type, set); }
      if (set.has(id)) return false;
      set.add(id);
      return true;
    }
    const set = this.warningIdsByType.get(type);
    if (!set || !set.delete(id)) return false;
    if (!set.size) this.warningIdsByType.delete(type);
    return true;
  }

  private notifyStats(): void {
    this.statsSubs.forEach(cb => cb());
  }

  getState(id: string): AssetState | undefined { return this.states.get(id); }
  getSensorMetricFreshness(id: string) { return this.sensorReadings.get(id)?.freshness(Date.now()); }

  setState(id: string, input: Partial<AssetState>): boolean {
    const info = this.assets.get(id);
    const parsed = validateStatePatch(input, true);
    if (!info || !parsed.ok) {
      this.diagnostics.report(!info ? '资产未注册' : !parsed.ok ? parsed.reason : '状态无效');
      return false;
    }
    const checked = validateAssetPatch(info, parsed.value);
    if (!checked.ok) { this.diagnostics.report(checked.reason); return false; }
    const previousState = this.states.get(id);
    let patch = checked.value;
    const now = Date.now();
    if (info.type === 'sensor' && (this.health.kind === 'ws' || this.health.kind === 'rest') && patch.metrics) {
      let readings = this.sensorReadings.get(id);
      if (!readings) this.sensorReadings.set(id, readings = new SensorReadings());
      const metrics = readings.merge(previousState?.metrics, patch.metrics, patch.ts, now);
      if (metrics) patch = { ...patch, metrics };
      else {
        // An old/duplicate sample may still carry a status change. Do not renew
        // the metric or its displayed sample time, and do not signal a bad connection.
        if (patch.status === undefined) return true;
        patch = { status: patch.status };
      }
    }
    const next: AssetState = { ...(previousState ?? { status: 'unknown' }), ...patch };
    this.states.set(id, next);
    const warningChanged = this.setWarningIndex(info.type, id, isWarningStatus(next.status));
    const previous = this.freshness.get(id);
    const meta: AssetFreshness = {
      synced: true, stale: false, receivedAtMs: now,
      ...(next.ts !== undefined ? { sourceTsSec: next.ts } : {}),
      ...(previous?.staleAfterMs !== undefined ? { staleAfterMs: previous.staleAfterMs } : {})
    };
    this.freshness.set(id, meta);
    this.scheduleStale(id);
    this.listeners.get(id)?.forEach(cb => cb(next));
    this.anySubs.forEach(cb => cb(id, next));
    this.freshnessSubs.forEach(cb => cb(id, { ...meta }));
    if (warningChanged) this.notifyStats();
    return true;
  }

  /** Safe for untyped callers as well as typed source callbacks. */
  applyEvent(input: unknown): boolean {
    const parsed = validateTwinEvent(input, true);
    if (!parsed.ok) { this.diagnostics.report(parsed.reason); return false; }
    const e = parsed.value;
    switch (e.kind) {
      case 'state': return this.setState(e.id, e.state);
      case 'elevator': {
        const info = this.assets.get(e.tel.id);
        const checked = info ? validateElevatorAsset(info, e.tel) : null;
        if (!checked?.ok) { this.diagnostics.report(checked?.reason ?? '电梯资产未注册'); return false; }
        const generation = this.sourceGeneration;
        this.elevatorTel.set(e.tel.id, e.tel);
        this.elevSubs.forEach(cb => cb(e.tel));
        if (generation !== this.sourceGeneration) return false;
        return this.setState(e.tel.id, {
          status: 'online', metrics: {
            楼层: e.tel.floor,
            状态: e.tel.status === 'moving' ? '运行中' : e.tel.status === 'doors' ? '开关门' : '待客',
            载荷: `${e.tel.loadPct}%`
          }
        });
      }
      case 'alarm': {
        if (e.context === 'mock-drill') this.drillActive = e.on;
        else this.sourceAlarmActive = e.on;
        const on = this.drillActive || this.sourceAlarmActive;
        if (this.alarmActive !== on) {
          this.alarmActive = on;
          this.alarmSubs.forEach(cb => cb(on));
        }
        break;
      }
      case 'ack': {
        const tx = this.transitionTx(e.commandId, e.ok ? 'acked' : 'rejected', e.reason, true);
        const targetId = e.assetId ?? tx?.assetId;
        const label = targetId ? `${targetId} ` : '';
        this.logSubs.forEach(cb => cb(e.ok
          ? `指令已确认执行：${label}(${e.commandId})`
          : `指令被拒绝：${label}${e.reason ?? '执行失败'} (${e.commandId})`));
        break;
      }
      case 'log': this.logSubs.forEach(cb => cb(e.text)); break;
    }
    return true;
  }

  private clearSourceState(): void {
    for (const timer of this.staleTimers.values()) clearTimeout(timer);
    this.staleTimers.clear();
    const previous = [...this.states.keys()];
    const hadWarnings = this.warningIdsByType.size > 0;
    this.states.clear();
    this.warningIdsByType.clear();
    this.sensorReadings.clear();
    this.elevatorTel.clear();
    for (const [id, meta] of this.freshness) {
      this.freshness.set(id, { synced: false, stale: false,
        ...(meta.staleAfterMs !== undefined ? { staleAfterMs: meta.staleAfterMs } : {}) });
    }
    for (const pending of [...this.pendingCommands.values()]) pending.cancel();
    for (const [commandId, waiter] of [...this.awaitingAcks.entries()]) {
      clearTimeout(waiter.timer);
      this.awaitingAcks.delete(commandId);
      const tx = this.transitionTx(commandId, 'failed', '数据源已切换，回执已取消');
      if (tx) waiter.resolve({ ...tx });
    }
    for (const id of previous) {
      const unknown: AssetState = { status: 'unknown' };
      this.listeners.get(id)?.forEach(cb => cb(unknown));
      this.anySubs.forEach(cb => cb(id, unknown));
    }
    this.freshness.forEach((meta, id) => this.freshnessSubs.forEach(cb => cb(id, { ...meta })));
    if (hadWarnings) this.notifyStats();
  }

  getFreshness(id: string): AssetFreshness {
    const meta = this.freshness.get(id);
    if (!meta) return { synced: false, stale: false };
    return { ...meta, stale: meta.synced && meta.receivedAtMs !== undefined && meta.staleAfterMs !== undefined && Date.now() - meta.receivedAtMs >= meta.staleAfterMs };
  }

  /** No default TTL, especially for mock assets that legitimately remain silent. */
  setStaleAfter(id: string, milliseconds?: number): void {
    if (!this.assets.has(id) || (milliseconds !== undefined && (!Number.isFinite(milliseconds) || milliseconds <= 0 || milliseconds > 2_147_483_647))) return;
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
  onTransaction(cb: (tx: CommandTransaction) => void): () => void { this.txSubs.add(cb); return () => { this.txSubs.delete(cb); }; }
  onStatsChange(cb: () => void): () => void { this.statsSubs.add(cb); return () => { this.statsSubs.delete(cb); }; }

  private assetsFromSet(ids: Set<string> | undefined): AssetInfo[] {
    if (!ids?.size) return [];
    const out: AssetInfo[] = [];
    for (const id of ids) {
      const info = this.assets.get(id);
      if (info) out.push(info);
    }
    return out;
  }

  getAssetsByBuilding(buildingId: string): AssetInfo[] {
    return this.assetsFromSet(this.byBuilding.get(buildingId));
  }

  getAssetsByFloor(buildingId: string, floorIdx: number): AssetInfo[] {
    return this.assetsFromSet(this.byFloor.get(this.floorKey(buildingId, floorIdx)));
  }

  getAssetsByRoom(roomId: string): AssetInfo[] {
    return this.assetsFromSet(this.byRoom.get(roomId));
  }

  getWarningAssets(types?: readonly string[]): AssetInfo[] {
    const out: AssetInfo[] = [];
    const typeKeys = types ?? [...this.warningIdsByType.keys()];
    for (const type of typeKeys) {
      const set = this.warningIdsByType.get(type);
      if (!set) continue;
      for (const id of [...set]) {
        const st = this.states.get(id);
        if (!isWarningStatus(st?.status)) {
          set.delete(id);
          continue;
        }
        const info = this.assets.get(id);
        if (info) out.push(info);
      }
      if (!set.size) this.warningIdsByType.delete(type);
    }
    return out;
  }

  countByType(type: string): { total: number; warning: number } {
    const total = this.typeTotals.get(type) ?? 0;
    const set = this.warningIdsByType.get(type);
    if (!set?.size) return { total, warning: 0 };
    let warning = 0;
    for (const id of [...set]) {
      const st = this.states.get(id);
      if (isWarningStatus(st?.status)) warning++;
      else set.delete(id);
    }
    if (!set.size) this.warningIdsByType.delete(type);
    return { total, warning };
  }
}

export const store = new TwinStore();
