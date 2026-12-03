import { test, expect } from '@playwright/test';
import * as THREE from 'three';
import { CAMPUS } from '../src/config/campus';
import { createInteriorPlan } from '../src/world/interior-plan';
import { furnishRoom } from '../src/world/interior-furniture';

test('98个功能房间的实体陈设不越界、不挡门、占地不重叠', () => {
  let count = 0, rooms = 0; const kinds = new Set<string>();
  for (const b of CAMPUS.buildings) for (let f = 0; f < b.floors; f++) {
    const plan = createInteriorPlan(b, f);
    for (const room of plan.rooms) {
      const furnished = furnishRoom(room, plan.palette); rooms++; kinds.add(room.kind);
      const actual = new THREE.Box3().setFromObject(furnished.group);
      expect(actual.min.x, room.id).toBeGreaterThanOrEqual(room.x0 + .08);
      expect(actual.max.x, room.id).toBeLessThanOrEqual(room.x1 - .08);
      expect(actual.min.z, room.id).toBeGreaterThanOrEqual(room.z0 + .08);
      expect(actual.max.z, room.id).toBeLessThanOrEqual(room.z1 - .08);
      expect(furnished.placements.length, `${room.id}为空房`).toBeGreaterThanOrEqual(3);
      for (const [i,p] of furnished.placements.entries()) {
        count++;
        const c = room.door.clearance;
        if (p.blocking !== false) expect(p.x + p.w / 2 > c.x0 && p.x - p.w / 2 < c.x1 && p.z + p.d / 2 > c.z0 && p.z - p.d / 2 < c.z1, `${room.id}:${p.kind}挡门`).toBe(false);
        for (const q of furnished.placements.slice(i+1)) if (p.blocking !== false && q.blocking !== false) {
          expect(p.x+p.w/2>q.x-q.w/2+.02&&p.x-p.w/2<q.x+q.w/2-.02&&p.z+p.d/2>q.z-q.d/2+.02&&p.z-p.d/2<q.z+q.d/2-.02,`${room.id}:${p.kind}/${q.kind}重叠`).toBe(false);
        }
      }
    }
  }
  expect(rooms).toBe(98);
  expect(kinds.size).toBe(18);
  expect(count).toBeGreaterThan(800);
});

test('跨通道的大房间两侧都有实际功能陈设', () => {
  for (const b of CAMPUS.buildings) for (let f = 0; f < b.floors; f++) {
    const plan = createInteriorPlan(b, f);
    for (const room of plan.rooms.filter(r => ['east', 'west'].includes(r.door.side))) {
      const furnished = furnishRoom(room, plan.palette);
      for (const bay of furnished.group.userData.furnitureBays) {
        if ((bay.x1 - bay.x0) * (bay.z1 - bay.z0) < 30) continue;
        const useful = furnished.placements.filter(p => p.blocking !== false && p.kind !== 'plant' && p.x >= bay.x0 && p.x <= bay.x1 && p.z >= bay.z0 && p.z <= bay.z1);
        expect(useful.length, `${room.id}的一侧仍是空房`).toBeGreaterThanOrEqual(3);
      }
    }
  }
});

test('大面积会客、阅览、展陈和实验空间有相应容量', () => {
  for (const b of CAMPUS.buildings) for (let f = 0; f < b.floors; f++) {
    const plan = createInteriorPlan(b, f);
    for (const room of plan.rooms) {
      const area = (room.x1-room.x0)*(room.z1-room.z0);
      const furnished = furnishRoom(room, plan.palette);
      const count = (text: string) => furnished.placements.filter(p => p.kind.includes(text)).length;
      if (room.kind === 'lounge' && area > 120) expect(count('upholstered-seating-group'), room.id).toBeGreaterThanOrEqual(2);
      if (room.kind === 'library' && area > 100) expect(count('reading-table'), room.id).toBeGreaterThanOrEqual(2);
      if (room.kind === 'exhibition' && area > 100) expect(count('model-plinth'), room.id).toBeGreaterThanOrEqual(6);
      if (room.kind === 'lab' && area > 90) expect(count('workbench'), room.id).toBeGreaterThanOrEqual(3);
      if (room.kind === 'workshop' && area > 90) expect(count('worktable'), room.id).toBeGreaterThanOrEqual(3);
    }
  }
});

test('样本、备品与活动准备间的模型符合房间用途', () => {
  for (const b of CAMPUS.buildings) for (let f = 0; f < b.floors; f++) {
    const plan = createInteriorPlan(b, f);
    for (const room of plan.rooms.filter(r => r.kind === 'utility' && /样本|零件|备品|活动/.test(r.title))) {
      const kinds = furnishRoom(room, plan.palette).placements.map(p => p.kind);
      expect(kinds, room.id).not.toContain('facility-pump-pipework');
      if (/样本/.test(room.title)) expect(kinds.some(k => k.includes('sample-storage')), room.id).toBe(true);
      if (/零件|备品/.test(room.title)) expect(kinds.some(k => k.includes('parts-storage')), room.id).toBe(true);
      if (/活动/.test(room.title)) expect(kinds.some(k => k.includes('backstage')), room.id).toBe(true);
    }
  }
});
