import { test, expect } from '@playwright/test';
import { existsSync } from 'node:fs';
import { mkdtemp, writeFile, mkdir, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { request as httpRequest } from 'node:http';
import { accountService, openAccounts, manageAccount } from '../server/accounts.mjs';

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), 'twin-standalone-'));
  const root = join(dir, 'public');
  await mkdir(root);
  await writeFile(join(root, 'index.html'), '<!doctype html><title>Isolated campus</title>');
  await writeFile(join(root, 'space-admin.html'), '<!doctype html><title>Isolated space</title>');
  await writeFile(join(root, 'twin-config.json'), '{}');
  await writeFile(join(dir, 'private.sqlite'), 'must not be served');
  await symlink(join(dir, 'private.sqlite'), join(root, 'escape.txt'));
  return { dir, root, filename: join(dir, 'orders.sqlite') };
}

async function raw(url: string, path: string, headers: Record<string, string> = {}, method = 'GET') {
  return await new Promise<{ status: number; headers: Record<string, any>; body: string }>((resolve, reject) => {
    const request = httpRequest(new URL(url), { path, method, headers }, response => {
      const chunks: Buffer[] = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({ status: response.statusCode!, headers: response.headers, body: Buffer.concat(chunks).toString() }));
    });
    request.on('error', reject);
    request.end();
  });
}

test('独立服务校验监听配置且默认不公开网络接口', async () => {
  expect(existsSync(new URL('../server/standalone.mjs', import.meta.url))).toBe(true);
  const { standaloneConfig } = await import('../server/standalone.mjs');
  expect(standaloneConfig({})).toMatchObject({ host: '127.0.0.1', port: 4173 });
  expect(() => standaloneConfig({ TWIN_PORT: '-1' })).toThrow();
  expect(() => standaloneConfig({ TWIN_PORT: '4.5' })).toThrow();
  expect(() => standaloneConfig({ TWIN_HOST: '0.0.0.0' })).toThrow(/Host|HOST|主机/);
  expect(() => standaloneConfig({ TWIN_PUBLIC_ORIGIN: 'https://example.test/path' })).toThrow();
});

test('独立构建服务提供静态页、健康、已认证 API 并隔离私有文件', async () => {
  expect(existsSync(new URL('../server/standalone.mjs', import.meta.url))).toBe(true);
  const { startApplication } = await import('../server/standalone.mjs');
  const f = await fixture();
  let application: Awaited<ReturnType<typeof startApplication>> | undefined;
  const logs: string[] = [];
  try {
    const accounts = await openAccounts(f.filename + '.accounts.sqlite');
    const password = await manageAccount(accounts, 'create', 'local-admin', 'admin');
    accounts.close();
    application = await startApplication({ root: f.root, filename: f.filename, env: { TWIN_PORT: '0', TWIN_BACKUP_ENABLED: 'false' }, log: (entry: unknown) => logs.push(JSON.stringify(entry)) });
    const address = application.address;
    expect((await fetch(address)).status).toBe(200);
    expect(await (await fetch(address + 'space-admin.html')).text()).toContain('Isolated space');
    expect((await fetch(address + 'health/live')).status).toBe(200);
    expect(await (await fetch(address + 'health/ready')).json()).toMatchObject({ ready: true });
    expect((await fetch(address + 'twin-config.json')).headers.get('cache-control')).toContain('no-store');
    expect((await fetch(address + 'api/unknown')).status).toBe(404);
    expect((await fetch(address + 'api/incidents')).status).toBe(401);
    const login = await fetch(address + 'api/work-orders/session', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: new URL(address).origin }, body: JSON.stringify({ name: 'local-admin', password }) });
    expect(login.status).toBe(200);
    const cookie = login.headers.get('set-cookie')!.split(';')[0];
    expect((await fetch(address + 'api/incidents', { headers: { Cookie: cookie } })).status).toBe(200);
    for (const path of ['/../private.sqlite', '/%2e%2e/private.sqlite', '/%2e%2e%2fprivate.sqlite', '/escape.txt', '/orders.sqlite', '/.env']) {
      const response = await raw(address, path);
      expect(response.status, path).toBeGreaterThanOrEqual(400);
      expect(response.body).not.toContain('must not be served');
    }
    expect((await raw(address, '/index.html', {}, 'HEAD')).body).toBe('');
    expect((await raw(address, '/', { Host: 'untrusted.test' })).status).toBe(403);
    expect((await raw(address, '/api/work-orders/session', { Origin: 'https://untrusted.test' }, 'DELETE')).status).toBe(403);
    expect((await raw(address, '/health/live', { 'X-Forwarded-Host': 'untrusted.test', 'X-Forwarded-Proto': 'https' })).status).toBe(200);
    const output = logs.join('\n');
    expect(output).toContain('request');
    expect(output).not.toContain(password);
    expect(output).not.toContain(cookie);
    expect(output).not.toContain(f.filename);
    expect(output).not.toContain('untrusted.test');
    await application.close();
    await application.close();
    const second = await startApplication({ root: f.root, filename: f.filename, env: { TWIN_PORT: '0', TWIN_BACKUP_ENABLED: 'false' }, log() {} });
    expect((await fetch(second.address + 'health/ready')).status).toBe(200);
    expect((await fetch(second.address + 'api/incidents', { headers: { Cookie: cookie } })).status).toBe(200);
    await second.close();
  } finally {
    await application?.close();
    await rm(f.dir, { recursive: true, force: true });
  }
});

test('账号服务关闭可安全重试且关闭后不重新创建连接', async () => {
  const f = await fixture();
  try {
    const service = accountService(f.filename + '.accounts.sqlite');
    expect(typeof service.close).toBe('function');
    await service.dutyStaff();
    await service.close();
    await service.close();
    await expect(service.dutyStaff()).rejects.toThrow(/关闭/);
  } finally { await rm(f.dir, { recursive: true, force: true }); }
});
