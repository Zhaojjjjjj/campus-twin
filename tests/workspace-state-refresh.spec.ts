import { expect, test } from '@playwright/test';

test('无状态筛选时仅刷新受影响结果行；启用状态筛选时重查并校正分页', async ({ page }) => {
  test.setTimeout(90000);
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as unknown as { __twin?: unknown }).__twin));
  await page.evaluate(async () => {
    const { AssetSearch } = await import('/src/data/search.ts');
    const query = AssetSearch.prototype.query;
    let calls = 0;
    AssetSearch.prototype.query = function (text, filters, getState, page = 0) {
      calls++;
      return query.call(this, text, filters, getState, page);
    };
    const target = window as unknown as { __searchQueryCount: () => number };
    target.__searchQueryCount = () => calls;
  });
  const ids = await page.evaluate(() => {
    const target = window as unknown as {
      __twin: { store: {
        assets: Map<string, unknown>;
        bindSource(source: unknown): void;
        setState(id: string, state: { status: string }): boolean;
      } };
    };
    const { store } = target.__twin;
    store.bindSource({
      kind: 'rest', label: 'search refresh test', start() {}, stop() {},
      command() { return { status: 'failed', reason: 'test source' }; },
      injectAlarm() { return { status: 'failed', reason: 'test source' }; },
      onEvent() { return () => {}; }
    });
    const ids = [...store.assets.keys()].sort();
    if (ids.length < 52) throw new Error(`需要至少 52 个资产进行分页测试，实际 ${ids.length}`);
    for (const id of ids.slice(0, 51)) store.setState(id, { status: 'online' });
    return ids;
  });

  await page.getByRole('button', { name: '搜索设备', exact: true }).click();
  const list = page.locator('#workspace-search-list');
  await expect(list.locator('button[data-asset-id]')).toHaveCount(50);
  const visibleId = ids[0];
  const offPageId = ids[51];
  const queryCalls = () => page.evaluate(() =>
    (window as unknown as { __searchQueryCount: () => number }).__searchQueryCount());
  const initialCalls = await queryCalls();
  const statusFor = (id: string) => list.locator('button[data-asset-id]').evaluateAll((buttons, assetId) =>
    buttons.find(button => (button as HTMLButtonElement).dataset.assetId === assetId)
      ?.querySelector('.workspace-status')?.textContent ?? '', id);

  await page.evaluate(id => {
    const target = window as unknown as { __twin: { store: { setState(id: string, state: { status: string }): boolean } } };
    target.__twin.store.setState(id, { status: 'offline' });
  }, visibleId);
  await expect.poll(() => statusFor(visibleId)).toBe('离线');
  await expect.poll(queryCalls).toBe(initialCalls);

  await page.evaluate(id => {
    const target = window as unknown as { __twin: { store: { setState(id: string, state: { status: string }): boolean } } };
    target.__twin.store.setState(id, { status: 'online' });
  }, offPageId);
  await expect.poll(queryCalls).toBe(initialCalls);

  const statusFilter = page.locator('#workspace-status');
  await statusFilter.selectOption('online');
  await expect(page.locator('#workspace-search-summary')).toHaveText('找到 51 台设备');
  await expect(page.locator('#workspace-search-page')).toHaveText('1 / 2');
  await page.getByRole('button', { name: '下一页', exact: true }).click();
  await expect(page.locator('#workspace-search-page')).toHaveText('2 / 2');
  await expect(list.locator('button[data-asset-id]')).toHaveCount(1);
  const lastPageId = await list.locator('button[data-asset-id]').getAttribute('data-asset-id');
  expect(lastPageId).toBeTruthy();

  const beforeFilteredChange = await queryCalls();
  await page.evaluate(id => {
    const target = window as unknown as { __twin: { store: { setState(id: string, state: { status: string }): boolean } } };
    target.__twin.store.setState(id, { status: 'offline' });
  }, lastPageId!);
  await expect(page.locator('#workspace-search-summary')).toHaveText('找到 50 台设备');
  await expect(page.locator('#workspace-search-page')).toHaveText('1 / 1');
  await expect(page.getByRole('button', { name: '上一页', exact: true })).toBeDisabled();
  await expect(page.getByRole('button', { name: '下一页', exact: true })).toBeDisabled();
  await expect.poll(queryCalls).toBe(beforeFilteredChange + 1);
});
