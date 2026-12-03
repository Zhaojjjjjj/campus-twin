import fs from 'node:fs/promises';
import path from 'node:path';

export const WIDTH = 1280, HEIGHT = 720;
export const colors = { paper: '#FCFBF7', canvas: '#EFF0E8', ink: '#233B2D', green: '#21533D', muted: '#59695F', line: '#CED7CC', tint: '#E5ECE1', dark: '#14282A', light: '#EAF0E8', blue: '#255573', blueBg: '#F2F6F8' };
export const escape = s => String(s).replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
export function text(s, x, y, w, size = 24, opts = {}) {
  const tag = opts.tag ?? 'p';
  const content = escape(s).replace(/\n/g, '<br>');
  return `<${tag} class="${opts.label ? 'label' : 'text'}" style="position:absolute;left:${x}px;top:${y}px;width:${w}px;font-size:${size}px;color:${opts.color ?? colors.ink};font-weight:${opts.weight ?? 400};line-height:${opts.leading ?? 1.3};text-align:${opts.align ?? 'left'};${opts.font ? `font-family:${opts.font};` : ''}">${content}</${tag}>`;
}
export function image(src, x, y, w, h, alt = '') {
  return `<img src="${escape(src)}" alt="${escape(alt)}" style="position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px;object-fit:contain;display:block">`;
}
export function shape(x, y, w, h, fill = 'transparent', opts = {}) {
  return `<div style="position:absolute;left:${x}px;top:${y}px;width:${w}px;height:${h}px;background:${fill};${opts.line ? `border:${opts.lineWidth ?? 1}px solid ${opts.line};` : ''}border-radius:${opts.radius ?? 0}px"></div>`;
}
export function line(x, y, w, color = colors.line, h = 1) { return shape(x, y, w, h, color); }
export function header(prefix, dark = false, label = '项目介绍与演示') {
  const fg = dark ? colors.light : colors.ink;
  return image(prefix + (dark ? 'project-mark-inverse.png' : 'project-mark.png'), 64, 46, 42, 42, '智谷项目标识')
    + text('智谷', 120, 54, 280, 26, { weight: 600, color: fg })
    + text(label, 900, 60, 312, 18, { label: true, align: 'right', color: dark ? '#C3D2CA' : colors.muted });
}
export function foot(s, dark = false) { return text(s, 64, 636, 1152, 16, { label: true, color: dark ? '#C3D2CA' : colors.muted }); }
export function document(title, elements, bg = colors.paper) {
  return `<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)}</title>\n<style>*{box-sizing:border-box;margin:0;padding:0}html{background:${bg}}body{position:relative;width:960pt;height:540pt;overflow:hidden;background:${bg};font-family:"Microsoft YaHei","PingFang SC","Noto Sans CJK SC",sans-serif}p,h1,h2,h3{margin:0;padding:0;border:0;background:transparent;box-shadow:none;overflow-wrap:normal}.label{font-size:16px}img{border:0}@page{size:13.333333in 7.5in;margin:0}</style></head><body>\n${elements.join('\n')}\n</body></html>`;
}

// 实例化技能提供的概览外壳，不重写导航/点击/缩放逻辑。
export async function makeIndex(dir, manifest, title) {
  const skill = process.env.HUASHU_DESIGN_DIR ?? '/Users/ss/.agents/skills/huashu-design';
  let source = await fs.readFile(path.join(skill, 'assets/deck_index.html'), 'utf8');
  const manifestPattern = /window\.DECK_MANIFEST = \[[\s\S]*?\];/;
  if ((source.match(/window\.DECK_MANIFEST =/g) ?? []).length !== 1) throw new Error('Unexpected deck template manifest');
  source = source.replace(manifestPattern, `window.DECK_MANIFEST = ${JSON.stringify(manifest, null, 2)};`)
    .replace('window.DECK_WIDTH = 1920;', 'window.DECK_WIDTH = 1280;')
    .replace('window.DECK_HEIGHT = 1080;', 'window.DECK_HEIGHT = 720;')
    .replace('  // window.DECK_OVERVIEW', "  window.DECK_OVERVIEW = 'grid';\n  // window.DECK_OVERVIEW")
    .replaceAll('1920px', '1280px').replaceAll('1080px', '720px')
    .replace('<title>Deck · Multi-file Slide Index</title>', `<title>${escape(title)}</title>`);
  await fs.writeFile(path.join(dir, 'index.html'), source);
}
