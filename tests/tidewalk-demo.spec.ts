import { expect, test, type Page } from '@playwright/test';

const origin = 'http://127.0.0.1:5185';
const outsideRequests = new WeakMap<Page, string[]>();

async function openDemo(page: Page) {
  await page.goto('/tidewalk/');
  await expect(page.locator('.terrain-texture')).toHaveAttribute('data-rendered', 'true');
}

test.beforeEach(async ({ page }) => {
  const unexpected: string[] = [];
  outsideRequests.set(page, unexpected);
  page.on('request', request => {
    if (new URL(request.url()).origin !== origin) unexpected.push(request.url());
  });
  await openDemo(page);
});

test.afterEach(async ({ page }) => {
  expect(outsideRequests.get(page)).toEqual([]);
});

test('通过仓库现有 Vite 服务从 /tidewalk/ 独立打开演示', async ({ page }) => {
  await expect(page).toHaveURL(/\/tidewalk\/$/);
  await expect(page).toHaveTitle('Tidewalk · 潮间');
  await expect(page.locator('body')).not.toContainText('园区数字孪生');
});

test('shows six matching example places and explicitly simulated conditions', async ({ page }) => {
  await expect(page.locator('.place-card')).toHaveCount(6);
  await expect(page.locator('[data-testid="map-canvas"] .map-marker')).toHaveCount(6);
  await expect(page.locator('.map-kicker')).toHaveText('地点示意图');
  await expect(page.locator('.live-label')).toContainText('示例海况');
  await expect(page.locator('.tide-curve')).toHaveAttribute('aria-label', /模拟潮汐曲线/);
  await expect(page.locator('.data-disclaimer').first()).toContainText('模拟潮汐');
  await expect(page.locator('.record-source')).toContainText('演示数据');
});

test('filters and searches places, navigates map controls, and switches views', async ({ page }) => {
  await page.locator('[data-filter="tidepool"]').click();
  await expect(page.locator('.place-card:visible')).toHaveCount(1);
  await expect(page.locator('.place-card:visible').first()).toContainText('白沙湾潮池');
  await page.locator('[data-filter="all"]').click();

  await page.getByRole('button', { name: '搜索地点' }).click();
  await page.getByRole('searchbox', { name: '搜索海岸地点' }).fill('盐沼');
  await expect(page.locator('.place-card:visible')).toHaveCount(1);
  await expect(page.locator('.place-card:visible').first()).toContainText('盐沼边缘');
  await page.getByRole('button', { name: '取消' }).click();

  const canvas = page.locator('[data-testid="map-canvas"]');
  await page.getByRole('button', { name: '放大地图' }).click();
  await expect(canvas).not.toHaveAttribute('data-zoom', '1');
  await page.getByRole('button', { name: '重置地图方向' }).click();
  await expect(canvas).toHaveAttribute('data-zoom', '1');

  await page.getByRole('button', { name: '我的足迹' }).click();
  await expect(page.locator('[data-view="footprints"]')).toBeVisible();
  await page.getByRole('button', { name: '护照' }).click();
  await expect(page.locator('[data-view="passport"]')).toBeVisible();
});

test('selects a place consistently in the map and detail, then returns to its card', async ({ page }) => {
  const card = page.getByRole('button', { name: '打开白沙湾潮池详情' });
  await card.click();

  const detail = page.locator('[data-view="place"]');
  await expect(detail.locator('[data-place-detail-title]')).toHaveText('白沙湾潮池');
  await expect(detail.locator('[data-place-distance]')).toHaveText('2.4');
  await expect(detail.locator('[data-place-tide]')).toHaveText('0.6');
  await expect(detail.locator('[data-place-advice]')).toContainText('退潮');
  await expect(page.locator('[data-map-place="white-sand"]')).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.map-selection')).toContainText('白沙湾潮池');

  await page.getByRole('button', { name: '返回附近地点' }).click();
  await expect(page.locator('[data-view="explore"]')).toBeVisible();
  await expect(card).toHaveAttribute('aria-pressed', 'true');
});

test('saves a selected place and its details as a browser-local footprint', async ({ page }) => {
  await page.getByRole('button', { name: '打开白沙湾潮池详情' }).click();
  await page.getByRole('button', { name: /记录这里的足迹/ }).click();

  const dialog = page.locator('[data-testid="log-dialog"]');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('[name="place"]')).toHaveValue('白沙湾潮池');
  await expect(dialog.locator('[name="distance"]')).toHaveValue('2.4');
  await page.getByRole('button', { name: '保存记录' }).click();

  await expect(page.locator('[data-view="footprints"]')).toBeVisible();
  const savedRow = page.locator('[data-user-log]');
  await expect(savedRow).toHaveCount(1);
  await expect(savedRow.first()).toContainText('白沙湾潮池');
  await expect(savedRow.first()).toContainText('2.4 公里');
  const stored = await page.evaluate(() => Object.entries(localStorage)
    .filter(([key]) => key.startsWith('tidewalk:logs:v2:'))
    .map(([, value]) => JSON.parse(value)));
  expect(stored).toHaveLength(1);
  expect(stored[0]).toMatchObject({ place: '白沙湾潮池', distance: 2.4, tide: 0.6 });
});

test('keeps a custom saved footprint available after a page refresh', async ({ page }) => {
  await page.getByRole('button', { name: '记录足迹' }).click();
  const dialog = page.locator('[data-testid="log-dialog"]');
  await dialog.locator('[name="place"]').fill('北礁步行点');
  await dialog.locator('[name="distance"]').fill('3.1');
  await dialog.locator('[name="tide"]').fill('1.25');
  await page.getByRole('button', { name: '保存记录' }).click();

  await expect(page.getByTestId('distance-total')).toHaveText('189.1');
  await page.reload();
  await expect(page.locator('.terrain-texture')).toHaveAttribute('data-rendered', 'true');
  await page.getByRole('button', { name: '我的足迹' }).click();

  const savedRow = page.locator('[data-user-log]');
  await expect(savedRow).toHaveCount(1);
  await expect(savedRow.first()).toContainText('北礁步行点');
  await expect(savedRow.first()).toContainText('3.1 公里 · 1.25 米');
  await expect(page.getByTestId('distance-total')).toHaveText('189.1');
});

test('supports recording and retaining a footprint while the loaded demo is offline', async ({ page }) => {
  await page.context().setOffline(true);
  expect(await page.evaluate(() => navigator.onLine)).toBe(false);

  await page.getByRole('button', { name: '打开白沙湾潮池详情' }).click();
  await expect(page.locator('[data-place-detail-title]')).toHaveText('白沙湾潮池');
  await page.getByRole('button', { name: /记录这里的足迹/ }).click();
  await page.getByRole('button', { name: '保存记录' }).click();
  await expect(page.locator('[data-user-log]')).toContainText('白沙湾潮池');

  await page.context().setOffline(false);
  await page.reload();
  await expect(page.locator('.terrain-texture')).toHaveAttribute('data-rendered', 'true');
  await page.getByRole('button', { name: '我的足迹' }).click();
  await expect(page.locator('[data-user-log]')).toContainText('白沙湾潮池');
});

test('works on a 375px phone without horizontal overflow', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await page.reload();
  await expect(page.locator('.terrain-texture')).toHaveAttribute('data-rendered', 'true');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  await page.getByRole('button', { name: '打开白沙湾潮池详情' }).click();
  await expect(page.locator('[data-place-detail-title]')).toHaveText('白沙湾潮池');
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
});
