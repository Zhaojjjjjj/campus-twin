/** Existing wire protocol only: WS TwinEvent, GET /snapshot, POST /command. No device ACK is inferred. */
import { store } from './store';
import type { AssetState, CommandReceipt, CommandReturn, SourceHealth, TwinCommand, TwinEvent, TwinSource } from './types';
import {
  boundedReason, DiagnosticReporter, isRecord, MAX_PACKET_CHARS, validateAssetPatch, validateCommand,
  validateElevatorAsset, validateSnapshotPartial, validateTwinEvent
} from './validation';

const MAX_TIMER_MS = 2_147_483_647;

function positiveMs(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0
    ? Math.min(value, MAX_TIMER_MS)
    : fallback;
}

function shallowEqualPatch(prev: Partial<AssetState> | undefined, next: Partial<AssetState>): boolean {
  if (!prev) return false;
  if (
    prev.status !== next.status ||
    prev.on !== next.on ||
    prev.open !== next.open ||
    prev.occupied !== next.occupied ||
    prev.ts !== next.ts
  ) return false;
  const a = prev.metrics;
  const b = next.metrics;
  if (a === b) return true;
  if (!a || !b) return false;
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key) || a[key] !== b[key]) return false;
  }
  return true;
}

function clonePatch(patch: Partial<AssetState>): Partial<AssetState> {
  return patch.metrics ? { ...patch, metrics: { ...patch.metrics } } : { ...patch };
}

export interface WsTwinSourceOptions {
  reconnectBaseMs?: number;
  reconnectMaxMs?: number;
  heartbeatMs?: number;
  heartbeatTimeoutMs?: number;
  heartbeatPayload?: unknown;
  resyncOnReconnect?: boolean;
  resyncPayload?: unknown;
}

export interface RestTwinSourceOptions {
  headers?: Record<string, string> | (() => Record<string, string> | Promise<Record<string, string>>);
}

abstract class RemoteSource implements TwinSource {
  abstract readonly label: string;
  private events = new Set<(event: TwinEvent) => void>();
  private healthSubs = new Set<(health: SourceHealth) => void>();
  private state: SourceHealth;
  private diagnostics = new DiagnosticReporter(text => this.emit({ kind: 'log', text }));
  constructor(readonly kind: 'ws' | 'rest') { this.state = { kind, status: 'idle' }; }
  get health(): SourceHealth { return { ...this.state }; }
  onEvent(cb: (event: TwinEvent) => void): () => void { this.events.add(cb); return () => { this.events.delete(cb); }; }
  onHealth(cb: (health: SourceHealth) => void): () => void { this.healthSubs.add(cb); return () => { this.healthSubs.delete(cb); }; }
  protected emit(event: TwinEvent): void { this.events.forEach(cb => cb(event)); }
  protected setHealth(status: SourceHealth['status'], error?: string, received = false): void {
    const next: SourceHealth = { kind: this.kind, status,
      ...(this.state.lastReceivedAtMs !== undefined ? { lastReceivedAtMs: this.state.lastReceivedAtMs } : {}),
      ...(received ? { lastReceivedAtMs: Date.now() } : {}), ...(error ? { error: boundedReason(error) } : {}) };
    if (next.status === this.state.status && next.error === this.state.error && next.lastReceivedAtMs === this.state.lastReceivedAtMs) return;
    this.state = next;
    this.healthSubs.forEach(cb => cb(this.health));
  }
  protected diagnose(reason: string): void { this.diagnostics.report(reason); }
  protected reject(reason: string): void { this.setHealth('degraded', reason); this.diagnose(reason); }
  /** Store checks again; validating here prevents rejected IDs/types from looking like a good reception. */
  protected deliver(event: TwinEvent): boolean {
    if (event.kind === 'state' || event.kind === 'elevator') {
      const id = event.kind === 'state' ? event.id : event.tel.id;
      const info = store.assets.get(id);
      if (!info) { this.reject('上报资产未注册'); return false; }
      const checked = event.kind === 'state' ? validateAssetPatch(info, event.state) : validateElevatorAsset(info, event.tel);
      if (!checked.ok) { this.reject(checked.reason); return false; }
    }
    this.emit(event);
    return true;
  }
  injectAlarm(_on: boolean): CommandReceipt { return { status: 'failed', reason: '远端未定义安全演练契约，不支持消防演练' }; }
  abstract start(): void;
  abstract stop(): void;
  abstract command(command: TwinCommand): CommandReturn;
}

