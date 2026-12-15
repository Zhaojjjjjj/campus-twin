import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';
import { openAccounts, manageAccount } from '../server/accounts.mjs';

test('断连仍可读取楼层诊断并管理默认关闭的通知', async ({ page }) => {
  const dir = await mkdtemp(join(tmpdir(), 'twin-diagnostics-'));
  const old = process.env.TWIN_WORK_ORDERS_FILE;
  process.env.TWIN_WORK_ORDERS_FILE = join(dir, 'orders.sqlite');
  let server;
  try {
    const accounts = await openAccounts(process.env.TWIN_WORK_ORDERS_FILE + '.accounts.sqlite');
    const password = await manageAccount(accounts, 'create', 'admin', 'admin'); accounts.close();
    server = await createServer({ server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' }); await server.listen();
    const url = server.resolvedUrls!.local[0];
    await page.request.post(url + 'api/work-orders/session', { data: { name: 'admin', password } });
    await page.request.post(url + 'api/assets', { data: { id: 'local-sensor', name: 'Local sensor', source: 'external', externalId: 's', buildingId: 'A', floorIdx: 2, modelId: 'A-F3-SE-1' } });
    const result = await page.request.get(url + 'api/telemetry/diagnostics?building=A&floor=2');
    expect(result.status()).toBe(200);
    expect(await result.json()).toMatchObject({ counts: { registered: 1, bound: 1, sampled: 0, unknown: 1 } });
    await page.addInitScript(() => { HTMLCanvasElement.prototype.getContext = (() => null) as any; });
    await page.goto(url);
    await page.getByRole('button', { name: '共享事件', exact: true }).click();
    await expect(page.getByText('采集诊断', { exact: true })).toBeVisible();
    await expect(page.getByRole('button', { name: '刷新楼层诊断' })).toBeVisible();
    await page.getByRole('button', { name: '通知与维护窗口' }).click();
    await expect(page.getByText('外发默认关闭', { exact: false })).toBeVisible();
  } finally {
    await server?.close();
    if (old === undefined) delete process.env.TWIN_WORK_ORDERS_FILE; else process.env.TWIN_WORK_ORDERS_FILE = old;
    await rm(dir, { recursive: true, force: true });
  }
});
