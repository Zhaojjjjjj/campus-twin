import fs from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const project = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(path.join(project, 'package.json'));
const { chromium } = require('playwright');
const tools = process.env.PPT_TOOLS_DIR ?? path.join(process.env.PI_SCRATCH_DIR, 'twin-ppt-tools');
const sharp = createRequire(path.join(tools, 'package.json'))('sharp');
const output = path.join(project, 'presentation/assets');
await fs.mkdir(output, { recursive: true });

// 记录应用源码，供交付时验证本次只增加宣讲资料。
const checksums = {};
async function walk(dir) {
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name);
    if (entry.isDirectory()) await walk(file);
    else checksums[path.relative(project, file)] = crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');
  }
}
await walk(path.join(project, 'src'));
for (const name of ['index.html', 'package.json', 'README.md']) checksums[name] = crypto.createHash('sha256').update(await fs.readFile(path.join(project, name))).digest('hex');
await fs.writeFile(path.join(process.env.PI_SCRATCH_DIR, 'ppt-app-source-before.json'), JSON.stringify(checksums, null, 2));

const browser = await chromium.launch({ channel: 'chrome', headless: true,
  args: ['--enable-webgl', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
const errors = [];
page.on('pageerror', error => errors.push(error.message));
await page.goto(process.env.TWIN_URL ?? 'http://127.0.0.1:4173/', { waitUntil: 'networkidle' });
await page.waitForFunction(() => Boolean(window.__twin?.store));
await page.addStyleTag({ content: '#fps { visibility:hidden !important }' });

const metadata = await page.evaluate(() => {
  const t = window.__twin;
  const counts = {};
  for (const info of t.store.assets.values()) counts[info.type] = (counts[info.type] ?? 0) + 1;
  const mark = document.querySelector('.brand-mark');
  const clone = mark.cloneNode(true);
  const colorCanvas = document.createElement('canvas');
  colorCanvas.width = colorCanvas.height = 1;
  const ctx = colorCanvas.getContext('2d');
  const toHex = c => {
    if (c === 'none') return 'none';
    ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1);
    return '#' + Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3).map(v => v.toString(16).padStart(2, '0')).join('');
  };
  const source = [mark, ...mark.querySelectorAll('*')];
  const dest = [clone, ...clone.querySelectorAll('*')];
  source.forEach((el, i) => {
    const style = getComputedStyle(el);
    for (const key of ['fill', 'stroke']) dest[i].setAttribute(key, toHex(style.getPropertyValue(key)));
  });
  clone.setAttribute('xmlns', 'http://www.w3.org/2000/svg');
  clone.setAttribute('width', '512'); clone.setAttribute('height', '512');
  const inverse = clone.cloneNode(true);
  const accent = clone.querySelector('rect').getAttribute('fill');
  const surface = clone.querySelector('path').getAttribute('stroke');
  inverse.querySelector('rect').setAttribute('fill', surface);
  inverse.querySelector('path').setAttribute('stroke', accent);
  return { total: t.store.assets.size, counts, source: t.store.sourceLabel, buildings: t.buildings.map(b => b.cfg),
    logo: clone.outerHTML, inverseLogo: inverse.outerHTML, accent, surface };
});
await fs.writeFile(path.join(output, 'project-mark.svg'), metadata.logo);
await fs.writeFile(path.join(output, 'project-mark-inverse.svg'), metadata.inverseLogo);
await sharp(Buffer.from(metadata.logo)).png().toFile(path.join(output, 'project-mark.png'));
await sharp(Buffer.from(metadata.inverseLogo)).png().toFile(path.join(output, 'project-mark-inverse.png'));

const captures = [];
async function paint() {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await page.evaluate(() => { const t = window.__twin; t.resetView(0); t.engine.renderer.render(t.engine.scene, t.engine.camera); });
}
async function capture(name, description, hero = false) {
  if (hero) await page.addStyleTag({ content: '#ui { display:none !important } #viewport { inset:0 !important }' });
  await paint();
  await page.screenshot({ path: path.join(output, name + '.jpg'), type: 'jpeg', quality: 90, animations: 'disabled' });
  const context = await page.evaluate(() => window.__twin.context);
  const image = await sharp(path.join(output, name + '.jpg')).metadata();
  captures.push({ file: name + '.jpg', description, context, width: image.width, height: image.height });
  console.log(`Captured ${name}: ${image.width}×${image.height}`);
}
await capture('overview-ui', '当前版本日间园区总览');
await page.evaluate(() => window.__twin.enterBuilding('A'));
await capture('building-ui', 'A座建筑视图与楼层入口');
await page.evaluate(() => document.getElementById('btn-explode').click());
await page.evaluate(() => {
  const t = window.__twin;
  const b = t.buildings.find(b => b.cfg.id === 'A');
  b.update(1, 0, { alarm: t.store.alarmActive, night: t.engine.nightFactor });
});
await page.waitForFunction(() => { const b = window.__twin.buildings.find(b => b.cfg.id === 'A'); return b.floors[7].group.position.y > 50; }, {}, { timeout: 6000 });
metadata.animationCapture = '展开素材使用现有场景更新函数推进到稳定动画帧，不改模型数据。';
await capture('exploded-ui', 'A座楼层展开视图');
await page.evaluate(() => { window.__twin.enterFloor(2); });
await capture('floor-ui', 'A座3F单层剖面');
await page.evaluate(() => {
  const t = window.__twin;
  if (!t.store.getState('A-F3-L1')?.on) t.store.command({ type: 'light.toggle', id: 'A-F3-L1' });
  t.showAssetDetail('A-F3-L1');
});
await capture('device-on-ui', '照明设备档案与开启状态（模拟）');
await page.evaluate(() => document.querySelector('#detail .d-actions .btn').click());
await capture('device-off-ui', '照明指令执行后的关闭状态（模拟）');
await page.evaluate(() => { window.__twin.enterFloor(2); window.__twin.store.injectAlarm(true); });
await capture('fire-drill-ui', '模拟消防演练与联动提示');
await page.evaluate(() => { window.__twin.store.injectAlarm(false); window.__twin.showAssetDetail('A-EL1'); });
await capture('elevator-ui', '电梯状态档案与楼层召唤入口（模拟）');
await page.evaluate(() => { window.__twin.goCampus(); document.getElementById('btn-night').click(); });
await capture('night-ui', '园区夜景与场景时间工具');
await page.evaluate(() => document.getElementById('btn-day').click());
await capture('overview-hero', '从真实运行场景取得的无HUD日间模型素材', true);
await page.evaluate(() => document.getElementById('btn-night').click());
await capture('night-hero', '从真实运行场景取得的无HUD夜景模型素材', true);
await page.evaluate(() => { document.getElementById('btn-day').click(); window.__twin.enterBuilding('A'); window.__twin.enterFloor(2); });
await capture('floor-hero', '从真实运行场景取得的无HUD楼层模型素材', true);

metadata.capturedAt = new Date().toISOString();
metadata.captures = captures;
metadata.scriptErrors = errors;
metadata.presentationRetouch = '界面隐藏性能数字，hero隐藏HUD；操作状态来自项目现有模拟指令，未伪造模型或外接真实设备。';
await fs.writeFile(path.join(output, 'capture-meta.json'), JSON.stringify(metadata, null, 2));
await browser.close();
if (errors.length) throw new Error(errors.join('\n'));
console.log(`Asset total verified: ${metadata.total}; ${captures.length} screenshots; no script errors`);
