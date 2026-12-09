// STEP Part 21 values used by IFC: references retain their identity until resolved.
export type Value = number | string | null | Ref | Value[];
export interface Ref {
  id: number;
}
export interface Entity {
  id: number;
  type: string;
  args: Value[];
}
function decodeString(token: string) {
  return token
    .slice(1, -1)
    .replace(/''/g, "'")
    .replace(/\\X([24])\\([0-9A-F]+)\\X0\\/gi, (original, width, hex: string) => {
      const digits = Number(width) * 2;
      if (hex.length % digits) return original;
      let result = '';
      for (let i = 0; i < hex.length; i += digits) {
        const code = parseInt(hex.slice(i, i + digits), 16);
        if (code > 0x10ffff) return original;
        result += String.fromCodePoint(code);
      }
      return result;
    });
}
export function readStep(text: string) {
  const start = /\bDATA\s*;/i.exec(text);
  if (
    !/^\s*ISO-10303-21\s*;/i.test(text) ||
    !start ||
    !/\bFILE_SCHEMA\s*\(\s*\(\s*'IFC(?:2X3|4)[^']*'/i.test(text.slice(0, start.index))
  )
    throw new Error('请选择 IFC2x3 或 IFC4 的 STEP 文本文件');
  const token =
    /\s+|\/\*[\s\S]*?\*\/|'(?:''|[^'])*'|"[^"]*"|#\d+|[A-Z_][A-Z_0-9]*|\.[A-Z_0-9]+\.|[+-]?(?:\d+\.?\d*|\.\d+)(?:E[+-]?\d+)?|[(),;=$*]/iy;
  let pos = start.index + start[0].length;
  function next(): string {
    while (pos < text.length) {
      token.lastIndex = pos;
      const m = token.exec(text);
      if (!m) break;
      pos = token.lastIndex;
      if (!/^\s|^\/\*/.test(m[0])) return m[0];
    }
    throw new Error('IFC 数据段不完整或编码不支持');
  }
  function expect(t: string) {
    if (next() !== t) throw new Error('IFC 记录格式无效');
  }
  function args(depth: number): Value[] {
    if (depth > 48) throw new Error('IFC 数据嵌套过深');
    const list: Value[] = [];
    let t = next();
    if (t === ')') return list;
    for (;;) {
      let v: Value;
      if (t === '(') v = args(depth + 1);
      else if (t[0] === '#') v = { id: Number(t.slice(1)) };
      else if (t === '$' || t === '*') v = null;
      else if (t[0] === "'") v = decodeString(t);
      else if (t[0] === '"' || /^\.[A-Z]/i.test(t)) v = t.toUpperCase();
      else if (/^[A-Z]/i.test(t)) {
        expect('(');
        v = args(depth + 1);
      } else if (Number.isFinite(Number(t))) v = Number(t);
      else throw new Error('IFC 属性值无效');
      list.push(v);
      const separator = next();
      if (separator === ')') return list;
      if (separator !== ',') throw new Error('IFC 列表格式无效');
      t = next();
    }
  }
  const entities = new Map<number, Entity>();
  for (;;) {
    const key = next().toUpperCase();
    if (key === 'ENDSEC') {
      expect(';');
      break;
    }
    if (!/^#\d+$/.test(key) || entities.size >= 200000) throw new Error('IFC 记录无效或数量过多');
    const id = Number(key.slice(1));
    if (entities.has(id)) throw new Error('IFC 编号重复');
    expect('=');
    const type = next().toUpperCase();
    expect('(');
    entities.set(id, { id, type, args: args(0) });
    expect(';');
  }
  return entities;
}
