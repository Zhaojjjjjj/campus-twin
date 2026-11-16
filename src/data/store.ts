/**
 * TwinStore：孪生体中央状态仓。
 * 世界（3D）与 UI 都从这里读写资产状态，数据源（mock / WebSocket / REST）
 * 只负责往这里推事件。
 */
import type {
  AssetInfo,
  AssetState,
  ElevatorTelemetry,
  TwinCommand,
  TwinEvent,
  TwinSource
} from './types';

type StateCb = (s: AssetState) => void;
type AnyCb = (id: string, s: AssetState) => void;
type ElevCb = (tel: ElevatorTelemetry) => void;
type LogCb = (text: string) => void;

class TwinStore {
  readonly assets = new Map<string, AssetInfo>();
  readonly states = new Map<string, AssetState>();
  readonly elevatorTel = new Map<string, ElevatorTelemetry>();

  alarmActive = false;

  private src: TwinSource | null = null;
  private listeners = new Map<string, Set<StateCb>>();
  private anySubs = new Set<AnyCb>();
  private elevSubs = new Set<ElevCb>();
  private alarmSubs = new Set<(on: boolean) => void>();
  private logSubs = new Set<LogCb>();

  /** 绑定数据源（mock / remote），命令经由它下发 */
  bindSource(src: TwinSource): void {
    this.src = src;
    src.onEvent((e) => this.applyEvent(e));
  }

  get sourceLabel(): string {
    return this.src?.label ?? '未连接';
  }

  command(c: TwinCommand): void {
    this.src?.command(c);
  }

  injectAlarm(on: boolean): void {
    this.src?.injectAlarm(on);
  }

  register(info: AssetInfo, initial?: AssetState): void {
    this.assets.set(info.id, info);
    if (initial)
      this.states.set(info.id, Object.assign({ status: 'online' as const }, initial));
  }

  getState(id: string): AssetState | undefined {
    return this.states.get(id);
  }

  setState(id: string, patch: Partial<AssetState>): void {
    const cur = this.states.get(id) ?? { status: 'online' as const };
    const next: AssetState = { ...cur, ...patch, ts: Math.floor(Date.now() / 1000) };
    this.states.set(id, next);
    this.listeners.get(id)?.forEach((cb) => cb(next));
    this.anySubs.forEach((cb) => cb(id, next));
  }

  applyEvent(e: TwinEvent): void {
    switch (e.kind) {
      case 'state':
        this.setState(e.id, e.state);
        break;
      case 'elevator': {
        this.elevatorTel.set(e.tel.id, e.tel);
        this.elevSubs.forEach((cb) => cb(e.tel));
        this.setState(e.tel.id, {
          status: 'online',
          metrics: {
            楼层: e.tel.floor,
            状态: e.tel.status === 'moving' ? '运行中' : e.tel.status === 'doors' ? '开关门' : '待客',
            载荷: `${e.tel.loadPct}%`
          }
        });
        break;
      }
      case 'alarm':
        if (this.alarmActive !== e.on) {
          this.alarmActive = e.on;
          this.alarmSubs.forEach((cb) => cb(e.on));
        }
        break;
      case 'log':
        this.logSubs.forEach((cb) => cb(e.text));
        break;
    }
  }

  on(id: string, cb: StateCb): () => void {
    let set = this.listeners.get(id);
    if (!set) {
      set = new Set();
      this.listeners.set(id, set);
    }
    set.add(cb);
    return () => set!.delete(cb);
  }

  onAny(cb: AnyCb): () => void {
    this.anySubs.add(cb);
    return () => this.anySubs.delete(cb);
  }

  onElevator(cb: ElevCb): () => void {
    this.elevSubs.add(cb);
    return () => this.elevSubs.delete(cb);
  }

  onAlarm(cb: (on: boolean) => void): () => void {
    this.alarmSubs.add(cb);
    return () => this.alarmSubs.delete(cb);
  }

  onLog(cb: LogCb): () => void {
    this.logSubs.add(cb);
    return () => this.logSubs.delete(cb);
  }

  /** 统计：某类资产数量与告警数 */
  countByType(type: string): { total: number; warning: number } {
    let total = 0;
    let warning = 0;
    for (const [id, info] of this.assets) {
      if (info.type !== type) continue;
      total++;
      const st = this.states.get(id);
      if (st && (st.status === 'warning' || st.status === 'alarm')) warning++;
    }
    return { total, warning };
  }
}

export const store = new TwinStore();
