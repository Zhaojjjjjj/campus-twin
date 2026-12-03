import { test, expect } from '@playwright/test';
import { CAMPUS } from '../src/config/campus';
import { createInteriorPlan } from '../src/world/interior-plan';

const plans = CAMPUS.buildings.flatMap(building => Array.from({ length: building.floors }, (_, floor) => ({ building, plan: createInteriorPlan(building, floor) })));
const overlap = (a: {x0:number;x1:number;z0:number;z1:number}, b: {x0:number;x1:number;z0:number;z1:number}) => a.x1 > b.x0 + .01 && a.x0 < b.x1 - .01 && a.z1 > b.z0 + .01 && a.z0 < b.z1 - .01;

test('20层方案均完整，房间不重叠、不占通道、门口连通', () => {
  expect(plans).toHaveLength(20);
  const signatures = new Set<string>();
  for (const {building,plan} of plans) {
    expect(plan.rooms.length).toBeGreaterThanOrEqual(4);
    signatures.add(JSON.stringify(plan.rooms.map(r => [r.kind,r.x0,r.x1,r.z0,r.z1])));
    for (const [i,room] of plan.rooms.entries()) {
      expect(room.x1-room.x0,room.id).toBeGreaterThan(4);
      expect(room.z1-room.z0,room.id).toBeGreaterThan(5);
      expect(room.x0).toBeGreaterThan(-building.w/2);
      expect(room.z1).toBeLessThan(building.d/2);
      for(const other of plan.rooms.slice(i+1)) expect(overlap(room,other),`${room.id}与${other.id}重叠`).toBe(false);
      for(const corridor of plan.corridors)expect(overlap(room,corridor),`${room.id}占通道`).toBe(false);
      const d=room.door;
      const outside={x:d.x+(d.side==='east'?.5:d.side==='west'?-.5:0),z:d.z+(d.side==='south'?.5:d.side==='north'?-.5:0)};
      expect(plan.corridors.some(c=>outside.x>=c.x0&&outside.x<=c.x1&&outside.z>=c.z0&&outside.z<=c.z1),`${room.id}门口未连通`).toBe(true);
    }
  }
  expect(signatures.size).toBe(20);
});
