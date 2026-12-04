import { expect, test } from '@playwright/test';

test.describe('Tidewalk 海岸探索 demo', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/tidewalk/');
  });

  test('首屏展示地图、潮汐和护照记录', async ({ page }) => {
    await expect(page).toHaveTitle(/Tidewalk/);
    await expect(page.locator('[data-testid="map-canvas"]')).toBeVisible();
    await expect(page.locator('.map-headline')).toContainText('南岬海岸');
    await expect(page.locator('.floating-nav')).toBeVisible();
    await expect(page.getByRole('heading', { name: '南岬海岸', exact: true })).toBeVisible();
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

  test('桌面版海图与图册分屏，图册可独立滚动', async ({ page }) => {
    const layout = await page.evaluate(() => {
      const map = document.querySelector('.canopy')!.getBoundingClientRect();
      const sheet = document.querySelector('.sheet')!.getBoundingClientRect();
      const app = document.querySelector('.app-shell')!.getBoundingClientRect();
      return { mapLeft: map.left, mapRight: map.right, mapHeight: map.height, sheetLeft: sheet.left, sheetTop: sheet.top, sheetHeight: sheet.height, appHeight: app.height, columns: getComputedStyle(document.querySelector('.app-shell')!).gridTemplateColumns };
    });
    expect(layout.mapLeft).toBe(0);
    expect(layout.mapHeight).toBe(layout.appHeight);
    expect(layout.sheetLeft).toBe(layout.mapRight);
    expect(layout.sheetTop).toBe(0);
    expect(layout.sheetHeight).toBe(layout.appHeight);
    expect(layout.columns).not.toBe('none');
    await expect(page.locator('.nav-item svg')).toHaveCount(3);
  });

  test('地点选中与空搜索结果提供清晰反馈', async ({ page }) => {
    await page.getByRole('button', { name: '打开白沙湾潮池详情', exact: true }).click();
    await expect(page.locator('.map-selection')).toContainText('白沙湾潮池');
    await page.getByRole('button', { name: '返回附近地点' }).click();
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
        description: parseFloat(getComputedStyle(document.querySelector('.place-info > .place-description')!).fontSize),
      }));
      expect(sizes.title).toBeGreaterThanOrEqual(14);
      expect(sizes.description).toBeGreaterThanOrEqual(10);
    }
    const terrain = await page.evaluate(() => {
      const canvas = document.querySelector<HTMLCanvasElement>('.terrain-texture')!;
      const ctx = canvas.getContext('2d')!;
      return {
        sea: [...ctx.getImageData(Math.floor(canvas.width * .08), Math.floor(canvas.height * .08), 1, 1).data],
        land: [...ctx.getImageData(Math.floor(canvas.width * .94), Math.floor(canvas.height * .12), 1, 1).data],
      };
    });
    expect(terrain.sea).not.toEqual(terrain.land);
    expect(terrain.sea[3]).toBe(255);
    expect(terrain.land[3]).toBe(255);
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
    const labels = await markers.evaluateAll(items => items.map(item => item.getAttribute('aria-label')!));
    for (const label of labels) {
      await page.getByRole('button', { name: label, exact: true }).click();
      await expect(page.locator('[data-place-detail-title]')).toHaveText(label.replace('打开地点：', ''));
    }
    const firstMarker = page.getByRole('button', { name: labels[0], exact: true });
    await firstMarker.focus();
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-place-detail-title]')).toHaveText('白沙湾潮池');

  });

  test('地图默认倍率可拖动且地图内容不会露出空白', async ({ page }) => {
    for (const width of [1440, 375]) {
      await page.setViewportSize({ width, height: width === 1440 ? 960 : 812 });
      await page.reload();
      const map = page.locator('.canopy');
      await map.scrollIntoViewIfNeeded();
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      const scene = page.locator('.map-scene');
      const box = await map.boundingBox();
      expect(box).not.toBeNull();
      const before = await scene.evaluate(element => getComputedStyle(element).transform);
      await page.mouse.move(box!.x + box!.width * 0.7, box!.y + box!.height * 0.6);
      await page.mouse.down();
      await page.mouse.move(box!.x + box!.width * 0.78, box!.y + box!.height * 0.67, { steps: 3 });
      await page.mouse.up();
      await expect.poll(() => scene.evaluate(element => getComputedStyle(element).transform)).not.toBe(before);
      await expect(page.locator('[data-testid="map-canvas"]')).toHaveAttribute('data-zoom', '1');
      const bounds = await page.evaluate(() => {
        const canopy = document.querySelector('.canopy')!.getBoundingClientRect();
        const scene = document.querySelector('.map-scene')!.getBoundingClientRect();
        return { covered: scene.left <= canopy.left + 1 && scene.top <= canopy.top + 1 && scene.right >= canopy.right - 1 && scene.bottom >= canopy.bottom - 1 };
      });
      expect(bounds.covered).toBe(true);
    }
  });

  test('地图靠岸提示可打开详情并预填足迹', async ({ page }) => {
    await page.getByRole('button', { name: '打开当前靠岸地点详情' }).click();
    await expect(page.locator('[data-place-detail-title]')).toHaveText('灯塔回环步道');
    await page.getByRole('button', { name: '记录这里的足迹' }).click();
    await expect(page.locator('.log-dialog')).toBeVisible();
    await expect(page.getByLabel('地点名称')).toHaveValue('灯塔回环步道');
    await expect(page.getByLabel('步行距离')).toHaveValue('7.2');
  });
  test('地点列表会按顺序轻柔入场，筛选后重播动效', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.reload();
    const cards = page.locator('.place-card');
    const first = await cards.nth(0).evaluate(element => ({ name: getComputedStyle(element).animationName, delay: getComputedStyle(element).animationDelay }));
    const second = await cards.nth(1).evaluate(element => ({ name: getComputedStyle(element).animationName, delay: getComputedStyle(element).animationDelay }));
    expect(first.name).toBe('place-stagger');
    expect(second.name).toBe('place-stagger');
    expect(first.delay).not.toBe(second.delay);

    await page.locator('[data-filter="tidepool"]').click();
    await expect.poll(() => cards.first().evaluate(element => getComputedStyle(element).animationName)).toBe('place-stagger');
  });

  test('内容进入视口时显现，地形绘制包含等高线层', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.reload();
    await expect(page.locator('.tide-well')).toHaveClass(/reveal-on-scroll/);
    await expect(page.locator('.terrain-texture')).toHaveAttribute('data-topography', 'rendered');

    const passport = page.locator('.passport-card').first();
    await expect(passport).not.toHaveClass(/is-revealed/);
    await passport.scrollIntoViewIfNeeded();
    await expect(passport).toHaveClass(/is-revealed/);
  });

  test('保存足迹时累计里程递增并最终准确', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.reload();
    await page.getByRole('button', { name: '记录足迹' }).click();
    await page.getByLabel('地点名称').fill('海风步道');
    await page.getByLabel('步行距离').fill('6.8');
    await page.getByRole('button', { name: '保存记录' }).click();

    await expect(page.locator('[data-testid="distance-total"]')).toHaveAttribute('data-counting', 'true');
    await expect(page.locator('[data-testid="distance-total"]')).toHaveText('192.8', { timeout: 2000 });
    await expect(page.locator('[data-testid="distance-total"]')).not.toHaveAttribute('data-counting', 'true');
  });
  test('减少动态效果设置下直接显示内容与里程结果', async ({ page }) => {
    await expect(page.locator('.place-card').first()).not.toHaveClass(/place-card-enter/);
    await expect(page.locator('.tide-well')).toHaveClass(/is-revealed/);

    await page.getByRole('button', { name: '记录足迹' }).click();
    await page.getByLabel('地点名称').fill('静海步道');
    await page.getByLabel('步行距离').fill('2.5');
    await page.getByRole('button', { name: '保存记录' }).click();
    await expect(page.locator('[data-testid="distance-total"]')).toHaveText('188.5');
    await expect(page.locator('[data-testid="distance-total"]')).not.toHaveAttribute('data-counting', 'true');
  });

  test('海图地形与标记共用等比例坐标，桌面和手机圆点不变形', async ({ page }) => {
    for (const width of [1440, 375]) {
      await page.setViewportSize({ width, height: width === 1440 ? 960 : 812 });
      await page.reload();
      const geometry = await page.evaluate(() => {
        const svg = document.querySelector<SVGSVGElement>('.terrain-map')!;
        const matrix = svg.getScreenCTM()!;
        const canvas = document.querySelector<HTMLCanvasElement>('.terrain-texture')!;
        const rect = canvas.getBoundingClientRect();
        const circle = document.querySelector('.marker-ring')!.getBoundingClientRect();
        return {
          distortion: Math.abs(matrix.a / matrix.d - 1),
          terrainDistortion: Math.abs((rect.width / rect.height) / (canvas.width / canvas.height) - 1),
          markerDistortion: Math.abs(circle.width / circle.height - 1),
          layerOffset: Math.hypot(matrix.e - rect.left, matrix.f - rect.top),
        };
      });
      expect(geometry.distortion).toBeLessThan(.002);
      expect(geometry.terrainDistortion).toBeLessThan(.002);
      expect(geometry.markerDistortion).toBeLessThan(.002);
      expect(geometry.layerOffset).toBeLessThan(1);
    }
  });

  test('细小滚轮输入连续缩放，指针下的地图点保持原位', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.reload();
    const anchor = await page.evaluate(() => {
      const canopy = document.querySelector('.canopy')!.getBoundingClientRect();
      const svg = document.querySelector<SVGSVGElement>('.terrain-map')!;
      const x = canopy.left + canopy.width * .45;
      const y = canopy.top + canopy.height * .45;
      const point = new DOMPoint(x, y).matrixTransform(svg.getScreenCTM()!.inverse());
      return { x, y, worldX: point.x, worldY: point.y };
    });
    await page.locator('.canopy').dispatchEvent('wheel', { deltaY: -1, deltaMode: 0, clientX: anchor.x, clientY: anchor.y });
    await expect.poll(() => page.locator('.terrain-map').getAttribute('data-zoom')).not.toBe('1');
    const zoom = Number(await page.locator('.terrain-map').getAttribute('data-zoom'));
    expect(zoom).toBeGreaterThan(1);
    expect(zoom).toBeLessThan(1.03);
    await expect.poll(() => page.evaluate(point => {
      const svg = document.querySelector<SVGSVGElement>('.terrain-map')!;
      const screen = new DOMPoint(point.worldX, point.worldY).matrixTransform(svg.getScreenCTM()!);
      return Math.hypot(screen.x - point.x, screen.y - point.y);
    }, anchor)).toBeLessThan(1);
  });

  test('缩放过渡中开始拖动不会突然跳到目标位置', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.reload();
    await page.evaluate(() => {
      const canopy = document.querySelector('.canopy')!;
      let before: number[];
      const matrix = () => {
        const value = new DOMMatrixReadOnly(getComputedStyle(document.querySelector('.map-scene')!).transform);
        return [value.a, value.e, value.f];
      };
      canopy.addEventListener('pointerdown', () => { before = matrix(); }, { capture: true, once: true });
      canopy.addEventListener('pointerdown', () => {
        const after = matrix();
        canopy.setAttribute('data-interruption-shift', String(Math.hypot(after[1] - before[1], after[2] - before[2])));
      }, { once: true });
      document.querySelector<HTMLButtonElement>('[data-action="zoom-in"]')!.click();
    });
    await page.mouse.move(240, 420);
    await page.mouse.down();
    expect(Number(await page.locator('.canopy').getAttribute('data-interruption-shift'))).toBeLessThan(1);
    await page.mouse.move(268, 448, { steps: 3 });
    await page.mouse.up();
    await expect(page.locator('.canopy')).not.toHaveClass(/is-dragging/);
  });

  test('手机支持双指缩放，松开后单指仍可拖动', async ({ page, context }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.reload();
    await page.locator('.canopy').scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    const session = await context.newCDPSession(page);
    const first = { id: 1, x: 120, y: 340 };
    const second = { id: 2, x: 200, y: 340 };
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [first, second] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...first, x: 90 }, { ...second, x: 230 }] });
    await expect.poll(async () => Number(await page.locator('.terrain-map').getAttribute('data-zoom'))).toBeGreaterThan(1.5);
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    const before = await page.locator('.map-scene').evaluate(element => getComputedStyle(element).transform);
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ id: 3, x: 180, y: 345 }] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ id: 3, x: 200, y: 360 }] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(() => page.locator('.map-scene').evaluate(element => getComputedStyle(element).transform)).not.toBe(before);
    await expect(page.locator('.canopy')).not.toHaveClass(/is-dragging/);
    await session.detach();
  });

  test('放大后可平移整个场景，四边仍被地图覆盖', async ({ page }) => {
    for (let index = 0; index < 7; index++) await page.getByRole('button', { name: '放大地图' }).click();
    await expect(page.locator('.terrain-map')).toHaveAttribute('data-zoom', '2.4');
    for (const direction of [-1, 1]) {
      await page.mouse.move(240, 420);
      await page.mouse.down();
      await page.mouse.move(240 + direction * 3600, 420 + direction * 3600, { steps: 6 });
      await page.mouse.up();
      await expect.poll(() => page.evaluate(side => {
        const canopy = document.querySelector('.canopy')!.getBoundingClientRect();
        const scene = document.querySelector('.map-scene')!.getBoundingClientRect();
        const covered = scene.left <= canopy.left + 1 && scene.top <= canopy.top + 1 && scene.right >= canopy.right - 1 && scene.bottom >= canopy.bottom - 1;
        const edge = side === -1 ? Math.max(Math.abs(scene.right - canopy.right), Math.abs(scene.bottom - canopy.bottom)) : Math.max(Math.abs(scene.left - canopy.left), Math.abs(scene.top - canopy.top));
        return covered && edge < 2;
      }, direction)).toBe(true);
    }
  });

  test('桌面、平板和手机的六个地点均未被控件遮挡，重置可恢复取景', async ({ page }) => {
    for (const width of [1440, 768, 375]) {
      await page.setViewportSize({ width, height: width === 1440 ? 960 : width === 768 ? 1024 : 812 });
      await page.reload();
      const initial = await page.locator('.map-scene').evaluate(element => getComputedStyle(element).transform);
      const labels = await page.locator('.map-marker').evaluateAll(markers => markers.map(marker => marker.getAttribute('aria-label')!));
      for (const label of labels) {
        const marker = page.getByRole('button', { name: label, exact: true });
        await marker.locator('.marker-ring').click();
        await expect(page.locator('[data-place-detail-title]')).toHaveText(label.replace('打开地点：', ''));
      }
      await page.getByRole('button', { name: '放大地图' }).click();
      await page.getByRole('button', { name: '重置地图方向' }).click();
      await expect.poll(() => page.locator('.map-scene').evaluate(element => getComputedStyle(element).transform)).toBe(initial);
      await page.getByRole('button', { name: '定位当前位置' }).click();
      await expect(page.locator('.map-selection')).toContainText('演示位置 · 非实时定位');
      await expect(page.locator('.map-marker.selected')).toHaveAttribute('data-map-place', 'lighthouse-loop');
    }
  });

  test('手机轻触标记可打开详情，从标记开始双指缩放不会误开详情', async ({ page, context }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.reload();
    await page.locator('.canopy').scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    const session = await context.newCDPSession(page);
    const marker = page.locator('[data-map-place="white-sand"] .marker-ring');
    const box = (await marker.boundingBox())!;
    const first = { id: 1, x: box.x + box.width / 2, y: box.y + box.height / 2 };
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [first] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect(page.locator('[data-place-detail-title]')).toHaveText('白沙湾潮池');
    await page.getByRole('button', { name: '返回附近地点' }).click();
    const second = { id: 2, x: first.x + 80, y: first.y };
    const resting = { ...first, x: first.x + 1 };
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [first] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [resting] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [resting, second] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ ...first, x: first.x - 25 }, { ...second, x: second.x + 25 }] });
    await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    await expect.poll(async () => Number(await page.locator('.terrain-map').getAttribute('data-zoom'))).toBeGreaterThan(1.5);
    await expect(page.locator('[data-view="explore"]')).toBeVisible();
    await expect(page.locator('.canopy')).not.toHaveClass(/is-dragging/);
    expect(errors).toEqual([]);
    await session.detach();
  });
});

