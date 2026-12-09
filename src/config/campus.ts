/**
 * 园区配置：一比一的米制尺寸都在这里。
 * 接入真实园区时，把该文件替换为 CAD/BIM 导出的 JSON 即可（结构不变）。
 */
export interface BuildingCfg {
  id: string;
  name: string;
  desc: string;
  /** 楼栋中心点（米），地面 y=0 */
  x: number;
  z: number;
  /** 平面尺寸（米） */
  w: number;
  d: number;
  floors: number;
  /** 层高（米） */
  floorH: number;
  kind: 'office' | 'datacenter' | 'lab' | 'hall';
}

export interface CampusCfg {
  name: string;
  /** 园区地坪尺寸（米） */
  width: number;
  depth: number;
  buildings: BuildingCfg[];
}

export const CAMPUS: CampusCfg = {
  name: '智谷科创园',
  width: 240,
  depth: 180,
  buildings: [
    {
      id: 'A',
      name: 'A座 · 研发中心',
      desc: '开放式办公 / 会议室',
      x: -52,
      z: -26,
      w: 44,
      d: 24,
      floors: 8,
      floorH: 3.8,
      kind: 'office'
    },
    {
      id: 'B',
      name: 'B座 · 数据中心',
      desc: '机房 / NOC 监控',
      x: 38,
      z: -44,
      w: 36,
      d: 28,
      floors: 4,
      floorH: 4.6,
      kind: 'datacenter'
    },
    {
      id: 'C',
      name: 'C座 · 综合办公',
      desc: '办公 / 休息区',
      x: 30,
      z: 32,
      w: 32,
      d: 22,
      floors: 6,
      floorH: 3.6,
      kind: 'lab'
    },
    {
      id: 'D',
      name: 'D座 · 会议中心',
      desc: '大报告厅 / 多功能厅',
      x: -46,
      z: 44,
      w: 48,
      d: 28,
      floors: 2,
      floorH: 5.2,
      kind: 'hall'
    }
  ]
};

/** 实时数据接入配置：默认 mock；接真实数据时改为 ws/rest 并填地址 */
export interface DataSrcCfg {
  mode: 'mock' | 'ws' | 'rest' | 'collector';
  wsUrl?: string;
  restUrl?: string;
  restPollMs?: number;
  /** Opt-in, one external device per asset; mapped WS/REST sources are read-only. */
  assetMapping?: import('../data/assetMapping').AssetMappingConfig;
}

export const DATA_SOURCE: DataSrcCfg = { mode: 'mock' };
