import { test, expect, type Page } from '@playwright/test';

async function ready(page: Page, hash = '') {
  await page.goto(`/${hash}`);
  await page.waitForFunction(() => Boolean(window.__twin?.engine));
}
const openSearch = (page: Page) => page.getByRole('button', { name: '搜索设备', exact: true }).click();

test('全局搜索支持编号、全半角和组合筛选，结果直接三维定位', async ({ page }) => {
  await ready(page);
  await openSearch(page);
  const dialog = page.getByRole('dialog', { name: '空间工作台' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('searchbox', { name: '搜索设备' }).fill('Ａ－Ｆ３－Ｌ１');
  const result = dialog.locator('.search-result[data-asset-id="A-F3-L1"]');
  await expect(result).toHaveCount(1);
  await result.click();
  await expect(dialog).not.toBeVisible();
  await expect(page.locator('#detail')).toContainText('A-F3-L1');
  await expect(page.locator('#detail .d-close')).toBeFocused();
  expect(await page.evaluate(() => (window.__twin as any).context)).toMatchObject({ mode: 'floor', buildingId: 'A', floorIdx: 2, selectedId: 'A-F3-L1' });
  await page.locator('#detail .d-close').click();
  await openSearch(page);
  await dialog.getByRole('searchbox').fill('');
  await dialog.getByLabel('搜索楼栋').selectOption('A');
  await dialog.getByLabel('搜索楼层').selectOption('2');
  await dialog.getByLabel('设备类型').selectOption('light');
  const ids = await dialog.locator('.search-result').evaluateAll(rows => rows.map(row => (row as HTMLElement).dataset.assetId));
  expect(ids.length).toBeGreaterThan(0);
  expect(ids.every(id => id?.startsWith('A-F3-L'))).toBe(true);
  await dialog.getByLabel('搜索楼栋').selectOption('B');
  await dialog.getByLabel('搜索楼层').selectOption('3');
  await dialog.getByLabel('搜索楼栋').selectOption('D');
  await expect(dialog.getByLabel('搜索楼层')).toHaveValue('');
});

test('分页DOM有界且遥测不重建输入、焦点或同设备结果节点', async ({ page }) => {
  await ready(page);
  await openSearch(page);
  const dialog = page.locator('#workspace-dialog');
  await expect(dialog.locator('.search-result')).toHaveCount(50);
  await dialog.getByRole('button', { name: '下一页', exact: true }).click();
  await expect(dialog.locator('.workspace-page-label')).toContainText('2 /');
  await dialog.getByRole('searchbox').fill('A-F3-L1');
  const identities = await page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('#asset-search')!;
    const row = document.querySelector('[data-asset-id="A-F3-L1"]')!;
    (window as any).__searchIdentity = { input, row };
    input.focus(); input.setSelectionRange(2, 5);
    (window.__twin.store as any).setState('A-F3-L1', { status: 'warning' });
    return true;
  });
  expect(identities).toBe(true);
  await expect(dialog.locator('.search-result[data-asset-id="A-F3-L1"]')).toContainText('预警');
  expect(await page.evaluate(() => {
    const { input, row } = (window as any).__searchIdentity;
    return input === document.querySelector('#asset-search') && row === document.querySelector('[data-asset-id="A-F3-L1"]') && document.activeElement === input && input.selectionStart === 2 && input.selectionEnd === 5;
  })).toBe(true);
  await dialog.getByRole('searchbox').fill('<img src=x onerror=alert(1)>');
  await expect(dialog.locator('#workspace-search-empty')).toContainText('没有匹配');
  await expect(dialog.locator('img')).toHaveCount(0);
});

test('收藏语义视图去重并刷新恢复，分享复制失败提供完整可选链接', async ({ page }) => {
  await ready(page, '#v1/floor/A/3?asset=A-F3-L1&view=top&time=1440');
  await page.getByRole('button', { name: '收藏与分享', exact: true }).click();
  const dialog = page.locator('#workspace-dialog');
  await dialog.getByLabel('收藏名称').fill('三层照明');
  await dialog.getByRole('button', { name: '收藏当前视图', exact: true }).click();
  await expect(dialog.locator('.bookmark-row')).toHaveCount(1);
  await dialog.getByRole('button', { name: '收藏当前视图', exact: true }).click();
  await expect(dialog.locator('.bookmark-row')).toHaveCount(1);
  await dialog.getByRole('button', { name: '关闭空间工作台', exact: true }).click();
  await page.reload();
  await page.waitForFunction(() => Boolean(window.__twin?.engine));
  await page.getByRole('button', { name: '收藏与分享', exact: true }).click();
  await expect(dialog.locator('.bookmark-row')).toContainText('三层照明');
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async () => { throw new Error('Denied'); } } }));
  await dialog.getByRole('button', { name: '分享链接', exact: true }).click();
  await dialog.getByRole('button', { name: '复制当前视图链接', exact: true }).click();
  await expect(dialog.locator('#share-feedback')).toContainText('手动复制');
  await expect(dialog.getByLabel('当前视图链接')).toHaveValue(/#v1\/floor\/A\/3\?asset=A-F3-L1&view=top&time=1440$/);
  await expect(dialog.getByLabel('当前视图链接')).toBeFocused();
});