test.describe('Tidewalk 细节精修', () => {
  test.beforeEach(async ({ page }) => { await page.goto('/tidewalk/'); });

  test('打开详情到达标题，返回恢复列表阅读位置与焦点', async ({ page }) => {
    for (const width of [1440, 375]) {
      await page.setViewportSize({ width, height: width === 1440 ? 960 : 812 });
      await page.reload();
      const card = page.locator('.place-card[data-place-id="cliffwalk"]');
      await card.scrollIntoViewIfNeeded();
      const before = await page.evaluate(() => ({ page: scrollY, sheet: document.querySelector('.sheet')!.scrollTop }));
      await card.click();
      await expect(page.locator('[data-place-detail-title]')).toBeInViewport();
      await expect(page.locator('[data-place-detail-title]')).toBeFocused();
      await expect(page.getByRole('button', { name: '探索', exact: true })).toHaveAttribute('aria-current', 'page');
      await page.getByRole('button', { name: '返回附近地点' }).click();
      await expect(card).toBeFocused();
      await expect.poll(() => page.evaluate(saved => Math.abs(scrollY - saved.page) + Math.abs(document.querySelector('.sheet')!.scrollTop - saved.sheet), before)).toBeLessThan(3);
    }
  });

  test('选择地点时图标、文字与地图选中状态一致', async ({ page }) => {
    await page.getByRole('button', { name: '打开白沙湾潮池详情', exact: true }).click();
    await expect(page.locator('.map-selection-icon use')).toHaveAttribute('href', '#i-shell');
    await expect(page.locator('[data-place-detail-description]')).toContainText('低潮可达 · 南岬东侧');
    await expect(page.locator('[data-map-place="white-sand"]')).toHaveAttribute('aria-pressed', 'true');
    await page.getByRole('button', { name: '返回附近地点' }).click();
    await page.getByRole('button', { name: '打开月牙沙滩详情', exact: true }).click();
    await expect(page.locator('.map-selection-icon use')).toHaveAttribute('href', '#i-waves');
  });

  test('保存记录刷新后仍存在，护照与里程印记同步更新', async ({ page }) => {
    await page.getByRole('button', { name: '记录足迹', exact: true }).click();
    await page.getByLabel('地点名称').fill('海风与日落 <海岸>');
    await page.getByLabel('步行距离').fill('6.8');
    await page.getByLabel('今日潮线').fill('0');
    await page.getByRole('button', { name: '保存记录', exact: true }).click();
    await page.reload();
    await page.getByRole('button', { name: '我的足迹', exact: true }).click();
    await expect(page.locator('.log-entry').first()).toContainText('海风与日落 <海岸>');
    await expect(page.locator('.log-entry').first()).toContainText('0 米');
    await expect(page.locator('[data-testid="distance-total"]')).toHaveText('192.8');
    await page.getByRole('button', { name: '护照', exact: true }).click();
    await expect(page.locator('.badge').last()).toContainText('192.8 公里');
  });

  test('空白地点名称给出可读的就地校验反馈', async ({ page }) => {
    await page.getByRole('button', { name: '记录足迹', exact: true }).click();
    await page.getByLabel('地点名称').fill('   ');
    await page.getByLabel('步行距离').fill('2.5');
    await page.getByRole('button', { name: '保存记录', exact: true }).click();
    await expect(page.locator('.form-error')).toContainText('请输入地点名称');
    await expect(page.getByLabel('地点名称')).toBeFocused();
    await page.getByLabel('地点名称').fill('潮间小路');
    await page.getByRole('button', { name: '保存记录', exact: true }).click();
    await expect(page.locator('.log-entry').first()).toContainText('潮间小路');
  });

  test('浏览器禁用存储时仍可记录，并说明仅保留在本页', async ({ page }) => {
    await page.addInitScript(() => { Storage.prototype.setItem = () => { throw new DOMException('Unavailable', 'SecurityError'); }; });
    await page.reload();
    await page.getByRole('button', { name: '记录足迹', exact: true }).click();
    await page.getByLabel('地点名称').fill('暂存的海岸');
    await page.getByLabel('步行距离').fill('1.2');
    await page.getByRole('button', { name: '保存记录', exact: true }).click();
    await expect(page.locator('.log-entry').first()).toContainText('暂存的海岸');
    await expect(page.locator('.toast')).toContainText('仅保留在本页');
  });

  test('累计动画遇到减少动态效果设置立即落到准确总数', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.reload();
    await page.getByRole('button', { name: '记录足迹', exact: true }).click();
    await page.getByLabel('地点名称').fill('慢行海岸');
    await page.getByLabel('步行距离').fill('6.8');
    await page.getByRole('button', { name: '保存记录', exact: true }).click();
    await expect(page.locator('[data-testid="distance-total"]')).toHaveAttribute('data-counting', 'true');
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(page.locator('[data-testid="distance-total"]')).not.toHaveAttribute('data-counting', 'true', { timeout: 250 });
    await expect(page.locator('[data-testid="distance-total"]')).toHaveText('192.8');
  });

  test('地图可用键盘平移缩放，离屏地点聚焦后回到可见区域', async ({ page }) => {
    const canopy = page.locator('.canopy');
    await canopy.focus();
    await expect(canopy).toBeFocused();
    const initial = await page.locator('.map-scene').evaluate(e => getComputedStyle(e).transform);
    await page.keyboard.press('ArrowLeft');
    await expect.poll(() => page.locator('.map-scene').evaluate(e => getComputedStyle(e).transform)).not.toBe(initial);
    await page.keyboard.press('+');
    await expect(page.locator('.terrain-map')).toHaveAttribute('data-zoom', '1.2');
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowLeft');
    const marker = page.locator('[data-map-place="cliffwalk"]');
    await marker.focus();
    await expect.poll(() => marker.locator('.marker-ring').evaluate(element => {
      const r = element.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return Boolean(hit?.closest('[data-map-place="cliffwalk"]'));
    })).toBe(true);
    await page.keyboard.press('Enter');
    await expect(page.locator('[data-place-detail-title]')).toBeFocused();
  });

  test('手机关键操作至少 44 像素，正文清楚且无横向溢出', async ({ page }) => {
    for (const width of [320, 375, 600]) {
      await page.setViewportSize({ width, height: 812 });
      await page.reload();
      const metrics = await page.evaluate(() => ({
        overflow: document.documentElement.scrollWidth > innerWidth,
        actions: [...document.querySelectorAll('.map-controls button, .nav-item, .nav-search, .search-button, .icon-button, .blue-action, .filter-chip')].map(e => { const r = e.getBoundingClientRect(); return { name: e.getAttribute('aria-label') || e.textContent, w: r.width, h: r.height }; }),
        description: parseFloat(getComputedStyle(document.querySelector('.place-description')!).fontSize),
        title: parseFloat(getComputedStyle(document.querySelector('.place-info h3')!).fontSize),
      }));
      expect(metrics.overflow).toBe(false);
      for (const action of metrics.actions) { expect(action.w, action.name ?? '').toBeGreaterThanOrEqual(44); expect(action.h, action.name ?? '').toBeGreaterThanOrEqual(44); }
      expect(metrics.description).toBeGreaterThanOrEqual(12);
      expect(metrics.title).toBeGreaterThanOrEqual(16);
    }
  });
});

