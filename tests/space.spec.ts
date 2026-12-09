import { test, expect } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createServer, type ViteDevServer } from 'vite';
import { openAccounts, manageAccount } from '../server/accounts.mjs';
import { runBackup } from '../server/backup.mjs';
import { modelPoint } from '../server/model-location.mjs';

test('管理员复制楼栋、单层合并会议室、迁移绑定并发布同一模型目录', async ({ page }) => {
  test.setTimeout(180000);
  const dir = await mkdtemp(join(tmpdir(), 'space-edit-')),
    file = join(dir, 'work.sqlite');
  const old = process.env.TWIN_WORK_ORDERS_FILE,
    backup = process.env.TWIN_BACKUP_ENABLED;
  process.env.TWIN_WORK_ORDERS_FILE = file;
  process.env.TWIN_BACKUP_ENABLED = 'false';
  let server: ViteDevServer | undefined;
  try {
    const accounts = await openAccounts(file + '.accounts.sqlite');
    const password = await manageAccount(accounts, 'create', 'planner', 'admin');
    const read = await manageAccount(accounts, 'create', 'reader', 'viewer');
    accounts.close();
    server = await createServer({ server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
    await server.listen();
    const addr = server.resolvedUrls!.local[0];
    const request = page.request;
    const api = (path: string) => addr + 'api/' + path;
    await page.goto(addr + 'space-admin.html');
    await page.getByLabel('管理员账号').fill('planner');
    await page.getByLabel('密码', { exact: true }).fill(password);
    await page.getByRole('button', { name: '登录空间管理' }).click();
    await page.getByRole('button', { name: '复制为新楼栋' }).click();
    await page.getByLabel('楼栋编号', { exact: true }).fill('E');
    await page.getByLabel('楼栋名称', { exact: true }).fill('东区办公楼');
    await page.getByLabel('层数', { exact: true }).fill('2');
    await page.getByLabel('中心 X（米）').fill('-52');
    await page.getByLabel('中心 Z（米）').fill('-26');
    await page.getByRole('button', { name: '保存草稿并检查影响' }).click();
    await expect(page.locator('#message')).toContainText('重叠');
    await page.getByLabel('中心 X（米）').fill('88');
    await page.getByRole('button', { name: '查看当前楼层' }).click();
    await expect(page.locator('#message')).toContainText('预览已更新', { timeout: 20000 });
    const save = async () => {
      await page.getByRole('button', { name: '保存草稿并检查影响' }).click();
      await expect(page.locator('#message')).toContainText('草稿已保存', { timeout: 30000 });
    };
    await save();
    expect(await (await request.get(api('space'))).json()).toHaveLength(0);
    await page.reload();
    await page.getByLabel('楼栋或草稿').selectOption('E');
    await page.getByRole('button', { name: '确认发布' }).click();
    await expect(page.locator('#message')).toContainText('楼栋已发布', { timeout: 15000 });
    const first = (await (await request.get(api('space'))).json())[0];
    expect(first.building.floors).toBe(2);
    const model = 'E-F2-SE-2';
    expect(
      (
        await request.post(api('assets'), {
          data: {
            id: 'field-s',
            name: '会议室探头',
            buildingId: 'E',
            floorIdx: 1,
            roomId: 'E-F2-R2',
            modelId: model,
          },
        })
      ).ok(),
    ).toBe(true);
    const order = await request.post(api('work-orders'), {
      data: {
        assetId: model,
        eventKey: 'sample/order',
        source: 'manual',
        title: '改造前记录',
        startedAtMs: Date.now(),
        owner: '运维',
        note: '检查',
      },
    });
    expect(order.ok()).toBe(true);
    await page.getByLabel('编辑楼层').selectOption('1');
    await page.getByRole('button', { name: '与下一间合并' }).first().click();
    await page.getByLabel('北侧房间 1 名称').fill('联合会议室');
    await page.getByLabel('北侧房间 1 用途').selectOption('meeting');
    await save();
    await expect(page.locator('#impact')).toContainText('field-s');
    await page.getByRole('button', { name: '确认发布' }).click();
    await expect(page.locator('#message')).toContainText('逐项选择');
    const staged = (await (await request.get(api('space/manage'))).json()).drafts[0];
    expect(
      (
        await request.post(api('space/publish'), { data: { id: 'E', base: 1, token: 'stale', moves: [] } })
      ).status(),
    ).toBe(409);
    expect(
      (
        await request.post(api('space/publish'), {
          data: {
            id: 'E',
            base: 1,
            token: staged.token,
            moves: [{ id: 'field-s', revision: 1, target: 'E-EL1' }],
          },
        })
      ).status(),
    ).toBe(409);
    expect((await (await request.get(api('space'))).json())[0].revision).toBe(1);
    await page.locator('#impact select').selectOption('E-F2-SE-1');
    await page.getByRole('button', { name: '确认发布' }).click();
    await expect(page.locator('#message')).toContainText('楼栋已发布', { timeout: 15000 });
    const second = (await (await request.get(api('space'))).json())[0];
    expect(second.revision).toBe(2);
    expect(second.assets.filter((a: any) => a.floorIdx === 0)).toEqual(
      first.assets.filter((a: any) => a.floorIdx === 0),
    );
    expect(second.assets.find((a: any) => a.id === 'E-F2-SE-3').roomId).toBe('E-F2-R3');
    expect((await (await request.get(api('assets/field-s'))).json()).asset.modelId).toBe('E-F2-SE-1');
    const plan = await request.post(api('inspections'), {
      data: {
        name: '新楼消防',
        day: '2026-12-09',
        owner: '值班',
        requestId: 'new-building',
        buildingId: 'E',
        floor: 1,
        type: 'hydrant',
      },
    });
    expect(plan.ok()).toBe(true);
    expect((await plan.json()).items[0].location).toContain('东区办公楼');
    await page.goto(addr);
    await page.getByRole('button', { name: '搜索设备', exact: true }).click();
    await page.locator('#asset-search').fill('E-F2-SE-1');
    await page.locator('#workspace-search-list button').first().click();
    await expect(page.locator('#detail')).toContainText('联合会议室');
    const actual = await page.evaluate(() =>
      window.__twin.buildings
        .find((b) => b.cfg.id === 'E')!
        .loadFloor(1)
        .assets.map((a) => a.info.id)
        .sort(),
    );
    expect(actual).toEqual(
      second.assets
        .filter((a: any) => a.floorIdx === 1)
        .map((a: any) => a.id)
        .sort(),
    );
    await runBackup('create', join(dir, 'copy.json'), undefined, file);
    await runBackup('restore', join(dir, 'copy.json'), join(dir, 'restored.sqlite'));
    const restored = new DatabaseSync(join(dir, 'restored.sqlite'));
    expect(modelPoint('E-F2-SE-1', restored).roomName).toBe('联合会议室');
    expect(
      JSON.parse(restored.prepare('SELECT data FROM orders').get()!.data as string).locationText,
    ).toContain('创业团队会议室');
    restored.close();
    await request.post(api('work-orders/session'), { data: { name: 'reader', password: read } });
    expect((await request.post(api('space/publish'), { data: {} })).status()).toBe(403);
  } finally {
    await server?.close();
    if (old === undefined) delete process.env.TWIN_WORK_ORDERS_FILE;
    else process.env.TWIN_WORK_ORDERS_FILE = old;
    if (backup === undefined) delete process.env.TWIN_BACKUP_ENABLED;
    else process.env.TWIN_BACKUP_ENABLED = backup;
    await rm(dir, { recursive: true, force: true });
  }
});
