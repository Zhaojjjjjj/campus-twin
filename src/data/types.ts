/** 数字孪生数据模型：资产、状态、指令、事件 */

export type AssetType =
  | 'desk' // 工位
  | 'light' // 照明灯具
  | 'fireExtinguisher' // 灭火器
  | 'smokeDetector' // 烟感探测器
  | 'hydrant' // 消火栓
  | 'alarmPoint' // 手动报警按钮
  | 'exitSign' // 疏散指示灯
  | 'door' // 门
  | 'elevator' // 电梯
  | 'cctv' // 监控摄像头
  | 'sensor'; // 环境传感器（温湿度/CO2）

export const ASSET_TYPE_NAME: Record<AssetType, string> = {
  desk: '工位',
  light: '照明灯',
  fireExtinguisher: '灭火器',
  smokeDetector: '烟感探测器',
  hydrant: '消火栓',
  alarmPoint: '手动报警按钮',
  exitSign: '疏散指示灯',
  door: '房间门',
  elevator: '电梯',
  cctv: '监控摄像头',
  sensor: '环境传感器'
};

export interface AssetInfo {
  id: string;
  type: AssetType;
  name: string;
  buildingId: string;
  buildingName: string;
  floorIdx: number; // 0 起
  roomId?: string;
  roomName?: string;
  /** 展示用的静态属性 */
  meta: Record<string, string | number>;
}

export interface AssetState {
  /** 业务状态；unknown 仅用于客户端尚未同步，不能由远端旧协议上报。 */
  status: 'unknown' | 'online' | 'offline' | 'warning' | 'alarm';
  /** 开关类：灯/门 */
  on?: boolean;
  open?: boolean;
  /** 工位有人 */
  occupied?: boolean;
  /** 实时指标：温度、CO2、电梯楼层等 */
  metrics?: Record<string, number | string>;
  /** 状态更新时间（秒级时间戳） */
  ts?: number;
  /** Monotonically increasing within this device and data source. */
  seq?: number;
}

export interface ElevatorTelemetry {
  id: string;
  /** 轿厢世界坐标 Y（米） */
  y: number;
  /** 楼层显示（1 起） */
  floor: number;
  /** 门开度 0~1 */
  door: number;
  status: 'idle' | 'moving' | 'doors';
  targetFloor: number;
  loadPct: number;
}

export type TwinCommand =
  | { type: 'light.toggle'; id: string }
  | { type: 'door.toggle'; id: string }
  | { type: 'elevator.call'; id: string; floor: number }
  | { type: 'extinguisher.demo'; id: string }
  | { type: 'smoke.test'; id: string }
  | { type: 'cctv.sweep'; id: string }
  | { type: 'hydrant.toggle'; id: string }
  | { type: 'alarm.drill'; on: boolean };

export type TwinEvent =
  | { kind: 'state'; id: string; state: Partial<AssetState> }
  | { kind: 'elevator'; tel: ElevatorTelemetry }
  | { kind: 'alarm'; on: boolean; context?: 'mock-drill' }
  | { kind: 'log'; text: string };

export interface CommandReceipt {
  /** 仅说明模拟/传输结果，绝不代表设备执行 ACK。 */
  status: 'simulated' | 'sent' | 'http-ok' | 'failed';
  reason?: string;
}

export type CommandReturn = void | CommandReceipt | Promise<CommandReceipt>;

export interface SourceHealth {
  kind: 'mock' | 'ws' | 'rest' | 'unknown';
  status: 'idle' | 'connecting' | 'connected' | 'degraded' | 'stopped';
  lastReceivedAtMs?: number;
  error?: string;
}

export interface AssetReception { receivedAtMs: number; staleAfterMs?: number; }

export interface AssetFreshness {
  receivedAtMs?: number;
  sourceTsSec?: number;
  /** 仅显式配置上报周期时启用过期判断。 */
  staleAfterMs?: number;
  synced: boolean;
  stale: boolean;
}

export interface SourceCapabilities {
  /** Read-only is a source contract, not evidence of disconnection or device offline. */
  readonly readOnly: boolean;
  readonly reason?: string;
}

export interface TwinSource {
  /** 配置的来源身份与连接健康分开，不从 label 推断连接成功。 */
  readonly label: string;
  readonly kind?: SourceHealth['kind'];
  readonly health?: SourceHealth;
  readonly capabilities?: SourceCapabilities;
  onHealth?(cb: (health: SourceHealth) => void): void | (() => void);
  start(): void;
  stop(): void;
  command(c: TwinCommand): CommandReturn;
  /** 仅 mock 支持演练；未定义远端安全契约时明确返回失败。 */
  injectAlarm(on: boolean): CommandReturn;
  onEvent(cb: (e: TwinEvent, reception?: AssetReception) => void): void | (() => void);
}

export const floorLabel = (idx: number): string =>
  idx === 0 ? '1F' : `${idx + 1}F`;
