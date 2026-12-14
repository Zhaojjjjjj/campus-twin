import { test, expect } from '@playwright/test';

test('连续浏览多层后只缓存当前与最近楼层，重访仍可正常装配', async ({ page }) => {
  test.setTimeout(150000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await page.waitForFunction(() => window.__twin);
  await page.evaluate(() => window.__twin.enterBuilding('A'));

  for (const index of [0, 1, 2, 3, 4]) {
    await page.evaluate(floor => window.__twin.enterFloor(floor), index);
    await expect.poll(() => page.evaluate(() => window.__twin.context.floorIdx), { timeout: 20000 }).toBe(index);
    expect(
      await page.evaluate(() => {
        const building = window.__twin.buildings.find(item => item.cfg.id === 'A');
        return building.floors.filter(Boolean).length;
      }),
    ).toBeLessThanOrEqual(2);
  }

  await page.evaluate(() => window.__twin.enterFloor(0));
  await expect.poll(() => page.evaluate(() => window.__twin.context.floorIdx), { timeout: 20000 }).toBe(0);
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

test('楼层逐出后真实指针拾取不会访问空缓存槽', async ({ page }) => {
  test.setTimeout(60000);
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto('/');
  await page.waitForFunction(() => window.__twin);
  await page.evaluate(() => window.__twin.enterBuilding('A'));

  for (const index of [0, 1, 2, 3, 4, 0]) {
    await page.evaluate(floor => window.__twin.enterFloor(floor), index);
    await expect.poll(() => page.evaluate(() => window.__twin.context.floorIdx), { timeout: 10000 }).toBe(index);
  }

  const canvas = page.locator('#scene');
  const bounds = await canvas.boundingBox();
  expect(bounds).not.toBeNull();
  const x = bounds!.x + bounds!.width / 2;
  const y = bounds!.y + bounds!.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.click(x, y);
  await page.mouse.dblclick(x, y);
  expect(errors).toEqual([]);
});
