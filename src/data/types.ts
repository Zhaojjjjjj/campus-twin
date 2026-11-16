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
  /** 在线状态 */
  status: 'online' | 'offline' | 'warning' | 'alarm';
  /** 开关类：灯/门 */
  on?: boolean;
  open?: boolean;
  /** 工位有人 */
  occupied?: boolean;
  /** 实时指标：温度、CO2、电梯楼层等 */
  metrics?: Record<string, number | string>;
  /** 状态更新时间（秒级时间戳） */
  ts?: number;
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
  | { kind: 'alarm'; on: boolean }
  | { kind: 'log'; text: string };

export interface TwinSource {
  /** 数据源名称，展示在 HUD 上 */
  readonly label: string;
  start(): void;
  stop(): void;
  command(c: TwinCommand): void;
  /** 本地触发一次消防演练（演示用，真实接入后可去掉） */
  injectAlarm(on: boolean): void;
  onEvent(cb: (e: TwinEvent) => void): void;
}

export const floorLabel = (idx: number): string =>
  idx === 0 ? '1F' : `${idx + 1}F`;
