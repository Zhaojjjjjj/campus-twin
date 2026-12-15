import { test, expect, type Page } from '@playwright/test';

interface TwinDebug {
  engine: {
    camera: { position: any; quaternion: any };
    controls: { target: any };
    renderer: { domElement: HTMLCanvasElement };
  };
  buildings: {
    cfg: { id: string; x: number; z: number; floorH: number };
    floors: {
      group: { userData: { furniturePlacements: { kind: string; roomId: string; x: number; z: number }[] } };
    }[];
  }[];
  store: { assets: Map<string, { roomId?: string; name?: string }> };
  context: { mode: string; buildingId?: string; floorIdx: number; roomId: string; selectedId: string | null };
}

declare global {
  interface Window {
    __twin: TwinDebug;
  }
}

test.beforeEach(async ({ page }) => {
  await page.route('**/@vite/client', (route) => route.fulfill({ contentType: 'text/javascript', body: '' }));
});

async function ready(page: Page, viewport = { width: 1440, height: 960 }) {
  await page.setViewportSize(viewport);
  await page.goto('/#v1/floor/A/3?time=600');
  await page.waitForFunction(() => Boolean(window.__twin?.engine));
  await expect
    .poll(
      () =>
        page.evaluate(() => {
          const twin = window.__twin;
          return (
            twin.context.mode === 'floor' &&
            twin.context.buildingId === 'A' &&
            twin.context.floorIdx === 2 &&
            Boolean(twin.buildings.find((building) => building.cfg.id === 'A')?.floors[2])
          );
        }),
      { timeout: 20000 },
    )
    .toBe(true);
  await settleCamera(page);
}

async function settleCamera(page: Page) {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        const twin = window.__twin;
        const snapshot = () =>
          [
            ...twin.engine.camera.position.toArray(),
            ...twin.engine.camera.quaternion.toArray(),
            ...twin.engine.controls.target.toArray(),
          ]
            .map((value: number) => value.toFixed(5))
            .join(',');
        let last = snapshot();
        let stable = 0;
        let frames = 0;
        const tick = () => {
          frames++;
          const current = snapshot();
          if (current === last) stable++;
          else {
            stable = 0;
            last = current;
          }
          if (stable >= 4 || frames > 600) resolve();
          else requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      }),
  );
}

async function cameraState(page: Page) {
  return page.evaluate(() => {
    const { camera, controls } = window.__twin.engine;
    return {
      position: camera.position.toArray(),
      quaternion: camera.quaternion.toArray(),
      target: controls.target.toArray(),
    };
  });
}

async function roomContext(page: Page) {
  return page.evaluate(() => {
    const twin = window.__twin;
    return {
      mode: twin.context.mode,
      buildingId: twin.context.buildingId,
      floorIdx: twin.context.floorIdx,
      roomId: twin.context.roomId,
      selectedId: twin.context.selectedId,
      hash: location.hash,
    };
  });
}

/** Project a desk top in the room and click it through the real pointer handler. */
async function clickRoomDesk(page: Page, roomId: string) {
  const points = await page.evaluate((targetRoom) => {
    const twin = window.__twin;
    const building = twin.buildings.find((item) => item.cfg.id === 'A')!;
    const floor = building.floors[2];
    const canvas = twin.engine.renderer.domElement;
    const rect = canvas.getBoundingClientRect();
    return floor.group.userData.furniturePlacements
      .filter((entry) => entry.roomId === targetRoom && entry.kind === 'workstation')
      .map((entry) => {
        const point = twin.engine.camera.position
          .clone()
          .set(building.cfg.x + entry.x, 2 * building.cfg.floorH + 1.05, building.cfg.z + entry.z)
          .project(twin.engine.camera);
        const x = rect.left + ((1 + point.x) * rect.width) / 2;
        const y = rect.top + ((1 - point.y) * rect.height) / 2;
        return {
          x,
          y,
          inside: point.z > -1 && point.z < 1 && x >= rect.left && x <= rect.right && y >= rect.top && y <= rect.bottom,
          onCanvas: document.elementFromPoint(x, y) === canvas,
        };
      })
      .filter((point) => point.inside && point.onCanvas);
  }, roomId);
  expect(points.length).toBeGreaterThan(0);
  for (const point of points) {
    await page.mouse.click(point.x, point.y);
    const opened = await page.evaluate((targetRoom) => {
      const twin = window.__twin;
      const selected = twin.context.selectedId;
      return Boolean(selected && twin.store.assets.get(selected)?.roomId === targetRoom && !document.querySelector('#detail')?.hasAttribute('hidden'));
    }, roomId);
    if (opened) return;
  }
  throw new Error('未能通过指针命中同房间设备');
}

