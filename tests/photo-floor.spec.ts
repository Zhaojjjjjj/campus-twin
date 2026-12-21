import { test, expect, type Page } from '@playwright/test';

async function ready(page: Page) {
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__twin?.buildings));
}

// Valid 1x1 PNG (verified CRC) for browser image decoding tests
const SAMPLE_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('拍照生成本层：上传实景图离线识别、微调重建 3D 楼层、刷新持久化保留并可一键还原默认', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', err => errors.push(err.message));

  await ready(page);
  await page.evaluate(() => {
    window.__twin.enterBuilding('A');
    window.__twin.enterFloor(2);
  });
  await expect(page.locator('#scene-title')).toContainText('产品研发与项目协作');

  // 打开拍照生成抽屉并上传测试图片
  await page.locator('#btn-photo-floor').click();
  await expect(page.locator('#photo-floor-panel')).toBeVisible();
  await page.locator('#photo-floor-input').setInputFiles({
    name: 'office-real.png',
    mimeType: 'image/png',
    buffer: Buffer.from(SAMPLE_PNG_BASE64, 'base64')
  });

  await expect(page.locator('#photo-thumbs .photo-thumb')).toHaveCount(1);
  await expect(page.locator('#photo-status')).toContainText('本地离线分析');

  // 微调楼层标题并应用到当前楼层
  await page.locator('#photo-floor-title').fill('实景复刻协作层');
  await page.locator('#btn-photo-apply').click();

  await expect(page.locator('#scene-title')).toContainText('3F · 实景复刻协作层');
  await expect(page.locator('#btn-photo-reset')).toBeEnabled();

  // 确认房间下拉列表已刷新为新生成的房间
  const roomOptions = await page.locator('#room-select option').allTextContents();
  expect(roomOptions.length).toBeGreaterThanOrEqual(5);

  // 刷新页面验证 localStorage 持久化保留自定义楼层
  await page.reload();
  await page.waitForFunction(() => Boolean(window.__twin?.buildings));
  await page.evaluate(() => {
    window.__twin.enterBuilding('A');
    window.__twin.enterFloor(2);
  });
  await expect(page.locator('#scene-title')).toContainText('3F · 实景复刻协作层');

  // 一键还原默认布局
  await page.locator('#btn-photo-floor').click();
  await page.locator('#btn-photo-reset').click();
  await expect(page.locator('#scene-title')).toContainText('3F · 产品研发与项目协作');
  await expect(page.locator('#btn-photo-reset')).toBeDisabled();
  expect(errors).toEqual([]);
});

test('拍照生成本层：配置多模态视觉 API 时优先调用并准确落地识别结果', async ({ page }) => {
  await page.route('**/mock-vision-api', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      choices: [{
        message: {
          content: JSON.stringify({
            title: 'AI视觉识别展陈层',
            brief: '实景展厅 / 咖啡吧 / 研发区',
            spine: 0,
            palette: { wall: '#f3f0e8', floor: '#dadfd6', timber: '#b99668', fabric: '#7f998a', accent: '#2f5d4b' },
            north: [
              { kind: 'exhibition', title: '实景品牌展厅', weight: 1.6 },
              { kind: 'cafe', title: '实景咖啡吧', weight: 1.1 }
            ],
            south: [
              { kind: 'work', title: '实景开放办公', weight: 1.8 },
              { kind: 'meeting', title: '实景玻璃会议室', weight: 1.2 }
            ]
          })
        }
      }]
    })
  }));

  await ready(page);
  await page.evaluate(() => {
    window.__twin.enterBuilding('B');
    window.__twin.enterFloor(0);
  });

  await page.locator('#btn-photo-floor').click();
  await page.locator('#photo-api-details summary').click();
  await page.locator('#photo-api-url').fill('http://127.0.0.1:5185/mock-vision-api');
  await page.locator('#photo-api-model').fill('vision-test');
  await page.locator('#photo-api-key').fill('test-key');
  await page.locator('#btn-photo-api-save').click();

  await page.locator('#photo-floor-input').setInputFiles({
    name: 'hall-real.png',
    mimeType: 'image/png',
    buffer: Buffer.from(SAMPLE_PNG_BASE64, 'base64')
  });

  await expect(page.locator('#photo-status')).toContainText('视觉模型已识别');
  await expect(page.locator('#photo-floor-title')).toHaveValue('AI视觉识别展陈层');
  await page.locator('#btn-photo-apply').click();
  await expect(page.locator('#scene-title')).toContainText('1F · AI视觉识别展陈层');

  // 清理测试生成的本地存储，避免污染后续用例
  await page.locator('#btn-photo-reset').click();
  await page.locator('#btn-photo-api-clear').click();
});
