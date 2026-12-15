import { maxModelValues, modelBounds, type ImportedModel } from '../../shared/space-model.mjs';

export type Point = [number, number, number];
export class ModelGeometry {
  lines: number[] = [];
  faces: number[] = [];
  components: NonNullable<ImportedModel['components']> = [];
  private skipped = new Map<string, number>();
  notice(reason: string) {
    this.skipped.set(reason, (this.skipped.get(reason) ?? 0) + 1);
  }
  constructor(readonly scale: number) {
    if (!(scale > 0 && Number.isFinite(scale))) throw new Error('长度单位无效');
  }
  private add(to: number[], points: Point[]) {
    if (this.lines.length + this.faces.length + points.length * 3 > maxModelValues)
      throw new Error('模型过于复杂，请裁剪为单栋或单层再导入');
    for (const [x, y, z] of points) {
      const metres = [x * this.scale, z * this.scale, -y * this.scale];
      if (!metres.every((n) => Number.isFinite(n) && Math.abs(n) <= 1e10))
        throw new Error('模型坐标超出可用精度，请核对单位或重新设置导出原点');
      to.push(...metres);
    }
  }
  line(a: Point, b: Point) {
    this.add(this.lines, [a, b]);
  }
  triangle(a: Point, b: Point, c: Point) {
    this.add(this.faces, [a, b, c]);
  }
  finish(fileName: string, format: ImportedModel['format'], floor: number | null): ImportedModel {
    const messages = [...this.skipped].map(([name, n]) => (n === 1 ? name : name + '（' + n + ' 处）'));
    if (!this.faces.length && !this.lines.length)
      throw new Error('没有可读取的几何。' + messages.slice(0, 3).join('；'));
    const { min, max } = modelBounds(this);
    const origin = [(min[0] + max[0]) / 2, min[1], (min[2] + max[2]) / 2];
    for (const values of [this.lines, this.faces]) {
      for (let i = 0; i < values.length; i++)
        values[i] = Math.round((values[i] - origin[i % 3]) * 10000) / 10000;
    }
    const warnings =
      messages.length <= 32
        ? messages
        : [...messages.slice(0, 31), '另有 ' + (messages.length - 31) + ' 类提示'];
    return {
      fileName,
      format,
      floor,
      unitScale: this.scale,
      normalizedOrigin: origin as [number, number, number],
      lines: this.lines,
      faces: this.faces,
      warnings,
      ...(format === 'IFC' ? { components: this.components } : {}),
    };
  }
}
