import { isRecord, validText as text, finite, validateStatePatch } from '../../shared/telemetry-validation.mjs';
export { isRecord, validateStatePatch };
import type { AssetInfo, AssetReception, AssetState, ElevatorTelemetry, TwinCommand, TwinEvent } from './types';

export type Validation<T> = { ok: true; value: T } | { ok: false; reason: string };
const fail = (reason: string): Validation<never> => ({ ok: false, reason });
const good = <T>(value: T): Validation<T> => ({ ok: true, value });
const has = (value: object, key: string) => Object.prototype.hasOwnProperty.call(value, key);
export const MAX_PACKET_CHARS = 1_000_000;

function floor(value: unknown): value is number {
  return finite(value, 1, 1000) && Number.isInteger(value);
}

/** Keep diagnostics contextual but never include network bodies or arbitrary thrown errors. */
export function boundedReason(reason: string): string {
  return reason.replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 240);
}

/** One bounded aggregate per five seconds, no unbounded ID/error-key map or timer. */
export class DiagnosticReporter {
  private count = 0;
  private lastAt = -Infinity;
  constructor(private emit: (message: string) => void) {}
  report(reason: string): void {
    this.count++;
    const now = Date.now();
    if (now - this.lastAt < 5000) return;
    this.emit(`已忽略无效孪生数据：${boundedReason(reason).slice(0, 120)}（累计 ${this.count} 条）`);
    this.lastAt = now;
  }
}

export function validateElevator(input: unknown): Validation<ElevatorTelemetry> {
  if (!isRecord(input) || !text(input.id, 160)) return fail('电梯标识无效');
  if (!finite(input.y, 0, 10000) || !floor(input.floor) || !floor(input.targetFloor) ||
      !finite(input.door, 0, 1) || !finite(input.loadPct, 0, 100) ||
      !['idle', 'moving', 'doors'].includes(input.status as string)) return fail('电梯遥测范围无效');
  return good({ id: input.id, y: input.y, floor: input.floor, targetFloor: input.targetFloor,
    door: input.door, loadPct: input.loadPct, status: input.status as ElevatorTelemetry['status'] });
}

/** Network callers leave internalContext false; a remote packet cannot label itself a drill. */
export function validateTwinEvent(input: unknown, internalContext = false): Validation<TwinEvent> {
  if (!isRecord(input)) return fail('事件必须是对象');
  switch (input.kind) {
    case 'state': {
      if (!text(input.id, 160)) return fail('资产标识无效');
      const patch = validateStatePatch(input.state);
      return patch.ok ? good({ kind: 'state', id: input.id, state: patch.value }) : patch;
    }
    case 'elevator': {
      const tel = validateElevator(input.tel);
      return tel.ok ? good({ kind: 'elevator', tel: tel.value }) : tel;
    }
    case 'alarm':
      if (typeof input.on !== 'boolean') return fail('告警开关无效');
      return good({ kind: 'alarm', on: input.on, ...(internalContext && input.context === 'mock-drill' ? { context: 'mock-drill' as const } : {}) });
    case 'log':
      return text(input.text, 1000) ? good({ kind: 'log', text: input.text }) : fail('日志长度或内容无效');
    default:
      return fail('未知事件类型');
  }
}

/** Reject the envelope as a whole, but quarantine individual records without losing their valid peers. */
export function validateSnapshot(input: unknown, onInvalid?: (reason: string) => void): Validation<Array<{ kind: 'state'; id: string; state: Partial<AssetState> }>> {
  if (!isRecord(input) || !isRecord(input.states)) return fail('快照 states 必须是对象');
  const entries = Object.entries(input.states);
  if (entries.length > 20000) return fail('快照资产数量超过上限');
  const events: Array<{ kind: 'state'; id: string; state: Partial<AssetState> }> = [];
  for (const [id, state] of entries) {
    const event = validateTwinEvent({ kind: 'state', id, state });
    if (!event.ok) { onInvalid?.(event.reason); continue; }
    if (event.value.kind === 'state') events.push(event.value);
  }
  return good(events);
}

const MAX_RECEPTION_TIME_MS = 8_640_000_000_000_000;
const MAX_STALE_AFTER_MS = 2_147_483_647;

