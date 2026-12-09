import programs from '../../shared/floor-programs.json';
/** 20层逐层策划的示范室内；固定核心筒与结构边界，空间用途和布局均可追溯。 */
import type { BuildingCfg } from '../config/campus';

export type RoomKind = 'reception' | 'exhibition' | 'cafe' | 'lounge' | 'work' | 'meeting' | 'studio' | 'library' | 'training' | 'executive' | 'lab' | 'workshop' | 'rack' | 'noc' | 'utility' | 'auditorium' | 'dining' | 'seminar';
/** Human-facing programme label, distinct from a room's own title. */
export const ROOM_KIND_LABEL: Record<RoomKind, string> = {
  reception: '接待前厅', exhibition: '展示空间', cafe: '茶歇交流', lounge: '休息区', work: '研发办公',
  meeting: '会议空间', studio: '工作室', library: '阅览与档案', training: '培训空间', executive: '管理办公',
  lab: '实验测试', workshop: '制作工坊', rack: '机房', noc: '监控值守', utility: '设备辅助',
  auditorium: '报告厅', dining: '餐饮区', seminar: '研讨空间'
};
export interface PlanRect { x0: number; x1: number; z0: number; z1: number }
export interface PlannedRoom extends PlanRect {
  id: string; kind: RoomKind; title: string;
  door: { x: number; z: number; side: 'north' | 'south' | 'east' | 'west'; width: number; clearance: PlanRect };
  variant: number;
}
export interface InteriorPalette { accent: number; fabric: number; timber: number; floor: number; wall: number }
export interface Recipe { key?: number; kind: RoomKind; title: string; weight: number }
export interface FloorProgram {
  title: string; brief: string; palette: InteriorPalette; spine: number;
  north: Recipe[]; south: Recipe[]; anchor?: Recipe & { width: number };
}
export interface InteriorPlan {
  id: string; title: string; brief: string; palette: InteriorPalette; rooms: PlannedRoom[];
  corridors: PlanRect[]; coreX: number; spine: number;
}
export const FLOOR_PROGRAMS = programs as Record<string, FloorProgram[]>;

export function elevatorStops(b: BuildingCfg, coreX: number) {
  return [b.d * 0.16, b.d * 0.16 + 2.7].map(z => ({x: coreX + 3.2 + 1.5, z}));
}

export function createInteriorPlan(b: BuildingCfg, floorIdx: number): InteriorPlan {
  const p = (b.programs ?? FLOOR_PROGRAMS[b.id])?.[floorIdx];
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
    rooms.push({ ...rect, id: `${id}-R${recipe.key ?? rooms.length + 1}`, kind: recipe.kind, title: recipe.title, door: { x, z, side, width: recipe.kind === 'auditorium' ? 1.5 : 1.05, clearance }, variant: floorIdx });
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
