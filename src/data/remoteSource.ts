/** Existing wire protocol only: WS TwinEvent, GET /snapshot, POST /command. No device ACK is inferred. */
import { store } from './store';
import type { AssetReception, CommandReceipt, CommandReturn, SourceCapabilities, SourceHealth, TwinCommand, TwinEvent, TwinSource } from './types';
import type { CompiledAssetMapping } from './assetMapping';

export interface RemoteSourceOptions { mapping?: CompiledAssetMapping; readOnlyReason?: string; requireReceptionMetadata?: boolean }
const MAPPING_READ_ONLY = '资产映射为只读接入，设备操作已停用';
import {
  boundedReason, DiagnosticReporter, MAX_PACKET_CHARS, validateAssetPatch, validateCommand,
  validateElevatorAsset, validateSnapshot, validateSnapshotReception, validateTwinEvent
} from './validation';

abstract class RemoteSource implements TwinSource {
  abstract readonly label: string;
  private events = new Set<(event: TwinEvent, reception?: AssetReception) => void>();
  private healthSubs = new Set<(health: SourceHealth) => void>();
  private state: SourceHealth;
  private diagnostics = new DiagnosticReporter(text => this.emit({ kind: 'log', text }));
  private readonly mapping?: CompiledAssetMapping;
  protected readonly requireReceptionMetadata: boolean;
  readonly capabilities: SourceCapabilities;
  constructor(readonly kind: 'ws' | 'rest' | 'unknown', options: RemoteSourceOptions = {}) {
    this.state = { kind, status: 'idle' };
    this.mapping = options.mapping;
    this.requireReceptionMetadata = options.requireReceptionMetadata === true;
    this.capabilities = Object.freeze(this.mapping || options.readOnlyReason ? { readOnly: true, reason: options.readOnlyReason ?? MAPPING_READ_ONLY } : { readOnly: false });
  }
  get health(): SourceHealth { return { ...this.state }; }
  onEvent(cb: (event: TwinEvent, reception?: AssetReception) => void): () => void { this.events.add(cb); return () => { this.events.delete(cb); }; }
  onHealth(cb: (health: SourceHealth) => void): () => void { this.healthSubs.add(cb); return () => { this.healthSubs.delete(cb); }; }
  protected emit(event: TwinEvent, reception?: AssetReception): void { this.events.forEach(cb => cb(event, reception)); }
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
  protected deliver(event: TwinEvent, reception?: AssetReception): boolean {
    let normalized = event;
    if (event.kind === 'state' || event.kind === 'elevator') {
      const externalId = event.kind === 'state' ? event.id : event.tel.id;
      const id = this.mapping ? this.mapping.resolve(externalId) : externalId;
      if (this.mapping && !id) { this.reject('上报资产未配置显式映射'); return false; }
      if (id && id !== externalId) normalized = event.kind === 'state'
        ? { ...event, id }
        : { ...event, tel: { ...event.tel, id } };
      const info = store.assets.get(id ?? '');
      if (!info) { this.reject('上报资产未注册'); return false; }
      const checked = event.kind === 'state' ? validateAssetPatch(info, event.state) : validateElevatorAsset(info, event.tel);
      if (!checked.ok) { this.reject(checked.reason); return false; }
    }
    this.emit(normalized, reception);
    return true;
  }
  protected readOnlyReceipt(): CommandReceipt | undefined {
    return this.capabilities.readOnly ? { status: 'failed', reason: this.capabilities.reason ?? MAPPING_READ_ONLY } : undefined;
  }
  injectAlarm(_on: boolean): CommandReceipt {
    return this.readOnlyReceipt() ?? { status: 'failed', reason: '远端未定义安全演练契约，不支持消防演练' };
  }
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
  constructor(private url: string, options: RemoteSourceOptions = {}) { super('ws', options); this.label = `WebSocket ${url}`; }

