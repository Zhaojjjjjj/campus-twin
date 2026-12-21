/** 20层逐层策划的示范室内；固定核心筒与结构边界，空间用途和布局均可追溯。 */
import type { BuildingCfg } from '../config/campus';

export type RoomKind = 'reception' | 'exhibition' | 'cafe' | 'lounge' | 'work' | 'meeting' | 'studio' | 'library' | 'training' | 'executive' | 'lab' | 'workshop' | 'rack' | 'noc' | 'utility' | 'auditorium' | 'dining' | 'seminar';
export interface PlanRect { x0: number; x1: number; z0: number; z1: number }
export interface PlannedRoom extends PlanRect {
  id: string; kind: RoomKind; title: string;
  door: { x: number; z: number; side: 'north' | 'south' | 'east' | 'west'; width: number; clearance: PlanRect };
  variant: number;
}
export interface InteriorPalette { accent: number; fabric: number; timber: number; floor: number; wall: number }
interface Recipe { kind: RoomKind; title: string; weight: number }
export interface FloorProgram {
  title: string; brief: string; palette: InteriorPalette; spine: number;
  north: Recipe[]; south: Recipe[]; anchor?: Recipe & { width: number };
}
export interface InteriorPlan {
  id: string; title: string; brief: string; palette: InteriorPalette; rooms: PlannedRoom[];
  corridors: PlanRect[]; coreX: number; spine: number;
}
const sage: InteriorPalette = { accent: 0x386c56, fabric: 0x839a87, timber: 0xb99b72, floor: 0xdadfd4, wall: 0xf0eee4 };
const blue: InteriorPalette = { accent: 0x3f6278, fabric: 0x8298a0, timber: 0xb29b7e, floor: 0xd5dfe0, wall: 0xf0f0e9 };
const clay: InteriorPalette = { accent: 0x9b684e, fabric: 0xb89a83, timber: 0xb89565, floor: 0xe6ddcf, wall: 0xf2eee4 };
const olive: InteriorPalette = { accent: 0x69764c, fabric: 0x9ba37e, timber: 0xb5a07d, floor: 0xe0e1d1, wall: 0xf1efe4 };
const r = (kind: RoomKind, title: string, weight = 1): Recipe => ({ kind, title, weight });
export const FLOOR_PROGRAMS: Record<string, FloorProgram[]> = {
  A: [
    { title: '园区会客与品牌展陈', brief: '接待前厅 / 产品展廊 / 咖啡会客', palette: sage, spine: -0.6, anchor: { ...r('exhibition','园区与产品展廊'), width: 9 }, north: [r('reception','服务接待厅',1.3),r('meeting','访客洽谈室')], south: [r('cafe','咖啡会客区',1.3),r('lounge','访客休息室')] },
    { title: '共享办公与企业孵化', brief: '共享工位 / 团队间 / 路演讨论', palette: clay, spine: 0.7, north: [r('work','共享办公一区',1.7),r('meeting','创业团队会议室'),r('studio','小组共创室')], south: [r('work','孵化团队办公',1.8),r('seminar','路演讨论区',1.2),r('cafe','共享茶水间',0.9)] },
    { title: '产品研发与项目协作', brief: '研发工位 / 项目战情 / 测试演示', palette: blue, spine: 0, north: [r('work','产品研发团队',2.0),r('studio','项目战情室',1.3),r('lab','设备测试室',1.1)], south: [r('work','软件研发团队',2.1),r('meeting','迭代评审室',1.2),r('lounge','专注休息区',1.1)] },
    { title: '设计工作室与创意评审', brief: '设计长桌 / 材料样板 / 评审画廊', palette: clay, spine: 1.05, anchor: { ...r('exhibition','设计成果画廊'), width: 8.2 }, north: [r('studio','视觉与交互工作室',1.5),r('library','材料样板室')], south: [r('studio','工业设计工作室',1.5),r('seminar','创意评审室')] },
    { title: '企业运营与综合支持', brief: '运营办公 / 财务档案 / 客服协同', palette: sage, spine: -0.85, north: [r('work','综合运营部',1.6),r('executive','人事与财务室'),r('library','合同与档案室',0.9)], south: [r('work','客户支持中心',1.6),r('meeting','协同会议室'),r('cafe','员工茶水间',0.9)] },
    { title: '技术交流与培训中心', brief: '培训教室 / 研讨空间 / 交流书吧', palette: olive, spine: 0.4, anchor: { ...r('library','技术交流书吧'), width: 8.4 }, north: [r('training','技术培训教室',1.6),r('meeting','讲师准备室')], south: [r('training','产品培训教室',1.4),r('seminar','开放研讨室',1.2)] },
    { title: '管理办公与商务接待', brief: '管理办公室 / 董事会议 / 商务会客', palette: clay, spine: -0.35, north: [r('executive','管理办公室一'),r('executive','管理办公室二'),r('meeting','董事会议室',1.6)], south: [r('work','行政秘书办公',1.2),r('lounge','商务会客厅',1.6),r('dining','商务茶歇区')] },
    { title: '创新中心与员工会客', brief: '创新共创 / 企业阅览 / 员工餐叙', palette: olive, spine: 0.95, anchor: { ...r('lounge','城市会客休闲厅'), width: 9.8 }, north: [r('studio','创新共创中心',1.6),r('library','企业阅览室')], south: [r('dining','员工餐叙区',1.4),r('seminar','创新分享室',1.1)] }
  ],
  B: [
    { title: '运行监控与值守中心', brief: '监控大屏 / 调度席 / 值守交接', palette: blue, spine: -0.65, anchor: { ...r('noc','运行监控指挥厅'), width: 9.2 }, north: [r('meeting','值守交接室'),r('utility','备品与工具间')], south: [r('work','调度支持办公'),r('lounge','值班休息室')] },
    { title: '云计算与算力机房', brief: '计算机柜 / 配电辅助 / 检修准备', palette: blue, spine: 1.0, north: [r('rack','计算资源机房',1.8),r('utility','配电辅助间')], south: [r('rack','存储资源机房',1.6),r('workshop','检修准备室')] },
    { title: '网络通信与灾备中心', brief: '网络机柜 / 灾备阵列 / 通信测试', palette: sage, spine: -1.1, north: [r('rack','网络交换机房',1.5),r('lab','通信测试室')], south: [r('rack','灾备存储机房',1.7),r('noc','灾备监视室',1.1)] },
    { title: '设施运维与系统验证', brief: '系统验证 / 运维工坊 / 技术办公', palette: olive, spine: 0.35, north: [r('lab','系统验证实验室',1.4),r('utility','设施设备间')], south: [r('workshop','设施运维工坊',1.4),r('work','运维工程师办公')] }
  ],
  C: [
    { title: '创客工坊与成果展示', brief: '模型制作 / 样品展陈 / 接待讨论', palette: clay, spine: -0.7, anchor: { ...r('exhibition','创新成果展示厅'), width: 6.8 }, north: [r('workshop','创客模型工坊',1.2),r('reception','创客接待室')], south: [r('studio','创意共创室',1.3),r('cafe','交流茶歇区')] },
    { title: '电子研发与精密测试', brief: '电子工台 / 仪器测试 / 研发办公', palette: blue, spine: 0.75, north: [r('lab','电子研发实验室',1.4),r('lab','精密仪器测试室')], south: [r('work','嵌入式研发办公',1.5),r('meeting','测试评审室')] },
    { title: '智能硬件与样机装配', brief: '样机装配 / 硬件验证 / 产品协作', palette: sage, spine: -0.45, north: [r('workshop','智能硬件装配室',1.6),r('utility','零件与工具室')], south: [r('lab','硬件验证实验室',1.3),r('studio','产品协作工作室')] },
    { title: '材料研究与环境实验', brief: '材料台架 / 环境试验 / 样本记录', palette: olive, spine: 1.1, north: [r('lab','材料研究实验室',1.5),r('utility','实验样本库')], south: [r('lab','环境试验室',1.3),r('library','样本记录与分析室')] },
    { title: '设计验证与联合研究', brief: '联合研究 / 设计验证 / 项目研讨', palette: clay, spine: -1.05, north: [r('studio','设计验证工作室',1.5),r('lab','产品测评室')], south: [r('work','联合研究团队',1.5),r('seminar','项目研讨室')] },
    { title: '学术交流与研究办公', brief: '研究员办公 / 学术研讨 / 专业阅览', palette: blue, spine: 0.2, anchor: { ...r('library','专业文献阅览室'), width: 7.2 }, north: [r('work','研究员办公区',1.3),r('meeting','课题讨论室')], south: [r('seminar','学术交流室',1.3),r('lounge','研究会客室')] }
  ],
  D: [
    { title: '发布报告与活动接待', brief: '报告厅 / 活动前厅 / 展示与后台', palette: clay, spine: -0.6, anchor: { ...r('auditorium','多媒体发布报告厅'), width: 18 }, north: [r('reception','活动签到前厅',1.3),r('exhibition','主题展陈廊')], south: [r('lounge','嘉宾休息室'),r('utility','活动准备间')] },
    { title: '多功能会议与商务配套', brief: '培训会议 / 圆桌研讨 / 商务茶歇', palette: sage, spine: 0.8, north: [r('training','多功能培训厅',1.7),r('meeting','中型会议室',1.2),r('meeting','小型洽谈室')], south: [r('seminar','圆桌研讨厅',1.6),r('dining','商务茶歇区',1.3),r('lounge','会议休息区')] }
  ]
};

