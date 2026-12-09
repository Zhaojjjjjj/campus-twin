import baseCampus from '../../shared/campus.json';
import type { FloorProgram } from '../world/interior-plan';
/** 初始园区与已发布楼栋共享的米制参数。每层可使用独立的室内方案。 */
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
  programs?: FloorProgram[];
  imports?: import('../../shared/space-model.mjs').ImportedModel[];
  aliases?: Record<string,string>;
  kind: 'office' | 'datacenter' | 'lab' | 'hall';
}

export interface CampusCfg {
  name: string;
  /** 园区地坪尺寸（米） */
  width: number;
  depth: number;
  buildings: BuildingCfg[];
}

export const CAMPUS = structuredClone(baseCampus) as CampusCfg;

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
