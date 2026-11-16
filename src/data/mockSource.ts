/**
 * MockTwinSource：模拟数据源。
 * 按秒驱动灯光、工位、传感器、电梯等资产的状态变化，并处理 UI 下发的命令。
 * 事件结构与其余远程数据源完全一致，方便日后无缝切换。
 */
import { store } from './store';
import type {
  AssetInfo,
  ElevatorTelemetry,
  TwinCommand,
  TwinEvent,
  TwinSource
} from './types';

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
}

const SPEED = 2.6; // m/s
const DOOR_TIME = 1.6;
const HOLD_TIME = 2.2;

export class MockTwinSource implements TwinSource {
  readonly label = '模拟数据';
  private cb: ((e: TwinEvent) => void) | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private elevators: ElevSim[] = [];
  private lights: AssetInfo[] = [];
  private desks: AssetInfo[] = [];
  private sensors: AssetInfo[] = [];
  private alarmUntil = 0;
  private tickN = 0;

  onEvent(cb: (e: TwinEvent) => void): void {
    this.cb = cb;
  }

  start(): void {
    // 从 store 注册表中发现资产（世界构建时已全部注册）
    for (const info of store.assets.values()) {
      if (info.type === 'elevator') this.elevators.push(this.initElevator(info));
      else if (info.type === 'light') this.lights.push(info);
      else if (info.type === 'desk') this.desks.push(info);
      else if (info.type === 'sensor') this.sensors.push(info);
    }

    // 初始状态
    for (const l of this.lights) {
      store.setState(l.id, { on: true, status: 'online' });
    }
    for (const d of this.desks) {
      store.setState(d.id, { occupied: Math.random() < 0.55, status: 'online' });
    }
    for (const s of this.sensors) {
      store.setState(s.id, {
        status: 'online',
        metrics: { 温度: 23.5, 湿度: 52, CO2: 480 }
      });
    }
    for (const e of this.elevators) {
      this.emitElevator(e);
    }

    this.timer = setInterval(() => this.tick(), 1000);
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  command(c: TwinCommand): void {
    switch (c.type) {
      case 'light.toggle': {
        const cur = store.getState(c.id);
        const on = !(cur?.on ?? true);
        store.setState(c.id, { on });
        this.log(`${c.id} 照明已${on ? '开启' : '关闭'}`);
        break;
      }
      case 'door.toggle': {
        const cur = store.getState(c.id);
        const open = !(cur?.open ?? false);
        store.setState(c.id, { open });
        break;
      }
      case 'hydrant.toggle': {
        const cur = store.getState(c.id);
        const open = !(cur?.open ?? false);
        store.setState(c.id, { open });
        break;
      }
      case 'elevator.call': {
        const sim = this.elevators.find((e) => e.id === c.id);
        if (!sim) return;
        const ty = sim.baseY + (c.floor - 1) * sim.floorH;
        if (sim.status === 'idle' && Math.abs(ty - sim.y) > 0.05) {
          sim.targetY = ty;
          sim.status = 'moving';
          this.log(`${sim.id} 收到召唤 → ${c.floor}F`);
        }
        break;
      }
      case 'extinguisher.demo':
        store.setState(c.id, { status: 'online' });
        this.log(`${c.id} 灭火器喷射演示`);
        break;
      case 'smoke.test':
        store.setState(c.id, { status: 'alarm' });
        this.log(`${c.id} 烟感自检触发`);
        setTimeout(() => {
          if (store.getState(c.id)?.status === 'alarm') {
            store.setState(c.id, { status: 'online' });
          }
        }, 5000);
        break;
      case 'cctv.sweep':
        this.log(`${c.id} 摄像头巡航 360°`);
        break;
      case 'alarm.drill':
        this.injectAlarm(c.on);
        break;
    }
  }

  injectAlarm(on: boolean): void {
    if (on) {
      this.alarmUntil = Date.now() + 15000;
      this.cb?.({ kind: 'alarm', on: true });
      this.log('⚠ 消防演练启动：全楼报警，电梯返回1层');
      // 疏散指示灯进入报警态
      for (const [id, info] of store.assets) {
        if (info.type === 'exitSign' || info.type === 'alarmPoint') {
          store.setState(id, { status: 'alarm' });
        }
      }
      // 电梯立即返回 1 层
      for (const sim of this.elevators) {
        sim.targetY = sim.baseY;
        if (Math.abs(sim.y - sim.baseY) > 0.05) sim.status = 'moving';
      }
    } else {
      this.alarmUntil = 0;
      this.cb?.({ kind: 'alarm', on: false });
      this.log('消防演练结束，设备恢复正常');
      for (const [id, info] of store.assets) {
        if (info.type === 'exitSign' || info.type === 'alarmPoint') {
          store.setState(id, { status: 'online' });
        }
      }
    }
  }

  // ---- internals ----

  private log(text: string): void {
    this.cb?.({ kind: 'log', text });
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
      loadPct: 0
    } as ElevSim & { idx: number };
  }

  private emitElevator(e: ElevSim): void {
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
    this.tickN++;
    const now = Date.now();
    if (this.alarmUntil && now > this.alarmUntil) this.injectAlarm(false);

    // 随机灯光变化
    if (this.lights.length && Math.random() < 0.25) {
      const l = this.lights[Math.floor(Math.random() * this.lights.length)];
      store.setState(l.id, { on: Math.random() < 0.7 });
    }
    // 工位占用变化
    if (this.desks.length) {
      const n = 1 + Math.floor(Math.random() * 3);
      for (let i = 0; i < n; i++) {
        const d = this.desks[Math.floor(Math.random() * this.desks.length)];
        store.setState(d.id, { occupied: Math.random() < 0.55 });
      }
    }
    // 传感器数据漂移
    for (const s of this.sensors) {
      if (Math.random() < 0.4) {
        const cur = store.getState(s.id)?.metrics ?? {};
        const t = Number(cur['温度'] ?? 24) + (Math.random() - 0.5) * 0.6;
        const h = Number(cur['湿度'] ?? 50) + (Math.random() - 0.5) * 2;
        const co2 = Math.max(420, Number(cur['CO2'] ?? 480) + (Math.random() - 0.5) * 40);
        store.setState(s.id, {
          metrics: {
            温度: Math.round(t * 10) / 10,
            湿度: Math.round(h),
            CO2: Math.round(co2)
          }
        });
      }
    }
    // 偶发离线/恢复
    if (this.sensors.length && this.tickN % 37 === 0) {
      const s = this.sensors[Math.floor(Math.random() * this.sensors.length)];
      const st = store.getState(s.id);
      if (st?.status === 'offline') {
        store.setState(s.id, { status: 'online' });
        this.log(`${s.name} 已恢复在线`);
      } else {
        store.setState(s.id, { status: 'offline' });
        this.log(`${s.name} 通讯离线`);
      }
    }

    // 电梯状态机
    for (const e of this.elevators) {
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
          e.status = 'idle';
          e.loadPct = 0;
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