test('A-3F 楼层总览→房间→同房间设备→关闭详情→原房间→楼层总览', async ({ page }) => {
  test.setTimeout(90000);
  await ready(page);
  expect((await roomContext(page)).roomId).toBe('');
  expect(await page.locator('#scene-title').textContent()).toContain('产品研发与项目协作');

  await page.locator('#room-select').selectOption('A-F3-R1');
  await expect.poll(async () => (await roomContext(page)).roomId).toBe('A-F3-R1');
  await expect(page.locator('#scene-title')).toHaveText('产品研发团队');
  await expect(page.locator('#btn-room-back')).toBeVisible();
  await expect.poll(async () => (await roomContext(page)).hash).toBe('#v1/floor/A/3?room=A-F3-R1&time=600');
  await settleCamera(page);

  const before = await cameraState(page);
  await clickRoomDesk(page, 'A-F3-R1');
  await expect(page.locator('#detail')).toBeVisible();
  const selected = await page.evaluate(() => window.__twin.context.selectedId);
  expect(selected).not.toBeNull();
  expect(await page.evaluate((id) => window.__twin.store.assets.get(id!)?.roomId, selected)).toBe('A-F3-R1');
  expect(await cameraState(page)).toEqual(before);

  await page.getByRole('button', { name: '关闭设备详情' }).click();
  await expect(page.locator('#detail')).toBeHidden();
  expect(await roomContext(page)).toMatchObject({ roomId: 'A-F3-R1', selectedId: null });
  await expect(page.locator('#scene-title')).toHaveText('产品研发团队');

  await page.locator('#btn-room-back').click();
  await expect.poll(async () => (await roomContext(page)).roomId).toBe('');
  await expect(page.locator('#btn-room-back')).toBeHidden();
  await expect.poll(async () => (await roomContext(page)).hash).toBe('#v1/floor/A/3?time=600');
  expect(await page.locator('#scene-title').textContent()).toContain('产品研发与项目协作');
});

test('A-3F 房间上下文支持 Escape、刷新与前进后退', async ({ page }) => {
  test.setTimeout(90000);
  await ready(page);
  await page.locator('#room-select').selectOption('A-F3-R1');
  await expect.poll(async () => (await roomContext(page)).roomId).toBe('A-F3-R1');
  await settleCamera(page);
  await clickRoomDesk(page, 'A-F3-R1');
  await expect(page.locator('#detail')).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(page.locator('#detail')).toBeHidden();
  expect((await roomContext(page)).roomId).toBe('A-F3-R1');
  await page.keyboard.press('Escape');
  await expect.poll(async () => (await roomContext(page)).roomId).toBe('');

  await page.locator('#room-select').selectOption('A-F3-R1');
  await expect.poll(async () => (await roomContext(page)).roomId).toBe('A-F3-R1');
  await page.reload();
  await page.waitForFunction(() => Boolean(window.__twin?.engine));
  await expect.poll(async () => (await roomContext(page)).roomId, { timeout: 20000 }).toBe('A-F3-R1');
  await expect(page.locator('#scene-title')).toHaveText('产品研发团队');

  await page.goBack();
  await expect.poll(async () => (await roomContext(page)).roomId).toBe('');
  expect((await roomContext(page)).hash).toBe('#v1/floor/A/3?time=600');
  await page.goForward();
  await expect.poll(async () => (await roomContext(page)).roomId).toBe('A-F3-R1');
  await expect(page.locator('#scene-title')).toHaveText('产品研发团队');
});

test('A-3F 搜索结果定位设备后返回保留查询与滚动位置', async ({ page }) => {
  test.setTimeout(90000);
  await ready(page);
  await page.keyboard.press('/');
  const dialog = page.locator('#workspace-dialog');
  await expect(dialog).toHaveAttribute('open', '');
  await page.locator('#asset-search').fill('A-F3');
  await expect(page.locator('#workspace-search-list button[data-asset-id]').first()).toBeVisible();
  const scrollTop = await page.evaluate(() => {
    const scroller = document.querySelector('#workspace-search-list')!.parentElement as HTMLElement;
    scroller.scrollTop = 160;
    return scroller.scrollTop;
  });
  expect(scrollTop).toBeGreaterThan(0);
  const locatedId = await page.evaluate(() => {
    const button = document.querySelectorAll<HTMLButtonElement>('#workspace-search-list button[data-asset-id]')[2];
    if (!button) return '';
    const id = button.dataset.assetId ?? '';
    button.click();
    return id;
  });
  expect(locatedId).not.toBe('');
  await expect(page.locator('#detail')).toBeVisible();
  await expect(page.getByRole('button', { name: '返回搜索结果' })).toBeVisible();
  await page.getByRole('button', { name: '返回搜索结果' }).click();
  await expect(dialog).toHaveAttribute('open', '');
  await expect(page.locator('#asset-search')).toHaveValue('A-F3');
  expect(
    await page.evaluate(() => (document.querySelector('#workspace-search-list')!.parentElement as HTMLElement).scrollTop),
  ).toBe(scrollTop);
  await expect(page.locator(`#workspace-search-list button[data-asset-id="${locatedId}"]`)).toBeFocused();
});

for (const viewport of [
  { width: 390, height: 844 },
  { width: 812, height: 375 },
]) {
  test(`${viewport.width}×${viewport.height} 房间近景入口与返回按钮可见可点`, async ({ page }) => {
    test.setTimeout(90000);
    await ready(page, viewport);
    const select = page.locator('#room-select');
    await expect(select).toBeInViewport({ ratio: 1 });
    await select.selectOption('A-F3-R1');
    await expect.poll(async () => (await roomContext(page)).roomId).toBe('A-F3-R1');
    const back = page.locator('#btn-room-back');
    await expect(back).toBeInViewport({ ratio: 1 });
    const bounds = await back.boundingBox();
    expect(bounds?.width).toBeGreaterThanOrEqual(44);
    expect(bounds?.height).toBeGreaterThanOrEqual(44);
    await back.click();
    await expect.poll(async () => (await roomContext(page)).roomId).toBe('');
  });
}
