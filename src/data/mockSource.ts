/**
 * MockTwinSource：模拟数据源。
 * 按秒驱动灯光、工位、传感器、电梯等资产的状态变化，并处理 UI 下发的命令。
 * 事件结构与其余远程数据源完全一致，方便日后无缝切换。
 */
import { store } from './store';
import type {
  AssetInfo,
  AssetState,
  CommandReceipt,
  ElevatorTelemetry,
  SourceHealth,
  TwinCommand,
  TwinEvent,
  TwinSource
} from './types';
import { validateCommand } from './validation';

interface SelfTest {
  untilMs: number;
  previous: AssetState['status'];
  timer: ReturnType<typeof setTimeout> | null;
}

interface ElevSim {
  id: string;
  info: AssetInfo;
  y: number;
  targetY: number;
  door: number; // 0 关 1 开
  status: 'idle' | 'moving' | 'doors';
  phase: number; // doors 阶段计时
  baseY: number; // 1F 轿厢世界坐标
  floorH: number;
  floors: number;
  loadPct: number;
  queue: number[];
}

const SPEED = 2.6; // m/s
const DOOR_TIME = 1.6;
const HOLD_TIME = 2.2;
const MAX_ELEVATOR_QUEUE = 4;

export class MockTwinSource implements TwinSource {
  readonly label = '模拟数据';
  readonly kind = 'mock' as const;
  private healthState: SourceHealth = { kind: 'mock', status: 'idle' };
  private healthSubs = new Set<(health: SourceHealth) => void>();
  private running = false;
  private generation = 0;
  private initialized = new Set<string>();
  private selfTests = new Map<string, SelfTest>();
  private cb: ((e: TwinEvent) => void) | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private elevators: ElevSim[] = [];
  private lights: AssetInfo[] = [];
  private desks: AssetInfo[] = [];
  private sensors: AssetInfo[] = [];
  private alarmUntil = 0;
  private tickN = 0;

  get health(): SourceHealth { return { ...this.healthState }; }

  onHealth(cb: (health: SourceHealth) => void): () => void {
    this.healthSubs.add(cb);
    return () => { this.healthSubs.delete(cb); };
  }

  onEvent(cb: (e: TwinEvent) => void): () => void {
    this.cb = cb;
    return () => { if (this.cb === cb) this.cb = null; };
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    const generation = ++this.generation;
    this.setHealth('connecting');
    if (!this.running || generation !== this.generation) return;
    const previousElevators = new Map(this.elevators.map(e => [e.id, e]));
    this.elevators = [];
    this.lights = [];
    this.desks = [];
    this.sensors = [];
    // Rediscover without accumulating arrays. Resume does not reset toggles, travel or deadlines.
    for (const info of store.assets.values()) {
      if (!this.running || generation !== this.generation) return;
      if (info.type === 'elevator') this.elevators.push(previousElevators.get(info.id) ?? this.initElevator(info));
      else if (info.type === 'light') this.lights.push(info);
      else if (info.type === 'desk') this.desks.push(info);
      else if (info.type === 'sensor') this.sensors.push(info);
      if (this.initialized.has(info.id)) continue;
      this.initialized.add(info.id);
      const initial: Partial<AssetState> = { status: 'online' };
      if (info.type === 'light') initial.on = true;
      else if (info.type === 'desk') initial.occupied = Math.random() < 0.55;
      else if (info.type === 'door' || info.type === 'hydrant') initial.open = false;
      else if (info.type === 'sensor') initial.metrics = { 温度: 23.5, 湿度: 52, CO2: 480 };
      this.write(info.id, initial);
      if (info.type === 'elevator') this.emitElevator(this.elevators[this.elevators.length - 1]);
    }
    if (!this.running || generation !== this.generation) return;
    for (const [id, selfTest] of this.selfTests) this.resumeSelfTest(id, selfTest);
    if (this.alarmUntil && Date.now() >= this.alarmUntil) this.injectAlarm(false);
    if (!this.running || generation !== this.generation) return;
    this.timer = setInterval(() => { if (this.running && generation === this.generation) this.tick(); }, 1000);
    this.setHealth('connected');
  }

