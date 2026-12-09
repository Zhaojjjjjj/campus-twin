import { test, expect } from '@playwright/test';

test('连续浏览多层后只缓存当前与最近楼层，重访仍可正常装配', async ({ page }) => {
  test.setTimeout(60000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await page.waitForFunction(() => window.__twin);
  await page.evaluate(() => window.__twin.enterBuilding('A'));

  for (const index of [0, 1, 2, 3, 4]) {
    await page.evaluate(floor => window.__twin.enterFloor(floor), index);
    await expect.poll(() => page.evaluate(() => window.__twin.context.floorIdx)).toBe(index);
    expect(
      await page.evaluate(() => {
        const building = window.__twin.buildings.find(item => item.cfg.id === 'A');
        return building.floors.filter(Boolean).length;
      }),
    ).toBeLessThanOrEqual(2);
  }

  await page.evaluate(() => window.__twin.enterFloor(0));
  await expect.poll(() => page.evaluate(() => window.__twin.context.floorIdx)).toBe(0);
  expect(
    await page.evaluate(() => {
      const building = window.__twin.buildings.find(item => item.cfg.id === 'A');
      return {
        loaded: building.floors.filter(Boolean).length,
        assets: building.floors[0].assets.length,
        visible: building.floors[0].group.visible,
      };
    }),
  ).toMatchObject({ loaded: 2, visible: true });
  expect(errors).toEqual([]);
});