const cloneProgram = (p: FloorProgram): FloorProgram => ({
  title: p.title,
  brief: p.brief,
  palette: { ...p.palette },
  spine: p.spine,
  north: p.north.map(item => ({ ...item })),
  south: p.south.map(item => ({ ...item })),
  ...(p.anchor ? { anchor: { ...p.anchor } } : {})
});

const DEFAULT_FLOOR_PROGRAMS: Record<string, FloorProgram[]> = Object.fromEntries(
  Object.entries(FLOOR_PROGRAMS).map(([k, list]) => [k, list.map(cloneProgram)])
);
const customFloorKeys = new Set<string>();

export function registerFloorPrograms(buildingId: string, programs: FloorProgram[]): void {
  FLOOR_PROGRAMS[buildingId] = programs.map(cloneProgram);
}

export function getFloorProgram(buildingId: string, floorIdx: number): FloorProgram | undefined {
  const p = FLOOR_PROGRAMS[buildingId]?.[floorIdx];
  return p ? cloneProgram(p) : undefined;
}

export function setFloorProgram(buildingId: string, floorIdx: number, program: FloorProgram): boolean {
  const list = FLOOR_PROGRAMS[buildingId];
  if (!list || !Number.isInteger(floorIdx) || floorIdx < 0 || floorIdx >= list.length) return false;
  list[floorIdx] = cloneProgram(program);
  customFloorKeys.add(`${buildingId}:${floorIdx}`);
  return true;
}