test.describe('Tidewalk 响应式边界', () => {
  test('窄手机与窄桌面默认六个地点的点击区域均未遮挡', async ({ page }) => {
    for (const width of [320, 375, 600, 860, 861, 1024]) {
      await page.setViewportSize({ width, height: width >= 861 ? 900 : 812 });
      await page.goto('/tidewalk/');
      await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
      await expect.poll(() => page.evaluate(() => [...document.querySelectorAll('.map-marker')].filter(marker => {
        const r = marker.querySelector('.marker-ring')!.getBoundingClientRect();
        return [[0, 0], [18, 0], [-18, 0], [0, 18], [0, -18]].some(([x, y]) =>
          document.elementFromPoint(r.left + r.width / 2 + x, r.top + r.height / 2 + y)?.closest('.map-marker') !== marker);
      }).map(marker => marker.getAttribute('data-map-place')))).toEqual([]);
    }
  });

  test('手机内容列铺满日志可用宽度，护照指标不会被裁切', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 812 });
    await page.goto('/tidewalk/');
    const widths = await page.evaluate(() => {
      const available = document.querySelector('.explore-view')!.clientWidth;
      return [...document.querySelectorAll('.conditions-column, .nearby-column, .passport-column')].map(e => Math.abs(available - e.clientWidth));
    });
    widths.forEach(difference => expect(difference).toBeLessThan(2));
  });

  test('手机横屏仍留出日志入口，避免整个屏幕只能拖地图', async ({ page }) => {
    await page.setViewportSize({ width: 812, height: 375 });
    await page.goto('/tidewalk/');
    await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'instant' }));
    const journalTop = await page.locator('.sheet').evaluate(e => e.getBoundingClientRect().top);
    expect(journalTop).toBeLessThan(375);
    await page.getByRole('button', { name: '记录足迹', exact: true }).click();
    await expect(page.getByLabel('地点名称')).toBeFocused();
  });
});