export class WsTwinSource extends RemoteSource {
  readonly label: string;
  private ws: WebSocket | null = null;
  private active = false;
  private generation = 0;
  private reconnect: ReturnType<typeof setTimeout> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatTimeout: ReturnType<typeof setTimeout> | null = null;
  private attempts = 0;
  private hasConnected = false;
  private readonly reconnectBaseMs: number;
  private readonly reconnectMaxMs: number;
  private readonly heartbeatMs: number | null;
  private readonly heartbeatTimeoutMs: number | null;
  private readonly heartbeatPayload: string;
  private readonly resyncOnReconnect: boolean;
  private readonly resyncPayload: string;

  constructor(private url: string, options: WsTwinSourceOptions = {}) {
    super('ws');
    this.label = `WebSocket ${url}`;
    this.reconnectBaseMs = positiveMs(options.reconnectBaseMs, 1000);
    this.reconnectMaxMs = Math.max(this.reconnectBaseMs, positiveMs(options.reconnectMaxMs, 30000));
    this.heartbeatMs = options.heartbeatMs !== undefined && Number.isFinite(options.heartbeatMs) && options.heartbeatMs > 0
      ? Math.min(options.heartbeatMs, MAX_TIMER_MS)
      : null;
    this.heartbeatTimeoutMs = this.heartbeatMs !== null
      ? positiveMs(options.heartbeatTimeoutMs, Math.max(1000, Math.round(this.heartbeatMs * 1.5)))
      : null;
    const hbPayload = options.heartbeatPayload ?? { kind: 'ping' };
    this.heartbeatPayload = typeof hbPayload === 'string' ? hbPayload : JSON.stringify(hbPayload);
    this.resyncOnReconnect = Boolean(options.resyncOnReconnect);
    const rsPayload = options.resyncPayload ?? { kind: 'resync' };
    this.resyncPayload = typeof rsPayload === 'string' ? rsPayload : JSON.stringify(rsPayload);
  }