test('分享面板打开时跟随后退前进和hash恢复，保留输入节点与焦点', async ({ page }) => {
  await ready(page);
  await page.locator('.bld-item[data-id="A"]').click();
  const buildingUrl = page.url();
  await page.locator('#floor-buttons [data-f="2"]').click();
  const floorUrl = page.url();
  await page.getByRole('button', { name: '收藏与分享', exact: true }).click();
  const dialog = page.locator('#workspace-dialog');
  await dialog.getByRole('button', { name: '分享链接', exact: true }).click();
  const link = dialog.getByLabel('当前视图链接');
  await expect(link).toHaveValue(floorUrl);
  await link.evaluate(input => { (window as any).__shareHistoryInput = input; });
  await link.focus();

  const expectCurrentLink = async (url: string): Promise<void> => {
    await expect(dialog).toBeVisible();
    await expect(link).toHaveValue(url);
    await expect(link).toBeFocused();
    expect(await link.evaluate(input => input === (window as any).__shareHistoryInput)).toBe(true);
  };
  await page.goBack();
  await expect(page).toHaveURL(buildingUrl);
  await expectCurrentLink(buildingUrl);
  await page.goForward();
  await expect(page).toHaveURL(floorUrl);
  await expectCurrentLink(floorUrl);
  await page.evaluate(() => { location.hash = '#v1/floor/B/2?view=top&time=1440'; });
  await expect(page).toHaveURL(/#v1\/floor\/B\/2\?view=top&time=1440$/);
  const hashUrl = page.url();
  await expectCurrentLink(hashUrl);

  await dialog.getByRole('button', { name: '搜索设备', exact: true }).click();
  const query = dialog.getByRole('searchbox', { name: '搜索设备' });
  await query.fill('A-F3-L1');
  await page.evaluate(() => { location.hash = '#v1/campus?time=600'; });
  await page.waitForFunction(() => (window.__twin as any).context.mode === 'campus');
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(link).toHaveValue(hashUrl);
  await expect(query).toHaveValue('A-F3-L1');
  await expect(query).toBeFocused();
  await dialog.getByRole('button', { name: '分享链接', exact: true }).click();
  await expect(link).toHaveValue(page.url());
  expect(await link.evaluate(input => input === (window as any).__shareHistoryInput)).toBe(true);
});

test('复制等待期间历史回退后仍明确复制的是点击时链接', async ({ page }) => {
  await ready(page);
  await page.locator('.bld-item[data-id="A"]').click();
  const buildingUrl = page.url();
  await page.locator('#floor-buttons [data-f="2"]').click();
  const floorUrl = page.url();
  await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
    configurable: true,
    value: { writeText: (link: string) => new Promise<void>(resolve => {
      (window as any).__pendingShareCopy = { link, resolve };
    }) }
  }));
  await page.getByRole('button', { name: '收藏与分享', exact: true }).click();
  const dialog = page.locator('#workspace-dialog');
  await dialog.getByRole('button', { name: '分享链接', exact: true }).click();
  const button = dialog.getByRole('button', { name: '复制当前视图链接', exact: true });
  await button.click();
  await expect(button).toBeDisabled();
  expect(await page.evaluate(() => (window as any).__pendingShareCopy.link)).toBe(floorUrl);
  await page.goBack();
  await expect(page).toHaveURL(buildingUrl);
  await expect(dialog.getByLabel('当前视图链接')).toHaveValue(buildingUrl);
  await page.evaluate(() => (window as any).__pendingShareCopy.resolve());
  await expect(button).toBeEnabled();
  await expect(dialog.locator('#share-feedback')).toHaveText('已复制点击时的视图链接。');
  expect(await page.evaluate(() => (window as any).__pendingShareCopy.link)).toBe(floorUrl);
});

test('手机抽屉与dialog交接，Escape仅关闭当前层并恢复可见入口焦点', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 812 });
  await ready(page, '#v1/floor/A/3?time=600');
  await page.getByRole('button', { name: '打开空间导航', exact: true }).click();
  await openSearch(page);
  await expect(page.locator('#space-nav')).toBeHidden();
  await expect(page.locator('#workspace-dialog')).toBeVisible();
  await expect(page.locator('#asset-search')).toBeFocused();
  const before = page.url();
  await page.keyboard.press('Escape');
  await expect(page.locator('#workspace-dialog')).not.toBeVisible();
  await expect(page.getByRole('button', { name: '打开空间导航', exact: true })).toBeFocused();
  expect(page.url()).toBe(before);
});

test('斜杠快捷键尊重输入焦点、修饰键和IME，关闭后保留空间', async ({ page }) => {
  await ready(page, '#v1/floor/A/3?time=600');
  await page.keyboard.press('/');
  const dialog = page.locator('#workspace-dialog');
  await expect(dialog).toBeVisible();
  await expect(page.locator('#asset-search')).toBeFocused();
  const before = page.url();
  await page.keyboard.press('/');
  await expect(page.locator('#asset-search')).toHaveValue('/');
  await page.keyboard.press('Escape');
  await expect(dialog).not.toBeVisible();
  expect(page.url()).toBe(before);
  await page.keyboard.press('Control+/');
  await expect(dialog).not.toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new KeyboardEvent('keydown', { key: '/', isComposing: true, bubbles: true })));
  await expect(dialog).not.toBeVisible();
});

test('损坏收藏存储保持原内容并说明只读隔离', async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('campus-twin:bookmarks:v1', '{broken-data'));
  await ready(page);
  await page.getByRole('button', { name: '收藏与分享', exact: true }).click();
  await expect(page.locator('#bookmark-notice')).toContainText('只读');
  await expect(page.getByRole('button', { name: '收藏当前视图', exact: true })).toBeDisabled();
  expect(await page.evaluate(() => localStorage.getItem('campus-twin:bookmarks:v1'))).toBe('{broken-data');
});