export function validateAssetReception(input: unknown): Validation<AssetReception> {
  if (!isRecord(input)) return fail('遥测接收元数据无效');
  const receivedAtMs = input.receivedAtMs;
  const staleAfterMs = input.staleAfterMs;
  if (typeof receivedAtMs !== 'number' || !Number.isSafeInteger(receivedAtMs) ||
      receivedAtMs < 0 || receivedAtMs > MAX_RECEPTION_TIME_MS) return fail('遥测接收时间无效');
  if (staleAfterMs !== undefined && (typeof staleAfterMs !== 'number' || !Number.isSafeInteger(staleAfterMs) ||
      staleAfterMs < 1 || staleAfterMs > MAX_STALE_AFTER_MS)) return fail('遥测过期策略无效');
  return good({ receivedAtMs, ...(staleAfterMs !== undefined ? { staleAfterMs: staleAfterMs as number } : {}) });
}

export function validateSnapshotReception(input: unknown,
  events: readonly { id: string }[]): Validation<Map<string, AssetReception>> {
  if (!isRecord(input) || !isRecord(input.freshness)) return fail('REST 快照接收元数据无效');
  const freshness = new Map<string, AssetReception>();
  for (const event of events) {
    if (!has(input.freshness, event.id)) return fail('REST 快照缺少设备接收时间');
    const reception = validateAssetReception(input.freshness[event.id]);
    if (!reception.ok) return fail(reception.reason);
    freshness.set(event.id, reception.value);
  }
  return good(freshness);
}

export function validateAssetPatch(info: AssetInfo, patch: Partial<AssetState>): Validation<Partial<AssetState>> {
  if (patch.on !== undefined && info.type !== 'light' && info.type !== 'exitSign') return fail('资产类型不支持 on 字段');
  if (patch.open !== undefined && info.type !== 'door' && info.type !== 'hydrant') return fail('资产类型不支持 open 字段');
  if (patch.occupied !== undefined && info.type !== 'desk') return fail('资产类型不支持 occupied 字段');
  return good(patch);
}

function elevatorFloors(info: AssetInfo): number {
  return floor(info.meta.floors) ? info.meta.floors : 1000;
}

export function validateElevatorAsset(info: AssetInfo, tel: ElevatorTelemetry): Validation<ElevatorTelemetry> {
  if (info.type !== 'elevator') return fail('遥测资产不是电梯');
  const floors = elevatorFloors(info);
  const height = info.meta.floorH;
  if (tel.floor > floors || tel.targetFloor > floors ||
      (finite(height, 0.1, 100) && tel.y > 0.3 + (floors - 1) * height + 0.05)) return fail('电梯遥测超过注册层站范围');
  return good(tel);
}

/** Also used on direct source.command calls, not just the UI/store path. */
export function validateCommand(input: unknown, assets: ReadonlyMap<string, AssetInfo>): Validation<TwinCommand> {
  if (!isRecord(input)) return fail('命令必须是对象');
  if (input.type === 'alarm.drill') return typeof input.on === 'boolean' ? good({ type: 'alarm.drill', on: input.on }) : fail('演练开关无效');
  const commandTypes = {
    'light.toggle': 'light', 'door.toggle': 'door', 'hydrant.toggle': 'hydrant',
    'elevator.call': 'elevator', 'extinguisher.demo': 'fireExtinguisher',
    'smoke.test': 'smokeDetector', 'cctv.sweep': 'cctv'
  } as const;
  if (typeof input.type !== 'string' || !has(commandTypes, input.type)) return fail('未知命令类型');
  if (!text(input.id, 160)) return fail('命令资产标识无效');
  const info = assets.get(input.id);
  if (!info) return fail('命令资产未注册');
  const type = input.type as keyof typeof commandTypes;
  if (info.type !== commandTypes[type]) return fail('命令与资产类型不匹配');
  if (type === 'elevator.call') {
    if (!floor(input.floor) || input.floor > elevatorFloors(info)) return fail('召唤楼层超出注册范围');
    return good({ type, id: input.id, floor: input.floor });
  }
  return good({ type, id: input.id });
}
