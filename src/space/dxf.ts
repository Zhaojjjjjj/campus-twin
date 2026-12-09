import { ModelGeometry, type Point } from './modelGeometry';

type Pair = [number, string];
interface Entity {
  kind: string;
  fields: Pair[];
}
type Transform = (p: Point) => Point;
const value = (e: Entity, k: number) => e.fields.find(([code]) => code === k)?.[1];
function number(e: Entity, k: number, fallback?: number) {
  const raw = value(e, k);
  if (raw === undefined && fallback !== undefined) return fallback;
  if (!raw || !Number.isFinite(Number(raw))) throw new Error(e.kind + ' 坐标或参数无效');
  return Number(raw);
}
function point(e: Entity, k = 10): Point {
  return [number(e, k), number(e, k + 10), number(e, k + 20, 0)];
}
function sweep(g: ModelGeometry, t: Transform, c: Point, r: number, start: number, angle: number) {
  if (r <= 0) throw new Error('DXF 圆弧半径无效');
  const n = Math.max(2, Math.ceil(Math.abs(angle) / (Math.PI / 36)));
  const at = (a: number): Point => t([c[0] + r * Math.cos(a), c[1] + r * Math.sin(a), c[2]]);
  let prev = at(start);
  for (let i = 1; i <= n; i++) {
    const next = at(start + (angle * i) / n);
    g.line(prev, next);
    prev = next;
  }
}
interface Vertex {
  p: Point;
  bulge: number;
}
function polyline(g: ModelGeometry, t: Transform, vs: Vertex[], closed: boolean) {
  for (let i = 0; i < vs.length - (closed ? 0 : 1); i++) {
    const { p, bulge: b } = vs[i],
      q = vs[(i + 1) % vs.length].p;
    if (!b) {
      g.line(t(p), t(q));
      continue;
    }
    const dx = q[0] - p[0],
      dy = q[1] - p[1];
    if (!dx && !dy) continue;
    const k = (1 - b * b) / (4 * b),
      cx = (p[0] + q[0]) / 2 - dy * k,
      cy = (p[1] + q[1]) / 2 + dx * k;
    sweep(
      g,
      t,
      [cx, cy, p[2]],
      Math.hypot(p[0] - cx, p[1] - cy),
      Math.atan2(p[1] - cy, p[0] - cx),
      4 * Math.atan(b),
    );
  }
}
const metres: Record<number, number> = {
  1: 0.0254,
  2: 0.3048,
  3: 1609.344,
  4: 0.001,
  5: 0.01,
  6: 1,
  7: 1000,
  8: 2.54e-8,
  9: 2.54e-5,
  10: 0.9144,
  11: 1e-10,
  12: 1e-9,
  13: 1e-6,
  14: 0.1,
  15: 10,
  16: 100,
  21: 1200 / 3937,
};
export function parseDxf(text: string, fallback: number) {
  if (text.includes('\0')) throw new Error('请选择 ASCII DXF，二进制 DXF 需先另存为文本格式');
  const raw = text
    .replace(/^\uFEFF/, '')
    .trimEnd()
    .split(/\r\n|\n|\r/);
  if (raw.length % 2 || raw.length > 1800000) throw new Error('DXF 组码不完整或文件过大');
  const entries: Entity[] = [],
    blocks = new Map<string, { base: Point; entries: Entity[] }>();
  let section = '',
    current: Entity | undefined,
    unit = 0,
    pendingUnits = false,
    eof = false,
    hasEntities = false;
  let block: { base: Point; entries: Entity[] } | undefined;
  function collect(e: Entity) {
    if (e.kind === 'SECTION') {
      section = value(e, 2)?.toUpperCase() ?? '';
      if (section === 'ENTITIES') hasEntities = true;
      return;
    }
    if (e.kind === 'ENDSEC') {
      section = '';
      block = undefined;
      return;
    }
    if (e.kind === 'EOF') {
      eof = true;
      return;
    }
    if (section === 'ENTITIES') entries.push(e);
    if (section !== 'BLOCKS') return;
    if (e.kind === 'BLOCK') {
      block = { base: point(e), entries: [] };
      blocks.set((value(e, 2) ?? '').toUpperCase(), block);
    } else if (e.kind === 'ENDBLK') block = undefined;
    else block?.entries.push(e);
  }
  for (let i = 0; i < raw.length; i += 2) {
    const tag = raw[i].trim(),
      s = raw[i + 1].trim(),
      k = Number(tag);
    if (!/^\d+$/.test(tag)) throw new Error('DXF 组码无效');
    if (k === 0) {
      if (current) collect(current);
      current = { kind: s.toUpperCase(), fields: [] };
    } else current?.fields.push([k, s]);
    if (k === 9)
      pendingUnits = s === '$INSUNITS' && current?.kind === 'SECTION' && value(current, 2) === 'HEADER';
    else if (pendingUnits) {
      if (k === 70) unit = Number(s);
      pendingUnits = false;
    }
  }
  if (current) collect(current);
  if (!hasEntities || !eof) throw new Error('DXF 缺少完整的 ENTITIES 段或 EOF 标记');
  if (unit !== 0 && !metres[unit]) throw new Error('DXF 长度单位不支持，请以米或毫米重新导出');
  const g = new ModelGeometry(unit === 0 ? fallback : metres[unit]);
  if (!unit) g.notice('文件未声明单位，已使用所选 DXF 单位');
  let visited = 0;
  function render(list: Entity[], t: Transform, ancestry: string[]) {
    for (let i = 0; i < list.length; i++) {
      if (++visited > 200000) throw new Error('DXF 块展开后过于复杂');
      const e = list[i];
      if (number(e, 67, 0) === 1) continue; // paper space
      if (number(e, 210, 0) !== 0 || number(e, 220, 0) !== 0 || number(e, 230, 1) !== 1) {
        g.notice('已跳过非默认拉伸方向的 ' + e.kind);
        continue;
      }
      switch (e.kind) {
        case 'LINE':
          g.line(t(point(e)), t(point(e, 11)));
          break;
        case '3DFACE': {
          const a = t(point(e)),
            b = t(point(e, 11)),
            c = t(point(e, 12));
          g.triangle(a, b, c);
          if (value(e, 13) !== undefined) {
            const d = t(point(e, 13));
            if (c.some((n, k) => n !== d[k])) g.triangle(a, c, d);
          }
          break;
        }
        case 'LWPOLYLINE': {
          const vs: Vertex[] = [],
            z = number(e, 38, 0);
          for (const [code, s] of e.fields) {
            if ([10, 20, 42].includes(code) && (!s || !Number.isFinite(Number(s))))
              throw new Error('DXF 多段线坐标或圆弧参数无效');
            if (code === 10) vs.push({ p: [Number(s), NaN, z], bulge: 0 });
            const v = vs.at(-1);
            if (v && code === 20) v.p[1] = Number(s);
            if (v && code === 42) v.bulge = Number(s);
          }
          polyline(g, t, vs, !!(number(e, 70, 0) & 1));
          break;
        }
        case 'POLYLINE': {
          const vs: Vertex[] = [],
            flags = number(e, 70, 0);
          while (list[i + 1]?.kind === 'VERTEX') {
            const v = list[++i];
            if (!(flags & (16 | 64))) {
              const p = point(v);
              if (!(flags & 8)) p[2] = number(e, 30, 0);
              vs.push({ p, bulge: number(v, 42, 0) });
            }
          }
          if (flags & (16 | 64)) g.notice('已跳过 POLYLINE 网格');
          else polyline(g, t, vs, !!(flags & 1));
          break;
        }
        case 'ARC':
        case 'CIRCLE': {
          const start = (number(e, 50, 0) * Math.PI) / 180,
            end = (number(e, 51, 360) * Math.PI) / 180;
          const turn = 2 * Math.PI,
            angle = (((end - start) % turn) + turn) % turn || turn;
          sweep(g, t, point(e), number(e, 40), start, angle);
          break;
        }
        case 'INSERT': {
          const key = (value(e, 2) ?? '').toUpperCase(),
            ref = blocks.get(key);
          if (!ref || ancestry.includes(key) || ancestry.length >= 24)
            throw new Error('DXF 块引用不存在、循环或过深');
          if (number(e, 70, 1) !== 1 || number(e, 71, 1) !== 1) {
            g.notice('已跳过阵列 INSERT');
            break;
          }
          const pos = point(e),
            angle = (number(e, 50, 0) * Math.PI) / 180;
          const sx = number(e, 41, 1),
            sy = number(e, 42, 1),
            sz = number(e, 43, 1);
          render(
            ref.entries,
            (p) => {
              const x = (p[0] - ref.base[0]) * sx,
                y = (p[1] - ref.base[1]) * sy;
              return t([
                pos[0] + x * Math.cos(angle) - y * Math.sin(angle),
                pos[1] + x * Math.sin(angle) + y * Math.cos(angle),
                pos[2] + (p[2] - ref.base[2]) * sz,
              ]);
            },
            [...ancestry, key],
          );
          break;
        }
        case 'SEQEND':
          break;
        default:
          g.notice('已跳过 ' + e.kind.slice(0, 50));
      }
    }
  }
  render(entries, (p) => p, []);
  return g;
}