test.describe('Tidewalk 状态边界', () => {
  test('恢复本地记录时忽略不符合表单精度的数据', async ({ page }) => {
    await page.addInitScript(() => {
      const base = { place: '潮汐海岸', date: '2026-09-10T09:00:00.000Z', tide: 0 };
      localStorage.setItem('tidewalk:logs:v1', JSON.stringify({ version: 1, records: [
        { ...base, id: 'valid', distance: 2.4 },
        { ...base, id: 'fraction-a', distance: .14 },
        { ...base, id: 'fraction-b', distance: .14 },
      ] }));
    });
    await page.goto('/tidewalk/');
    await page.getByRole('button', { name: '我的足迹', exact: true }).click();
    await expect(page.locator('[data-user-log]')).toHaveCount(1);
    await expect(page.locator('[data-testid="distance-total"]')).toHaveText('188.4');
  });

  test('从护照页打开地图地点，返回时焦点回到本次标记', async ({ page }) => {
    await page.goto('/tidewalk/');
    await page.getByRole('button', { name: '护照', exact: true }).click();
    const marker = page.locator('[data-map-place="white-sand"]');
    await marker.locator('.marker-ring').click();
    await expect(page.locator('[data-place-detail-title]')).toHaveText('白沙湾潮池');
    await page.getByRole('button', { name: '返回附近地点' }).click();
    await expect(marker).toBeFocused();
  });
});

