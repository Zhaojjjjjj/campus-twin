import { expect, test } from '@playwright/test';

test.describe('Tidewalk 海岸探索 demo', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/tidewalk/');
  });

  test('首屏展示地图、潮汐和护照记录', async ({ page }) => {
    await expect(page).toHaveTitle(/Tidewalk/);
    await expect(page.locator('[data-testid="map-canvas"]')).toBeVisible();
    await expect(page.locator('.eyebrow.light')).toHaveText('海岸实地日志');
    await expect(page.locator('.well-header .eyebrow')).toHaveText('实时潮汐 · 南岬');
    await expect(page.locator('[data-testid="passport-card"] .passport-micro')).toHaveText('海岸日志 · 潮汐手记 · 探索档案');
    await expect(page.getByRole('heading', { name: '潮间' })).toBeVisible();
    await expect(page.getByText('下一次满潮')).toBeVisible();
    await expect(page.getByRole('heading', { name: '探索护照', exact: true })).toBeVisible();
    await expect(page.locator('.place-card')).toHaveCount(6);
    await expect(page.locator('[data-testid="passport-card"]')).toBeVisible();
  });

  test('可以筛选地点并用搜索定位', async ({ page }) => {
    await page.locator('[data-filter="tidepool"]').click();
    await expect(page.locator('[data-place-type="tidepool"]')).toHaveCount(1);
    await expect(page.locator('[data-place-type="beach"]:visible')).toHaveCount(0);

    await page.locator('.search-button').click();
    await page.getByPlaceholder('搜索海岸地点').fill('白沙湾');
    await expect(page.locator('.place-card:visible h3')).toHaveText('白沙湾潮池');
    await expect(page.locator('.place-card:visible')).toHaveCount(1);
  });

  test('地图控件、标签导航和新增足迹可操作', async ({ page }) => {
    await page.getByRole('button', { name: '放大地图' }).click();
    await expect(page.locator('[data-testid="map-canvas"]')).toHaveAttribute('data-zoom', '1.2');
    await page.getByRole('button', { name: '我的足迹' }).click();
    await expect(page.getByRole('heading', { name: '我的足迹' })).toBeVisible();

    await page.getByRole('button', { name: '记录足迹' }).click();
    await page.getByLabel('地点名称').fill('月牙岬');
    await page.getByLabel('步行距离').fill('6.8');
    await page.getByRole('button', { name: '保存记录' }).click();
    await expect(page.getByText('月牙岬')).toBeVisible();
    await expect(page.locator('[data-testid="log-list"] .log-entry').first()).toContainText('6.8 公里');
    await expect(page.getByText('已加入你的足迹')).toBeVisible();
  });

  test('375px 手机上不产生横向溢出', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.reload();
    await expect(page.locator('body')).toHaveCSS('overflow-x', 'hidden');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
    await expect(page.getByRole('button', { name: '探索', exact: true })).toBeVisible();
    await expect(page.locator('.nav-search')).toBeVisible();
  });

  test('海岸地图位于页面顶部且没有被内容面板遮挡', async ({ page }) => {
    await page.evaluate(() => window.scrollTo(0, 0));
    const layout = await page.evaluate(() => {
      const map = document.querySelector('.canopy')!.getBoundingClientRect();
      const sheet = document.querySelector('.sheet')!.getBoundingClientRect();
      const point = document.elementFromPoint(innerWidth / 2, 140);
      return { mapTop: map.top, sheetTop: sheet.top, visibleMap: Boolean(point?.closest('.canopy')) };
    });
    expect(layout.mapTop).toBe(0);
    expect(layout.sheetTop).toBeGreaterThan(240);
    expect(layout.visibleMap).toBe(true);
    await expect(page.locator('.nav-item svg')).toHaveCount(3);
  });

  test('地点选中与空搜索结果提供清晰反馈', async ({ page }) => {
    await page.getByRole('button', { name: '查看白沙湾潮池', exact: true }).click();
    await expect(page.locator('.map-selection')).toContainText('白沙湾潮池');
    await page.locator('.search-button').click();
    await page.getByPlaceholder('搜索海岸地点').fill('不存在的海岸');
    await expect(page.locator('.place-empty')).toBeVisible();
    await expect(page.locator('.result-count').first()).toContainText('0');
  });

  test('375px 下地图、导航和记录窗口均可正常操作', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.reload();
    await expect(page.locator('.canopy')).toBeInViewport();
    await page.getByRole('button', { name: '放大地图' }).click();
    await expect(page.locator('[data-testid="map-canvas"]')).toHaveAttribute('data-zoom', '1.2');
    await page.getByRole('button', { name: '记录足迹', exact: true }).click();
    await page.getByRole('button', { name: '关闭记录窗口' }).click();
    await expect(page.locator('.log-dialog')).not.toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(375);
  });

  test('不请求外部服务且无浏览器运行错误', async ({ page }) => {
    const errors: string[] = [];
    const external: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => {
      if (/^https?:/.test(request.url()) && new URL(request.url()).hostname !== '127.0.0.1') external.push(request.url());
    });
    await page.reload();
    await expect(page.locator('[data-testid="passport-card"]')).toBeVisible();
    expect(errors).toEqual([]);
    expect(external).toEqual([]);
  });

  test('地点信息保持可读字号，地形不是空白底色', async ({ page }) => {
    await expect(page.locator('.terrain-texture')).toHaveAttribute('data-rendered', 'true');
    for (const width of [1440, 375]) {
      await page.setViewportSize({ width, height: 960 });
      const sizes = await page.evaluate(() => ({
        title: parseFloat(getComputedStyle(document.querySelector('.place-info h3')!).fontSize),
        description: parseFloat(getComputedStyle(document.querySelector('.place-info > p')!).fontSize),
      }));
      expect(sizes.title).toBeGreaterThanOrEqual(14);
      expect(sizes.description).toBeGreaterThanOrEqual(11);
    }
    const terrain = await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>('.terrain-texture')!;
      const ctx = canvas.getContext('2d')!;
      return {
        sea: [...ctx.getImageData(100, 100, 1, 1).data],
        land: [...ctx.getImageData(1700, 100, 1, 1).data],
      };
    });
    expect(terrain.sea).not.toEqual(terrain.land);
    expect(terrain.sea[3]).toBe(255);
  });
  test('附近地点整行都能打开详情并返回', async ({ page }) => {
    const names = await page.locator('.place-card').evaluateAll(cards =>
      cards.map(card => card.getAttribute('data-place-name')!),
    );
    for (const name of names) {
      await page.getByRole('button', { name: `打开${name}详情` }).click();
      await expect(page.locator('[data-view="place"]')).toBeVisible();
      await expect(page.locator('[data-place-detail-title]')).toHaveText(name);
      await page.getByRole('button', { name: '返回附近地点' }).click();
      await expect(page.locator('[data-view="explore"]')).toBeVisible();
    }
  });

  test('地图上的六个地点标记都能打开对应详情', async ({ page }) => {
    const markers = page.locator('.map-marker');
    await expect(markers).toHaveCount(6);
    await page.getByRole('button', { name: '打开地点：石门湾' }).click();
    await expect(page.locator('[data-place-detail-title]')).toHaveText('石门湾');
    await expect(page.locator('[data-view="place"]')).toBeVisible();
  });

  test('地图默认倍率可拖动且地图内容不会露出空白', async ({ page }) => {
    const map = page.locator('.canopy');
    const scene = page.locator('.map-scene');
    const box = await map.boundingBox();
    expect(box).not.toBeNull();
    const before = await scene.evaluate(element => getComputedStyle(element).transform);
    await page.mouse.move(box!.x + box!.width * 0.55, box!.y + box!.height * 0.72);
    await page.mouse.down();
    await page.mouse.move(box!.x + box!.width * 0.63, box!.y + box!.height * 0.78, { steps: 3 });
    await page.mouse.up();
    const after = await scene.evaluate(element => getComputedStyle(element).transform);
    expect(after).not.toBe(before);
    await expect(page.locator('[data-testid="map-canvas"]')).toHaveAttribute('data-zoom', '1');
    const bounds = await page.evaluate(() => {
      const canopy = document.querySelector('.canopy')!.getBoundingClientRect();
      const scene = document.querySelector('.map-scene')!.getBoundingClientRect();
      return { covered: scene.left <= canopy.left + 1 && scene.top <= canopy.top + 1 && scene.right >= canopy.right - 1 && scene.bottom >= canopy.bottom - 1 };
    });
    expect(bounds.covered).toBe(true);
  });

});
