import { platform, arch, release } from 'node:os';
import { createHash } from 'node:crypto';
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';

export function percentile(values, fraction) {
  if (!values.length || values.some(n => !Number.isFinite(n)) || fraction < 0 || fraction > 1) throw new Error('统计样本无效');
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.max(0, Math.ceil(fraction * sorted.length) - 1)];
}
export function comparePerformance(baseline, current, allowedRegression) {
  if (allowedRegression === undefined || !baseline) return { status: 'report-only', failures: [] };
  if (!Number.isFinite(allowedRegression) || allowedRegression < 0) throw new Error('回归幅度必须为非负数');
  if (JSON.stringify(baseline.environment) !== JSON.stringify(current.environment)) return { status: 'incomparable', failures: ['运行环境或构建模式不匹配'] };
  const failures = [];
  for (const [name, metric] of Object.entries(baseline.metrics)) {
    for (const field of ['p50', 'p95']) {
      const actual = current.metrics[name]?.[field];
      if (!Number.isFinite(actual) || actual > metric[field] * (1 + allowedRegression)) failures.push(name + '.' + field);
    }
  }
  return { status: failures.length ? 'failed' : 'passed', failures };
}
export async function measurePerformance({ url = process.env.TWIN_TEST_URL ?? 'http://127.0.0.1:5173', samples = 5 } = {}) {
  if (!Number.isSafeInteger(samples) || samples < 3 || samples > 30) throw new Error('样本数必须为 3–30');
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: process.env.TWIN_SOFTWARE_RENDERER === '1' ? ['--use-angle=swiftshader', '--enable-unsafe-swiftshader'] : [] });
  const rows = []; let renderer, mode;
  try {
    for (let sample = 0; sample < samples + 1; sample++) {
      const context = await browser.newContext({ viewport: { width: 1440, height: 960 }, deviceScaleFactor: 1, reducedMotion: 'reduce' });
      try {
        const page = await context.newPage();
        await page.goto(url);
        await page.waitForFunction(() => Boolean(window.__twin?.engine));
        const data = await page.evaluate(async () => {
          const twin = window.__twin;
          const frame = () => new Promise(r => requestAnimationFrame(r));
          await frame();
          const firstFrameMs = performance.now();
          const start = performance.now(); twin.enterBuilding('A'); twin.enterFloor(2);
          while (twin.context.mode !== 'floor' || twin.context.floorIdx !== 2 || !twin.buildings.find(b => b.cfg.id === 'A').floors[2]) await frame();
          const floorMs = performance.now() - start;
          for (let i = 0; i < 10; i++) await frame();
          const times = []; let previous = performance.now();
          for (let i = 0; i < 45; i++) { await frame(); const now = performance.now(); times.push(now - previous); previous = now; }
          const info = twin.engine.renderer.info;
          const gl = twin.engine.renderer.getContext();
          return { firstFrameMs, floorMs, frameMs: times, geometries: info.memory.geometries, textures: info.memory.textures, drawCalls: info.render.calls, heap: performance.memory?.usedJSHeapSize, renderer: gl.getParameter(gl.RENDERER), mode: document.querySelector('script[src*="@vite/client"]') ? 'development' : 'production' };
        });
        renderer = data.renderer; mode = data.mode;
        if (sample) rows.push(data);
      } finally { await context.close(); }
    }
    const metrics = {};
    for (const name of ['firstFrameMs', 'floorMs', 'geometries', 'textures', 'drawCalls', 'heap']) {
      const values = rows.map(r => r[name]).filter(Number.isFinite);
      if (values.length) metrics[name] = { p50: percentile(values, 0.5), p95: percentile(values, 0.95) };
    }
    const frames = rows.flatMap(r => r.frameMs); metrics.frameMs = { p50: percentile(frames, 0.5), p95: percentile(frames, 0.95) };
    const build = createHash('sha256').update(await readFile(new URL('../src/main.ts', import.meta.url))).digest('hex');
    return { environment: { browser: browser.version(), platform: platform(), arch: arch(), os: release(), renderer, viewport: '1440x960', dpr: 1, mode, samples }, build, metrics, rows };
  } finally { await browser.close(); }
}
export async function performanceCli(args = process.argv.slice(2), { measure = measurePerformance } = {}) {
  const value = key => args.find(a => a.startsWith(key + '='))?.slice(key.length + 1);
  const report = await measure({ samples: Number(value('--samples') ?? 5) });
  const baselinePath = value('--baseline');
  const baseline = baselinePath ? JSON.parse(await readFile(baselinePath, 'utf8')) : undefined;
  const allowed = value('--regression');
  const comparison = comparePerformance(baseline, report, allowed === undefined ? undefined : Number(allowed));
  const output = value('--output') ?? resolve(tmpdir(), 'campus-scene-performance-' + Date.now() + '.json');
  await writeFile(output, JSON.stringify({ ...report, comparison }, null, 2), { flag: 'wx' });
  console.log(JSON.stringify({ output, metrics: report.metrics, comparison }, null, 2));
  if (comparison.status === 'failed' || comparison.status === 'incomparable') process.exitCode = 1;
  return { output, report, comparison };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await performanceCli();