test.describe('Tidewalk 连续操作', () => {
  test('地图拖到边界后反向移动立即响应', async ({ page }) => {
    await page.goto('/tidewalk/');
    const scene = page.locator('.map-scene');
    await page.mouse.move(240, 420);
    await page.mouse.down();
    await page.mouse.move(1300, 420, { steps: 4 });
    const edge = await scene.evaluate(e => new DOMMatrixReadOnly(getComputedStyle(e).transform).e);
    await page.mouse.move(1280, 420);
    await expect.poll(() => scene.evaluate(e => new DOMMatrixReadOnly(getComputedStyle(e).transform).e)).toBeLessThan(edge - 10);
    await page.mouse.up();
  });

  test('连续保存时累计动画与刷新后的里程准确一致', async ({ page }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await page.goto('/tidewalk/');
    await page.getByRole('button', { name: '记录足迹', exact: true }).click();
    await page.getByLabel('地点名称').fill('连走两段海岸');
    await page.getByLabel('步行距离').fill('1.1');
    await page.getByRole('button', { name: '保存记录', exact: true }).click();
    await expect(page.locator('[data-testid="distance-total"]')).toHaveAttribute('data-counting', 'true');
    await page.evaluate(() => {
      document.querySelector<HTMLButtonElement>('[data-action="open-log"]')!.click();
      const form = document.querySelector<HTMLFormElement>('[data-log-form]')!;
      (form.elements.namedItem('place') as HTMLInputElement).value = '第二段海岸';
      (form.elements.namedItem('distance') as HTMLInputElement).value = '2.2';
      form.requestSubmit();
    });
    await expect(page.locator('[data-testid="distance-total"]')).toHaveText('189.3');
    await expect(page.locator('[data-total-places]').first()).toHaveText('30');
    await expect(page.locator('[data-total-days]').first()).toHaveText('18');
    await page.reload();
    await expect(page.locator('[data-total-distance]').first()).toHaveText('189.3');
    await expect(page.locator('[data-user-log]')).toHaveCount(2);
  });
});
