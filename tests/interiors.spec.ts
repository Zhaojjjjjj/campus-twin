import { test, expect } from '@playwright/test';

test('20层均有独立空间方案且不是同一布局换色', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__twin?.buildings));
  const floors = await page.evaluate(() => window.__twin.buildings!.flatMap(b => b.floors.map((floor, index) => {
    const plan = floor.group.userData.interiorPlan;
    return { building: b.cfg.id, floor: index + 1, title: plan?.title ?? '', signature: plan ? JSON.stringify(plan.rooms.map((r: { kind: string; x0: number; x1: number; z0: number; z1: number }) => [r.kind, r.x0, r.x1, r.z0, r.z1])) : '', rooms: plan?.rooms.length ?? 0 };
  })));
  expect(floors).toHaveLength(20);
  expect(new Set(floors.map(f => f.title)).size).toBe(20);
  expect(new Set(floors.map(f => f.signature)).size).toBe(20);
  for (const floor of floors) expect(floor.rooms, `${floor.building}-${floor.floor}没有完整房间`).toBeGreaterThanOrEqual(4);
});

test('每层家具均在所属房间内并为门口与主通道留空', async ({ page }) => {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__twin?.buildings));
  const result = await page.evaluate(() => {
    const issues: string[] = []; let objects = 0; let checked = 0;
    for (const b of window.__twin.buildings!) for (const [index, floor] of b.floors.entries()) {
      const plan = floor.group.userData.interiorPlan;
      const furniture = floor.group.userData.furniturePlacements;
      if (!plan || !Array.isArray(furniture)) { issues.push(`${b.cfg.id}-${index + 1}:未提供可核验布局`); continue; }
      checked++;
      for (const p of furniture) {
        objects++;
        const r = plan.rooms.find((room: { id: string }) => room.id === p.roomId);
        if (!r || p.x - p.w / 2 < r.x0 + 0.08 || p.x + p.w / 2 > r.x1 - 0.08 || p.z - p.d / 2 < r.z0 + 0.08 || p.z + p.d / 2 > r.z1 - 0.08) issues.push(`${b.cfg.id}-${index + 1}:${p.kind}越出房间`);
        if (r && p.blocking !== false) {
          const c = r.door.clearance;
          if (p.x + p.w / 2 > c.x0 && p.x - p.w / 2 < c.x1 && p.z + p.d / 2 > c.z0 && p.z - p.d / 2 < c.z1) issues.push(`${b.cfg.id}-${index + 1}:${p.kind}挡门`);
        }
      }
    }
    return { issues, objects, checked };
  });
  expect(result.checked).toBe(20);
  expect(result.objects).toBeGreaterThan(300);
  expect(result.issues).toEqual([]);
});