  start(): void {
    if (this.active) return;
    this.active = true;
    const generation = ++this.generation;
    this.setHealth('connecting');
    if (this.current(generation)) this.connect(generation);
  }
  stop(): void {
    if (!this.active && !this.ws && this.reconnect === null) { this.setHealth('stopped'); return; }
    this.active = false;
    this.generation++;
    if (this.reconnect !== null) clearTimeout(this.reconnect);
    this.reconnect = null;
    const ws = this.ws;
    this.ws = null;
    if (ws) { this.detach(ws); this.closeSocket(ws, '停止 WebSocket 时关闭连接失败；已隔离旧连接'); }
    this.setHealth('stopped');
  }
  command(input: TwinCommand): CommandReceipt {
    const readOnly = this.readOnlyReceipt();
    if (readOnly) return readOnly;
    const command = validateCommand(input, store.assets);
    if (!command.ok) return { status: 'failed', reason: command.reason };
    if (command.value.type === 'alarm.drill') return this.injectAlarm(command.value.on);
    if (!this.active || !this.ws || this.ws.readyState !== WebSocket.OPEN) return { status: 'failed', reason: 'WebSocket 尚未连接，命令未发送' };
    try { this.ws.send(JSON.stringify(command.value)); return { status: 'sent' }; }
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
  private retry(generation: number): void {
    if (!this.current(generation) || this.reconnect !== null) return;
    this.reconnect = setTimeout(() => {
      this.reconnect = null;
      if (this.current(generation)) { this.setHealth('connecting'); this.connect(generation); }
    }, 3000);
  }
  private connect(generation: number): void {
    if (!this.current(generation)) return;
    let socket: WebSocket;
    try { socket = new WebSocket(this.url); }
    catch { this.setHealth('degraded', 'WebSocket 无法建立连接'); this.retry(generation); return; }
    this.ws = socket;
    const lost = (error: boolean) => {
      if (!this.current(generation, socket)) return;
      this.ws = null;
      this.detach(socket);
      if (error) this.closeSocket(socket, 'WebSocket 错误后关闭连接失败；已隔离旧连接');
      this.setHealth('degraded', error ? 'WebSocket 连接错误' : 'WebSocket 连接已断开');
      this.retry(generation);
    };
    socket.onopen = () => { if (this.current(generation, socket)) this.setHealth('connected'); };
    socket.onclose = () => lost(false);
    socket.onerror = () => lost(true);
    socket.onmessage = event => {
      if (!this.current(generation, socket)) return;
      if (typeof event.data !== 'string' || event.data.length > MAX_PACKET_CHARS) { this.reject('WebSocket 报文类型或长度无效'); return; }
      let input: unknown;
      try { input = JSON.parse(event.data) as unknown; }
      catch { this.reject('WebSocket JSON 无效'); return; }
      const parsed = validateTwinEvent(input);
      if (!parsed.ok) { this.reject(parsed.reason); return; }
      if (this.deliver(parsed.value) && this.current(generation, socket)) this.setHealth('connected', undefined, true);
    };
  }
}

type RequestResult<T> = { ok: true; value: T } | { ok: false; reason: string };
interface PendingRequest { controller: AbortController; cancel(reason: string): void }

// Bound actual streamed/decompressed snapshot bytes before decoding or JSON.parse,
// regardless of missing/incorrect Content-Length. Commands never parse a response body.
const MAX_REST_SNAPSHOT_BYTES = 2 * 1024 * 1024; // 2 MiB per snapshot, not characters.
class SnapshotBodyError extends Error {}

async function readRestSnapshot(response: Response, signal: AbortSignal): Promise<unknown> {
  if (!response.body) throw new SnapshotBodyError('REST 快照响应体为空');
  let receivedBytes = 0;
  const limited = response.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      if (chunk.byteLength > MAX_REST_SNAPSHOT_BYTES - receivedBytes) {
        throw new SnapshotBodyError('REST 快照响应体超过 2 MiB 上限');
      }
      receivedBytes += chunk.byteLength;
      controller.enqueue(chunk);
    }
  }), { signal }); // Also cancel a locked body when a custom fetch ignores AbortSignal.
  const reader = limited.getReader();
  const decoder = new TextDecoder();
  let text = '';
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
  } finally { reader.releaseLock(); }
  return JSON.parse(text + decoder.decode()) as unknown;
}