export function resetFloorProgram(buildingId: string, floorIdx: number): boolean {
  const def = DEFAULT_FLOOR_PROGRAMS[buildingId]?.[floorIdx];
  const list = FLOOR_PROGRAMS[buildingId];
  if (!def || !list) return false;
  list[floorIdx] = cloneProgram(def);
  customFloorKeys.delete(`${buildingId}:${floorIdx}`);
  return true;
}

export function isCustomFloorProgram(buildingId: string, floorIdx: number): boolean {
  return customFloorKeys.has(`${buildingId}:${floorIdx}`);
}

export function createInteriorPlan(b: BuildingCfg, floorIdx: number): InteriorPlan {
  const p = FLOOR_PROGRAMS[b.id]?.[floorIdx];
  if (!p) throw new Error(`Missing interior programme ${b.id}-${floorIdx + 1}`);
  const id = `${b.id}-F${floorIdx + 1}`;
  const inX = b.w / 2 - 0.3, inZ = b.d / 2 - 0.3, coreX = inX - 6.5;
  const left = -inX + 0.32, right = coreX - 2.2, bottom = -inZ + 0.32, top = inZ - 0.32;
  const width = 2.4, spine = p.spine;
  const rooms: PlannedRoom[] = [], corridors: PlanRect[] = [{ x0: right + 0.08, x1: coreX + 0.15, z0: bottom, z1: top }];
  let start = left;
  const add = (recipe: Recipe, rect: PlanRect, side: PlannedRoom['door']['side']) => {
    const x = side === 'east' ? rect.x1 : side === 'west' ? rect.x0 : (rect.x0 + rect.x1) / 2;
    const z = side === 'north' ? rect.z0 : side === 'south' ? rect.z1 : spine;
    const clearance: PlanRect = side === 'east' ? { x0: x - 1.6, x1: x + 0.08, z0: z - 0.86, z1: z + 0.86 } : side === 'west' ? { x0: x - 0.08, x1: x + 1.6, z0: z - 0.86, z1: z + 0.86 } : side === 'north' ? { x0: x - 0.86, x1: x + 0.86, z0: z - 0.08, z1: z + 1.6 } : { x0: x - 0.86, x1: x + 0.86, z0: z - 1.6, z1: z + 0.08 };
    rooms.push({ ...rect, id: `${id}-R${rooms.length + 1}`, kind: recipe.kind, title: recipe.title, door: { x, z, side, width: recipe.kind === 'auditorium' ? 1.5 : 1.05, clearance }, variant: floorIdx });
  };
  if (p.anchor) {
    add(p.anchor, { x0: left, x1: left + p.anchor.width, z0: bottom, z1: top }, 'east');
    start = left + p.anchor.width + width;
    corridors.push({ x0: left + p.anchor.width + 0.08, x1: start - 0.08, z0: bottom, z1: top });
  }
  corridors.push({ x0: p.anchor ? left + p.anchor.width + 0.08 : left, x1: coreX + 0.15, z0: spine - width / 2, z1: spine + width / 2 });
  const wing = (recipes: Recipe[], north: boolean) => {
    const total = recipes.reduce((sum, recipe) => sum + recipe.weight, 0);
    let x = start;
    for (const recipe of recipes) {
      const end = x + (right - start) * recipe.weight / total;
      add(recipe, { x0: x + 0.08, x1: end - 0.08, z0: north ? bottom : spine + width / 2 + 0.06, z1: north ? spine - width / 2 - 0.06 : top }, north ? 'south' : 'north');
      x = end;
    }
  };
  wing(p.north, true); wing(p.south, false);
  return { id, title: p.title, brief: p.brief, palette: p.palette, rooms, corridors, coreX, spine };
}
