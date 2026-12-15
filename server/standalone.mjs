import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { resolve, sep, extname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { orderService } from './orders.mjs';
import { orderFile } from './database.mjs';
import { backupPolicy, scheduleBackups } from './scheduled-backup.mjs';

export function standaloneConfig(env = process.env) {
  const host = env.TWIN_HOST ?? '127.0.0.1';
  const raw = env.TWIN_PORT ?? '4173';
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) > 65535) throw new Error('TWIN_PORT 必须为 0–65535 的整数');
  if (!host || /[\s/\\]/.test(host)) throw new Error('TWIN_HOST 无效');
  const allowedHosts = (env.TWIN_ALLOWED_HOSTS ?? '').split(',').map(s => s.trim().toLowerCase()).filter(Boolean);
  if (allowedHosts.some(h => !/^(?:[a-z0-9.-]+|\[[a-f0-9:]+\])$/.test(h))) throw new Error('TWIN_ALLOWED_HOSTS 仅接受主机名');
  if (!['127.0.0.1', 'localhost', '::1'].includes(host) && !allowedHosts.length) throw new Error('公开监听必须显式设置 TWIN_ALLOWED_HOSTS');
  let publicOrigin;
  if (env.TWIN_PUBLIC_ORIGIN) {
    const url = new URL(env.TWIN_PUBLIC_ORIGIN);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.pathname !== '/' || url.search || url.hash) throw new Error('TWIN_PUBLIC_ORIGIN 必须为不含路径的 HTTP(S) Origin');
    publicOrigin = url.origin;
  }
  backupPolicy(env);
  return { host, port: Number(raw), allowedHosts: allowedHosts.length ? allowedHosts : ['127.0.0.1', 'localhost', '[::1]'], publicOrigin };
}
const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.ico': 'image/x-icon' };
const routeLabel = path => path.startsWith('/api/') ? /^\/api\/(work-orders|assets|incidents|space|telemetry|inspections|acceptance|duty-roster|ifc-bindings|shift-summary|notifications)(?:\/|$)/.exec(path)?.[1] ?? 'api:unknown' : path.startsWith('/health/') ? 'health' : 'static';