  /** Rescan store.assets after a dynamic floor rebuild so newly added assets receive live simulated state. */
  syncAssets(): void {
    if (!this.running) return;
    const prevElev = new Map(this.elevators.map(e => [e.id, e]));
    this.elevators = [];
    this.lights = [];
    this.desks = [];
    this.sensors = [];
    const activeIds = new Set<string>();
    for (const info of store.assets.values()) {
      activeIds.add(info.id);
      if (info.type === 'elevator') this.elevators.push(prevElev.get(info.id) ?? this.initElevator(info));
      else if (info.type === 'light') this.lights.push(info);
      else if (info.type === 'desk') this.desks.push(info);
      else if (info.type === 'sensor') this.sensors.push(info);
      if (this.initialized.has(info.id) && store.getState(info.id)) continue;
      this.initialized.add(info.id);
      const initial: Partial<AssetState> = { status: 'online' };
      if (info.type === 'light') initial.on = true;
      else if (info.type === 'desk') initial.occupied = Math.random() < 0.55;
      else if (info.type === 'door' || info.type === 'hydrant') initial.open = false;
      else if (info.type === 'sensor') initial.metrics = { 温度: 23.5, 湿度: 52, CO2: 480 };
      this.write(info.id, initial);
    }
    for (const id of [...this.initialized]) {
      if (!activeIds.has(id)) this.initialized.delete(id);
    }
  }

  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.generation++;
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
    for (const selfTest of this.selfTests.values()) {
      if (selfTest.timer !== null) clearTimeout(selfTest.timer);
      selfTest.timer = null;
    }
    this.setHealth('stopped');
  }

  command(input: TwinCommand): CommandReceipt {
    const parsed = validateCommand(input, store.assets);
    if (!parsed.ok) return { status: 'failed', reason: parsed.reason };
    if (!this.running) return { status: 'failed', reason: '模拟数据源已停止' };
    const c = parsed.value;
    switch (c.type) {
      case 'light.toggle': {
        const cur = store.getState(c.id);
        const on = !(cur?.on ?? true);
        this.write(c.id, { on });
        this.log(`${c.id} 照明已${on ? '开启' : '关闭'}`);
        break;
      }
      case 'door.toggle': {
        const cur = store.getState(c.id);
        const open = !(cur?.open ?? false);
        this.write(c.id, { open });
        break;
      }
      case 'hydrant.toggle': {
        const cur = store.getState(c.id);
        const open = !(cur?.open ?? false);
        this.write(c.id, { open });
        break;
      }
      case 'elevator.call': {
        const sim = this.elevators.find((e) => e.id === c.id);
        if (!sim) return { status: 'failed', reason: '模拟电梯尚未初始化' };
        const ty = sim.baseY + (c.floor - 1) * sim.floorH;
        const atTarget = Math.abs(ty - sim.y) <= 0.05;
        if (atTarget) {
          if (sim.status === 'idle') {
            sim.targetY = ty;
            sim.status = 'doors';
            sim.phase = 0;
            this.log(`${sim.id} 已停靠 ${c.floor}F，正在开门`);
          } else if (sim.status === 'doors') {
            sim.phase = Math.min(sim.phase, DOOR_TIME);
            this.log(`${sim.id} 在 ${c.floor}F 延长开门`);
          }
          break;
        }
        if (sim.status === 'idle') {
          sim.targetY = ty;
          sim.status = 'moving';
          this.log(`${sim.id} 收到召唤 → ${c.floor}F`);
        } else if (Math.abs(ty - sim.targetY) > 0.05 && !sim.queue.includes(c.floor) && sim.queue.length < MAX_ELEVATOR_QUEUE) {
          sim.queue.push(c.floor);
          this.log(`${sim.id} 已加入队列 → ${c.floor}F`);
        }
        break;
      }
      case 'extinguisher.demo':
        this.write(c.id, { status: 'online' });
        this.log(`${c.id} 灭火器喷射演示`);
        break;
      case 'smoke.test': {
        const old = this.selfTests.get(c.id);
        if (old?.timer !== null && old?.timer !== undefined) clearTimeout(old.timer);
        const selfTest: SelfTest = { untilMs: Date.now() + 5000, previous: old?.previous ?? store.getState(c.id)?.status ?? 'online', timer: null };
        this.selfTests.set(c.id, selfTest);
        this.write(c.id, { status: 'alarm' });
        this.log(`${c.id} 烟感自检触发`);
        this.resumeSelfTest(c.id, selfTest);
        break;
      }
      case 'cctv.sweep':
        this.log(`${c.id} 摄像头巡航 360°`);
        break;
      case 'alarm.drill':
        return this.injectAlarm(c.on);
    }
    return { status: 'simulated' };
  }

  injectAlarm(on: boolean): CommandReceipt {
    if (typeof on !== 'boolean') return { status: 'failed', reason: '演练开关无效' };
    if (!this.running) return { status: 'failed', reason: '模拟数据源已停止' };
    if (on) {
      this.alarmUntil = Date.now() + 15000;
      this.cb?.({ kind: 'alarm', on: true, context: 'mock-drill' });
      this.log('⚠ 消防演练启动：全楼报警，电梯返回1层');
      // 疏散指示灯进入报警态
      for (const [id, info] of store.assets) {
        if (info.type === 'exitSign' || info.type === 'alarmPoint') {
          this.write(id, { status: 'alarm' });
        }
      }
      // 电梯立即返回 1 层
      for (const sim of this.elevators) {
        sim.queue.length = 0;
        sim.targetY = sim.baseY;
        if (Math.abs(sim.y - sim.baseY) > 0.05) sim.status = 'moving';
      }
    } else {
      this.alarmUntil = 0;
      this.cb?.({ kind: 'alarm', on: false, context: 'mock-drill' });
      this.log('消防演练结束，设备恢复正常');
      for (const [id, info] of store.assets) {
        if (info.type === 'exitSign' || info.type === 'alarmPoint') {
          this.write(id, { status: 'online' });
        }
      }
    }
    return { status: 'simulated' };
  }

  // ---- internals ----

  private setHealth(status: SourceHealth['status'], received = false): void {
    const next = { ...this.healthState, status, ...(received ? { lastReceivedAtMs: Date.now() } : {}) };
    if (next.status === this.healthState.status && next.lastReceivedAtMs === this.healthState.lastReceivedAtMs) return;
    this.healthState = next;
    this.healthSubs.forEach(cb => cb(this.health));
  }

  /** The mock is the producer of this simulated timestamp; the store never fabricates it. */
  private write(id: string, patch: Partial<AssetState>): void {
    if (!this.running) return;
    const generation = this.generation;
    store.setState(id, { ...patch, ts: Math.floor(Date.now() / 1000) });
    if (this.running && generation === this.generation) this.setHealth('connected', true);
  }

  private resumeSelfTest(id: string, selfTest: SelfTest): void {
    if (!this.running) return;
    const generation = this.generation;
    const finish = () => {
      if (!this.running || generation !== this.generation || this.selfTests.get(id) !== selfTest) return;
      this.selfTests.delete(id);
      if (store.getState(id)?.status === 'alarm') this.write(id, { status: selfTest.previous });
    };
    const remaining = selfTest.untilMs - Date.now();
    if (remaining <= 0) finish();
    else selfTest.timer = setTimeout(finish, remaining);
  }

  private log(text: string): void {
    if (this.running) this.cb?.({ kind: 'log', text });
  }

  private initElevator(info: AssetInfo): ElevSim {
    const b = store.assets.get(info.id); // self
    const floorH = (b?.meta.floorH as number) ?? 3.8;
    const floors = (b?.meta.floors as number) ?? 8;
    // 1F 地面标高：楼板顶 = 0.3（0.25 板厚 + 0.05 面层），轿厢地板取层板上方
    const baseY = 0.3;
    return {
      id: info.id,
      info,
      y: baseY,
      targetY: baseY,
      door: 0,
      status: 'idle',
      phase: 0,
      baseY,
      floorH,
      floors,
      loadPct: 0,
      queue: []
    };
  }

  private emitElevator(e: ElevSim): void {
    if (!this.running) return;
    const generation = this.generation;
    this.write(e.id, { status: 'online' });
    if (!this.running || generation !== this.generation) return;
    const floor = Math.max(1, Math.round((e.y - e.baseY) / e.floorH) + 1);
    const tel: ElevatorTelemetry = {
      id: e.id,
      y: e.y,
      floor: Math.min(floor, e.floors),
      door: e.door,
      status: e.status,
      targetFloor: Math.min(
        e.floors,
        Math.max(1, Math.round((e.targetY - e.baseY) / e.floorH) + 1)
      ),
      loadPct: Math.round(e.loadPct)
    };
    this.cb?.({ kind: 'elevator', tel });
  }

  private tick(): void {
    const generation = this.generation;
    const current = () => this.running && generation === this.generation;
    if (!current()) return;
    this.tickN++;
    const now = Date.now();
    if (this.alarmUntil && now >= this.alarmUntil) this.injectAlarm(false);
    if (!current()) return;

    // 随机灯光变化
    if (this.lights.length && Math.random() < 0.25) {
      const l = this.lights[Math.floor(Math.random() * this.lights.length)];
      this.write(l.id, { on: Math.random() < 0.7 });
    }
    if (!current()) return;
    // 工位占用变化
    if (this.desks.length) {
      const n = 1 + Math.floor(Math.random() * 3);
      for (let i = 0; i < n; i++) {
        if (!current()) return;
        const d = this.desks[Math.floor(Math.random() * this.desks.length)];
        this.write(d.id, { occupied: Math.random() < 0.55 });
      }
    }
    // 传感器数据漂移
    for (const s of this.sensors) {
      if (!current()) return;
      if (Math.random() < 0.4) {
        const cur = store.getState(s.id)?.metrics ?? {};
        const t = Number(cur['温度'] ?? 24) + (Math.random() - 0.5) * 0.6;
        const h = Number(cur['湿度'] ?? 50) + (Math.random() - 0.5) * 2;
        const co2 = Math.max(420, Number(cur['CO2'] ?? 480) + (Math.random() - 0.5) * 40);
        this.write(s.id, {
          metrics: {
            温度: Math.round(t * 10) / 10,
            湿度: Math.round(h),
            CO2: Math.round(co2)
          }
        });
      }
    }
    if (!current()) return;
    // 偶发离线/恢复
    if (this.sensors.length && this.tickN % 37 === 0) {
      const s = this.sensors[Math.floor(Math.random() * this.sensors.length)];
      const st = store.getState(s.id);
      if (st?.status === 'offline') {
        this.write(s.id, { status: 'online' });
        this.log(`${s.name} 已恢复在线`);
      } else {
        this.write(s.id, { status: 'offline' });
        this.log(`${s.name} 通讯离线`);
      }
    }

    // 电梯状态机
    for (const e of this.elevators) {
      if (!current()) return;
      if (e.status === 'moving') {
        const dir = Math.sign(e.targetY - e.y);
        e.y += dir * SPEED;
        e.loadPct = Math.min(80, e.loadPct + 10);
        if ((dir > 0 && e.y >= e.targetY) || (dir < 0 && e.y <= e.targetY)) {
          e.y = e.targetY;
          e.status = 'doors';
          e.phase = 0;
        }
        this.emitElevator(e);
      } else if (e.status === 'doors') {
        e.phase += 1;
        const half = DOOR_TIME;
        if (e.phase < half) e.door = Math.min(1, e.phase / (half * 0.6));
        else if (e.phase < half + HOLD_TIME) e.door = 1;
        else if (e.phase < half + HOLD_TIME + half * 0.8)
          e.door = Math.max(0, 1 - (e.phase - half - HOLD_TIME) / (half * 0.8));
        else {
          e.door = 0;
          const nextFloor = e.queue.shift();
          if (nextFloor !== undefined) {
            const nextY = e.baseY + (nextFloor - 1) * e.floorH;
            if (Math.abs(nextY - e.y) > 0.05) {
              e.targetY = nextY;
              e.status = 'moving';
            } else {
              e.status = 'idle';
              e.loadPct = 0;
            }
          } else {
            e.status = 'idle';
            e.loadPct = 0;
          }
        }
        this.emitElevator(e);
      } else if (!store.alarmActive && Math.random() < 0.06) {
        // 随机召唤
        const target = 1 + Math.floor(Math.random() * e.floors);
        const ty = e.baseY + (target - 1) * e.floorH;
        if (Math.abs(ty - e.y) > 0.05) {
          e.targetY = ty;
          e.status = 'moving';
        }
        this.emitElevator(e);
      }
    }
  }
}