  start(): void {
    if (this.active) return;
    this.active = true;
    this.attempts = 0;
    this.hasConnected = false;
    const generation = ++this.generation;
    this.setHealth('connecting');
    if (this.current(generation)) this.connect(generation);
  }
  stop(): void {
    if (!this.active && !this.ws && this.reconnect === null && this.heartbeatTimer === null && this.heartbeatTimeout === null) {
      this.setHealth('stopped');
      return;
    }
    this.active = false;
    this.generation++;
    this.attempts = 0;
    this.hasConnected = false;
    if (this.reconnect !== null) clearTimeout(this.reconnect);
    this.reconnect = null;
    this.clearHeartbeat();
    const ws = this.ws;
    this.ws = null;
    if (ws) { this.detach(ws); this.closeSocket(ws, '停止 WebSocket 时关闭连接失败；已隔离旧连接'); }
    this.setHealth('stopped');
  }
  command(input: TwinCommand): CommandReceipt {
    const command = validateCommand(input, store.assets);
    if (!command.ok) return { status: 'failed', reason: command.reason };
    if (command.value.type === 'alarm.drill') return this.injectAlarm(command.value.on);
    if (!this.active || !this.ws || this.ws.readyState !== WebSocket.OPEN) return { status: 'failed', reason: 'WebSocket 尚未连接，命令未发送' };
    try {
      this.ws.send(JSON.stringify(command.value));
      return command.value.commandId ? { status: 'sent', commandId: command.value.commandId } : { status: 'sent' };
    }
    catch { this.setHealth('degraded', 'WebSocket 发送失败'); return { status: 'failed', reason: 'WebSocket 发送失败，结果未确认' }; }
  }
  private current(generation: number, socket?: WebSocket): boolean {
    return this.active && this.generation === generation && (!socket || this.ws === socket);
  }
  private detach(socket: WebSocket): void { socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null; }
  private closeSocket(socket: WebSocket, context: string): void {
    try { socket.close(); }
    catch { this.diagnose(context); }
  }
  private clearHeartbeat(): void {
    if (this.heartbeatTimer !== null) clearInterval(this.heartbeatTimer);
    if (this.heartbeatTimeout !== null) clearTimeout(this.heartbeatTimeout);
    this.heartbeatTimer = null;
    this.heartbeatTimeout = null;
  }
  private startHeartbeat(generation: number, socket: WebSocket, onLost: () => void): void {
    this.clearHeartbeat();
    if (this.heartbeatMs === null) return;
    this.heartbeatTimer = setInterval(() => {
      if (!this.current(generation, socket)) { this.clearHeartbeat(); return; }
      try { socket.send(this.heartbeatPayload); }
      catch { onLost(); return; }
      if (this.heartbeatTimeout === null && this.heartbeatTimeoutMs !== null) {
        this.heartbeatTimeout = setTimeout(() => {
          this.heartbeatTimeout = null;
          if (this.current(generation, socket)) onLost();
        }, this.heartbeatTimeoutMs);
      }
    }, this.heartbeatMs);
  }
  private retry(generation: number): void {
    if (!this.current(generation) || this.reconnect !== null) return;
    const expDelay = Math.min(this.reconnectMaxMs, this.reconnectBaseMs * Math.pow(2, this.attempts));
    this.attempts++;
    const jitter = 0.75 + Math.random() * 0.5;
    const delay = Math.min(this.reconnectMaxMs, Math.max(1, Math.round(expDelay * jitter)));
    this.reconnect = setTimeout(() => {
      this.reconnect = null;
      if (this.current(generation)) { this.setHealth('connecting'); this.connect(generation); }
    }, delay);
  }
  private connect(generation: number): void {
    if (!this.current(generation)) return;
    let socket: WebSocket;
    try { socket = new WebSocket(this.url); }
    catch { this.setHealth('degraded', 'WebSocket 无法建立连接'); this.retry(generation); return; }
    this.ws = socket;
    const lost = (error: boolean, reason?: string) => {
      if (!this.current(generation, socket)) return;
      this.clearHeartbeat();
      this.ws = null;
      this.detach(socket);
      if (error) this.closeSocket(socket, 'WebSocket 错误后关闭连接失败；已隔离旧连接');
      this.setHealth('degraded', reason ?? (error ? 'WebSocket 连接错误' : 'WebSocket 连接已断开'));
      this.retry(generation);
    };
    socket.onopen = () => {
      if (!this.current(generation, socket)) return;
      const reconnecting = this.hasConnected;
      this.hasConnected = true;
      this.attempts = 0;
      this.setHealth('connected');
      if (reconnecting && this.resyncOnReconnect) {
        try { socket.send(this.resyncPayload); }
        catch { lost(true, 'WebSocket 重同步请求发送失败'); return; }
      }
      if (this.heartbeatMs !== null) {
        this.startHeartbeat(generation, socket, () => lost(true, 'WebSocket 心跳超时'));
      }
    };
    socket.onclose = () => lost(false);
    socket.onerror = () => lost(true);
    socket.onmessage = event => {
      if (!this.current(generation, socket)) return;
      if (this.heartbeatTimeout !== null) {
        clearTimeout(this.heartbeatTimeout);
        this.heartbeatTimeout = null;
      }
      if (typeof event.data !== 'string' || event.data.length > MAX_PACKET_CHARS) { this.reject('WebSocket 报文类型或长度无效'); return; }
      let input: unknown;
      try { input = JSON.parse(event.data) as unknown; }
      catch { this.reject('WebSocket JSON 无效'); return; }
      if (this.heartbeatMs !== null && isRecord(input) && input.kind === 'pong') {
        this.setHealth('connected', undefined, true);
        return;
      }
      const parsed = validateTwinEvent(input);
      if (!parsed.ok) { this.reject(parsed.reason); return; }
      if (this.deliver(parsed.value) && this.current(generation, socket)) this.setHealth('connected', undefined, true);
    };
  }
}