export async function startApplication({ root = fileURLToPath(new URL('../dist/', import.meta.url)), filename, env = process.env, log = entry => console.log(JSON.stringify(entry)) } = {}) {
  const config = standaloneConfig(env);
  const directory = await realpath(root);
  for (const entry of ['index.html', 'space-admin.html', 'twin-config.json']) {
    const file = await realpath(resolve(directory, entry));
    if (!file.startsWith(directory + sep) || !(await stat(file)).isFile()) throw new Error('构建产物不完整，请先运行 npm run build');
  }
  const database = filename ?? env.TWIN_WORK_ORDERS_FILE ?? orderFile();
  let service, closing, ready = false, stopBackups;
  const server = createServer(async (req, res) => {
    const start = performance.now(), requestId = randomUUID();
    const rawPath = (req.url ?? '').split('?')[0];
    res.setHeader('X-Request-Id', requestId);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.once('finish', () => log({ type: 'request', requestId, route: routeLabel(rawPath), method: req.method, status: res.statusCode, durationMs: Math.round(performance.now() - start) }));
    const json = (status, body) => { res.statusCode = status; res.setHeader('Content-Type', 'application/json; charset=utf-8'); res.setHeader('Cache-Control', 'no-store'); res.end(JSON.stringify(body)); };
    try {
      let authority;
      try { authority = new URL('http://' + req.headers.host); } catch { return json(400, { error: 'Host 无效' }); }
      if (!req.headers.host || authority.username || authority.password || !config.allowedHosts.includes(authority.hostname.toLowerCase())) return json(403, { error: 'Host 未获授权' });
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && req.headers.origin) {
        const expected = config.publicOrigin ?? `http://${req.headers.host}`;
        if (req.headers.origin !== expected) return json(403, { error: '来源无效' });
      }
      if (rawPath === '/health/live' || rawPath === '/health/ready') {
        if (!['GET', 'HEAD'].includes(req.method)) return json(405, { error: '仅支持读取' });
        const health = service.health();
        const isReady = ready && health.ready;
        return json(rawPath.endsWith('/live') || isReady ? 200 : 503, rawPath.endsWith('/live') ? { live: true } : { ready: isReady, degraded: Boolean(health.collector?.configured && !health.collector.connected) });
      }
      if (!ready) return json(503, { error: '服务尚未就绪' });
      if (rawPath === '/api' || rawPath.startsWith('/api/')) {
        await service(req, res, () => json(404, { error: '接口不存在' }));
        return;
      }
      if (!['GET', 'HEAD'].includes(req.method)) return json(405, { error: '静态资源仅支持读取' });
      let path;
      try { path = decodeURIComponent(rawPath); } catch { return json(400, { error: '路径无效' }); }
      if (!path.startsWith('/') || path.includes('\\') || path.includes('\0') || path.split('/').some(p => p === '..' || p.startsWith('.'))) return json(403, { error: '路径不允许' });
      if (path === '/') path = '/index.html';
      const candidate = resolve(directory, '.' + path);
      const file = await realpath(candidate);
      if (!file.startsWith(directory + sep) || !mime[extname(file).toLowerCase()] || !(await stat(file)).isFile()) return json(404, { error: '资源不存在' });
      const metadata = await stat(file);
      res.setHeader('Content-Type', mime[extname(file).toLowerCase()]);
      res.setHeader('Cache-Control', path === '/twin-config.json' || path.endsWith('.html') ? 'no-store' : /\/assets\/.+-[\w-]+\./.test(path) ? 'public, max-age=31536000, immutable' : 'no-cache');
      res.setHeader('Content-Length', metadata.size);
      if (req.method === 'HEAD') return res.end();
      const stream = createReadStream(file);
      stream.on('error', () => res.destroy());
      res.once('close', () => stream.destroy());
      stream.pipe(res);
    } catch (error) {
      if (res.headersSent) return res.destroy();
      const missing = ['ENOENT', 'ENOTDIR'].includes(error.code);
      if (!missing) log({ type: 'error', requestId, category: 'request-failed' });
      json(missing ? 404 : 503, { error: missing ? '资源不存在' : '服务暂不可用' });
    }
  });
  server.requestTimeout = 30_000;
  server.headersTimeout = 15_000;
  service = orderService(database, server, { env });
  async function close() {
    if (closing) return closing;
    ready = false;
    closing = (async () => {
      stopBackups?.();
      if (server.listening) await new Promise((done, reject) => {
        const deadline = setTimeout(() => server.closeAllConnections(), 5_000);
        deadline.unref();
        server.close(error => { clearTimeout(deadline); error ? reject(error) : done(); });
        server.closeIdleConnections();
      });
      await service.close();
    })();
    return closing;
  }
  try {
    await service.initialize();
    await new Promise((done, reject) => { server.once('error', reject); server.listen(config.port, config.host, () => { server.removeListener('error', reject); done(); }); });
    stopBackups = scheduleBackups(server, { filename: database, env });
    ready = true;
    const address = server.address();
    return { server, address: `http://${config.host.includes(':') ? '[' + config.host + ']' : config.host}:${address.port}/`, close };
  } catch (error) { await close(); throw error; }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const application = await startApplication();
    console.log(JSON.stringify({ type: 'ready', address: application.address }));
    for (const signal of ['SIGINT', 'SIGTERM'])
      process.once(signal, () => {
        void application.close().catch(() => {
          console.error(JSON.stringify({ type: 'shutdown-failed' }));
          process.exitCode = 1;
        });
      });
  } catch { console.error(JSON.stringify({ type: 'startup-failed', message: '请检查构建产物、Node 版本、存储权限和服务端配置' })); process.exitCode = 1; }
}