export class RestTwinSource extends RemoteSource {
  readonly label: string;
  private active = false;
  private generation = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private requests = new Set<PendingRequest>();
  private readonly pollMs: number;
  private readonly timeoutMs: number;
  constructor(private baseUrl: string, pollMs = 3000, timeoutMs = 10000, options: RemoteSourceOptions = {}) {
    super('rest', options);
    this.label = `REST ${baseUrl}`;
    this.pollMs = Number.isFinite(pollMs) && pollMs > 0 ? Math.min(pollMs, 2_147_483_647) : 3000;
    this.timeoutMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, 2_147_483_647) : 10000;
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
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = null;
    for (const request of this.requests) request.cancel('数据源已停止，结果未确认');
    this.setHealth('stopped');
  }
  command(input: TwinCommand): CommandReturn {
    const readOnly = this.readOnlyReceipt();
    if (readOnly) return readOnly;
    const command = validateCommand(input, store.assets);
    if (!command.ok) return { status: 'failed', reason: command.reason };
    if (command.value.type === 'alarm.drill') return this.injectAlarm(command.value.on);
    if (!this.active) return { status: 'failed', reason: 'REST 数据源已停止，命令未发送' };
    const generation = this.generation;
    return this.request(`${this.baseUrl}/command`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(command.value)
    }, null, generation).then(result => {
      if (!this.current(generation)) return { status: 'failed', reason: '数据源已停止，结果未确认' };
      if (!result.ok) { this.setHealth('degraded', result.reason); return { status: 'failed', reason: result.reason }; }
      return { status: 'http-ok' };
    });
  }
  private current(generation: number): boolean { return this.active && generation === this.generation; }
  /** Abort settles our result even when a custom fetch/body reader ignores AbortSignal. */
  private request<T>(url: string, init: RequestInit, read: ((response: Response, signal: AbortSignal) => Promise<T>) | null, generation: number): Promise<RequestResult<T>> {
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
        let response: Response;
        try { response = await fetch(url, { ...init, signal: controller.signal }); }
        catch { return { ok: false, reason: '网络请求失败，结果未确认' }; }
        try {
          if (settled || !this.current(generation)) return { ok: false, reason: '数据源已停止，结果未确认' };
          if (!response.ok) return { ok: false, reason: `HTTP ${response.status}，结果未确认` };
          return { ok: true, value: read ? await read(response, controller.signal) : undefined as T };
        } catch (error) {
          controller.abort();
          return { ok: false, reason: error instanceof SnapshotBodyError ? error.message : '响应内容无效，结果未确认' };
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
      const result = await this.request(`${this.baseUrl}/snapshot`, {}, readRestSnapshot, generation);
      if (!this.current(generation)) return;
      if (!result.ok) this.reject(result.reason);
      else {
        let invalidCount = 0;
        let invalidReason = '';
        const snapshot = validateSnapshot(result.value, reason => { invalidCount++; invalidReason ||= reason; });
        if (!snapshot.ok) this.reject(snapshot.reason);
        else {
          const reception = this.requireReceptionMetadata
            ? validateSnapshotReception(result.value, snapshot.value) : undefined;
          if (reception && !reception.ok) this.reject(reception.reason);
          else {
            let valid = invalidCount === 0;
            if (!valid) this.reject(`快照中 ${invalidCount} 条记录无效：${invalidReason}`);
            for (const event of snapshot.value) {
              if (!this.current(generation)) return;
              const metadata = reception?.ok ? reception.value.get(event.id) : undefined;
              if (!this.deliver(event, metadata)) valid = false;
            }
            if (valid && this.current(generation)) this.setHealth('connected', undefined, true);
          }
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
  constructor(kind: 'ws' | 'rest' | 'unknown', reason: string) {
    super(kind);
    this.label = kind === 'ws' ? 'WebSocket（配置错误）' : kind === 'rest' ? 'REST（配置错误）' : '数据源（配置错误）';
    this.reason = boundedReason(reason);
  }
  start(): void { this.setHealth('degraded', this.reason); }
  stop(): void { this.setHealth('stopped', this.reason); }
  command(_command: TwinCommand): CommandReceipt { return { status: 'failed', reason: this.reason }; }
  injectAlarm(_on: boolean): CommandReceipt { return { status: 'failed', reason: this.reason }; }
}