type RequestResult<T> = { ok: true; value: T } | { ok: false; reason: string };
interface PendingRequest { controller: AbortController; cancel(reason: string): void }

export class RestTwinSource extends RemoteSource {
  readonly label: string;
  private active = false;
  private generation = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private requests = new Set<PendingRequest>();
  private lastDelivered = new Map<string, Partial<AssetState>>();
  private readonly pollMs: number;
  private readonly timeoutMs: number;
  private readonly headersOption?: RestTwinSourceOptions['headers'];
  constructor(private baseUrl: string, pollMs = 3000, timeoutMs = 10000, options: RestTwinSourceOptions = {}) {
    super('rest');
    this.label = `REST ${baseUrl}`;
    this.pollMs = positiveMs(pollMs, 3000);
    this.timeoutMs = positiveMs(timeoutMs, 10000);
    this.headersOption = options.headers;
  }
  start(): void {
    if (this.active) return;
    this.active = true;
    const generation = ++this.generation;
    this.setHealth('connecting');
    if (this.current(generation)) void this.poll(generation);
  }
  stop(): void {
    this.active = false;
    this.generation++;
    this.lastDelivered.clear();
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    for (const request of this.requests) request.cancel('数据源已停止，结果未确认');
    this.setHealth('stopped');
  }
  command(input: TwinCommand): CommandReturn {
    const command = validateCommand(input, store.assets);
    if (!command.ok) return { status: 'failed', reason: command.reason };
    if (command.value.type === 'alarm.drill') return this.injectAlarm(command.value.on);
    if (!this.active) return { status: 'failed', reason: 'REST 数据源已停止，命令未发送' };
    const generation = this.generation;
    const cmdId = command.value.commandId;
    const readAck = cmdId
      ? async (response: Response): Promise<unknown> => {
          const ct = response.headers?.get?.('content-type') ?? '';
          if (!ct.includes('application/json')) return undefined;
          return response.json().catch(() => undefined);
        }
      : null;
    return this.request(`${this.baseUrl}/command`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command.value)
    }, readAck, generation).then(result => {
      if (!this.current(generation)) return { status: 'failed', reason: '数据源已停止，结果未确认' };
      if (!result.ok) { this.setHealth('degraded', result.reason); return { status: 'failed', reason: result.reason }; }
      if (cmdId && isRecord(result.value) && typeof result.value.acked === 'boolean') {
        const assetId = 'id' in command.value ? command.value.id : undefined;
        const reason = typeof result.value.reason === 'string' ? boundedReason(result.value.reason) : undefined;
        this.emit({
          kind: 'ack',
          commandId: typeof result.value.commandId === 'string' ? result.value.commandId : cmdId,
          ok: result.value.acked,
          ...(reason ? { reason } : {}),
          ...(assetId ? { assetId } : {})
        });
      }
      return cmdId ? { status: 'http-ok', commandId: cmdId } : { status: 'http-ok' };
    });
  }
  private current(generation: number): boolean { return this.active && generation === this.generation; }
  private mergeHeaders(extra: Record<string, string> | undefined, base?: HeadersInit): Record<string, string> | undefined {
    if (!extra && !base) return undefined;
    const merged: Record<string, string> = {};
    if (extra) Object.assign(merged, extra);
    if (base) {
      if (base instanceof Headers) base.forEach((value, key) => { merged[key] = value; });
      else if (Array.isArray(base)) for (const [key, value] of base) merged[key] = value;
      else Object.assign(merged, base);
    }
    return merged;
  }
  /** Abort settles our result even when a custom fetch/body reader ignores AbortSignal. */
  private request<T>(url: string, init: RequestInit, read: ((response: Response) => Promise<T>) | null, generation: number): Promise<RequestResult<T>> {
    return new Promise(resolve => {
      const controller = new AbortController();
      let settled = false;
      let timeout: ReturnType<typeof setTimeout>;
      const finish = (result: RequestResult<T>) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        this.requests.delete(pending);
        resolve(result);
      };
      const pending: PendingRequest = { controller, cancel: reason => { controller.abort(); finish({ ok: false, reason }); } };
      this.requests.add(pending);
      timeout = setTimeout(() => pending.cancel('请求超时，结果未确认'), this.timeoutMs);
      const run = async (): Promise<RequestResult<T>> => {
        let headers: Record<string, string> | undefined;
        if (this.headersOption) {
          try {
            const extra = typeof this.headersOption === 'function' ? this.headersOption() : this.headersOption;
            const resolved = extra && typeof (extra as Promise<Record<string, string>>).then === 'function'
              ? await extra as Record<string, string>
              : extra as Record<string, string>;
            headers = this.mergeHeaders(resolved, init.headers);
          } catch { return { ok: false, reason: '请求头生成失败，结果未确认' }; }
          if (settled || !this.current(generation)) return { ok: false, reason: '数据源已停止，结果未确认' };
        }
        let response: Response;
        try {
          // Without a headers factory this path stays synchronous up to fetch(), matching prior dispatch timing.
          const nextInit: RequestInit = headers ? { ...init, headers, signal: controller.signal } : { ...init, signal: controller.signal };
          response = await fetch(url, nextInit);
        }
        catch { return { ok: false, reason: '网络请求失败，结果未确认' }; }
        try {
          if (settled || !this.current(generation)) return { ok: false, reason: '数据源已停止，结果未确认' };
          if (!response.ok) return { ok: false, reason: `HTTP ${response.status}，结果未确认` };
          return { ok: true, value: read ? await read(response) : undefined as T };
        } catch {
          controller.abort();
          return { ok: false, reason: '响应内容无效，结果未确认' };
        } finally {
          // Headers-only commands, errors and late responses must not leave a streaming body behind.
          // Keep the request tracked (and its timeout active) until cancellation completes.
          if (response.body && !response.bodyUsed) {
            try { await response.body.cancel(); }
            catch { controller.abort(); this.diagnose('REST 未使用响应体取消失败；已中止请求'); }
          }
        }
      };
      void run().then(finish, () => finish({ ok: false, reason: '请求处理失败，结果未确认' }));
    });
  }
  private async poll(generation: number): Promise<void> {
    try {
      const result = await this.request(`${this.baseUrl}/snapshot`, {}, response => response.json() as Promise<unknown>, generation);
      if (!this.current(generation)) return;
      if (!result.ok) this.reject(result.reason);
      else {
        const snapshot = validateSnapshotPartial(result.value);
        if (!snapshot.ok) this.reject(snapshot.reason);
        else {
          let valid = snapshot.value.errors.length === 0;
          for (const reason of snapshot.value.errors) this.reject(reason);
          for (const event of snapshot.value.events) {
            if (!this.current(generation)) return;
            if (shallowEqualPatch(this.lastDelivered.get(event.id), event.state)) continue;
            if (!this.deliver(event)) {
              valid = false;
              continue;
            }
            this.lastDelivered.set(event.id, clonePatch(event.state));
          }
          if (valid && this.current(generation)) this.setHealth('connected', undefined, true);
        }
      }
    } catch {
      if (this.current(generation)) {
        try { this.reject('REST 快照订阅处理失败；将在下一轮重试快照'); }
        catch { console.warn('REST 快照异常诊断订阅失败；轮询将继续'); }
      }
    } finally {
      if (this.current(generation)) this.timer = setTimeout(() => { this.timer = null; void this.poll(generation); }, this.pollMs);
    }
  }
}

/** Explicitly configured remote mode must not silently become a healthy mock. */
export class UnavailableTwinSource extends RemoteSource {
  readonly label: string;
  private reason: string;
  constructor(kind: 'ws' | 'rest', reason: string) {
    super(kind); this.label = kind === 'ws' ? 'WebSocket（配置错误）' : 'REST（配置错误）'; this.reason = boundedReason(reason);
  }
  start(): void { this.setHealth('degraded', this.reason); }
  stop(): void { this.setHealth('stopped', this.reason); }
  command(_command: TwinCommand): CommandReceipt { return { status: 'failed', reason: this.reason }; }
  injectAlarm(_on: boolean): CommandReceipt { return { status: 'failed', reason: this.reason }; }
}
