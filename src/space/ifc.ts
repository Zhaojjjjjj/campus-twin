import { Matrix4, ShapeUtils, Vector2, Vector3 } from 'three';
import { ModelGeometry, type Point } from './modelGeometry';
import { ifcGuid } from '../../shared/space-model.mjs';
import { readStep, type Entity, type Value } from './step';

function list(v: Value): Value[] {
  if (!Array.isArray(v)) throw new Error('IFC 缺少几何列表');
  return v;
}
function num(v: Value): number {
  if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error('IFC 长度或索引无效');
  return v;
}
function vector(v: Value) {
  const a = list(v);
  if (a.length !== 2 && a.length !== 3) throw new Error('IFC 点或方向无效');
  return new Vector3(num(a[0]), num(a[1]), a.length === 3 ? num(a[2]) : 0);
}
function unitDirection(v: Vector3) {
  if (v.lengthSq() < 1e-18) throw new Error('IFC 局部坐标轴无效');
  return v.normalize();
}
// These IfcProduct subtypes have different attributes after Representation.
const nonElementProducts = new Set([
  'IFCSITE',
  'IFCBUILDING',
  'IFCBUILDINGSTOREY',
  'IFCSPATIALZONE',
  'IFCEXTERNALSPATIALELEMENT',
  'IFCFACILITY',
  'IFCFACILITYPART',
  'IFCBRIDGE',
  'IFCROAD',
  'IFCRAILWAY',
  'IFCMARINEFACILITY',
  'IFCGRID',
  'IFCDISTRIBUTIONPORT',
  'IFCREFERENT',
  'IFCLINEARPOSITIONINGELEMENT',
]);
function productTag(product: Entity) {
  if (
    nonElementProducts.has(product.type) ||
    product.type.startsWith('IFCSTRUCTURAL') ||
    product.type.startsWith('IFCALIGNMENT') ||
    product.type.endsWith('FACILITYPART') ||
    ['IFCBRIDGEPART', 'IFCMARINEPART', 'IFCRAILWAYPART', 'IFCROADPART'].includes(product.type)
  )
    return '';
  const tag = product.args[product.type === 'IFCPROXY' ? 8 : 7];
  return typeof tag === 'string' ? tag : '';
}
export function parseIfc(text: string) {
  const entities = readStep(text);
  function ref(value: Value): Entity {
    const id = value && typeof value === 'object' && 'id' in value ? value.id : null;
    const e = id === null ? undefined : entities.get(id);
    if (!e) throw new Error('IFC 缺少有效的几何引用');
    return e;
  }
  function lengthUnit(e: Entity, depth = 0): number {
    if (e.args[1] !== '.LENGTHUNIT.' || depth > 4) throw new Error('IFC 长度单位无效');
    if (e.type === 'IFCSIUNIT' && e.args[3] === '.METRE.') {
      const prefix: Record<string, number> = {
        '.MILLI.': 0.001,
        '.CENTI.': 0.01,
        '.DECI.': 0.1,
        '.KILO.': 1000,
        '.MICRO.': 1e-6,
      };
      if (e.args[2] === null) return 1;
      const scale = prefix[String(e.args[2])];
      if (scale) return scale;
    }
    if (e.type === 'IFCCONVERSIONBASEDUNIT') {
      const factor = ref(e.args[3]);
      return num(list(factor.args[0])[0]) * lengthUnit(ref(factor.args[1]), depth + 1);
    }
    throw new Error('IFC 长度单位不支持，请以米或毫米重新导出');
  }
  const project = [...entities.values()].find((e) => e.type === 'IFCPROJECT');
  if (!project) throw new Error('IFC 缺少项目信息和长度单位');
  const assignment = ref(project.args[8]);
  const unit = list(assignment.args[0])
    .map(ref)
    .find((e) => e.args[1] === '.LENGTHUNIT.');
  if (!unit) throw new Error('IFC 项目未定义长度单位');
  const g = new ModelGeometry(lengthUnit(unit));
  const coord = (v: Value) => vector(ref(v).args[0]);
  function axis(value: Value): Matrix4 {
    if (value == null) return new Matrix4();
    const e = ref(value),
      [loc, first, second] = e.args;
    if (!['IFCAXIS2PLACEMENT2D', 'IFCAXIS2PLACEMENT3D'].includes(e.type)) throw new Error('IFC 轴放置不支持');
    const is3 = e.type.endsWith('3D');
    const z = unitDirection(is3 && first ? coord(first) : new Vector3(0, 0, 1));
    const dir = is3 ? second : first;
    const x = dir ? coord(dir) : Math.abs(z.x) > 0.999 ? new Vector3(0, 1, 0) : new Vector3(1, 0, 0);
    unitDirection(x.addScaledVector(z, -x.dot(z)));
    return new Matrix4().makeBasis(x, z.clone().cross(x), z).setPosition(coord(loc));
  }
  const world = new Map<number, Matrix4>();
  function placement(v: Value, depth = 0): Matrix4 {
    if (v == null) return new Matrix4();
    const p = ref(v),
      cached = world.get(p.id);
    if (cached) return cached;
    if (depth > 64 || p.type !== 'IFCLOCALPLACEMENT') throw new Error('IFC 仅支持非循环的局部定位');
    const matrix = placement(p.args[0], depth + 1)
      .clone()
      .multiply(axis(p.args[1]));
    world.set(p.id, matrix);
    return matrix;
  }
  const at = (p: Vector3, m: Matrix4): Point => p.clone().applyMatrix4(m).toArray() as Point;
  function polygon(rings: Vector3[][], m: Matrix4) {
    for (const r of rings) if (r.length > 1 && r[0].equals(r.at(-1)!)) r.pop();
    if (!rings.length || rings.some((r) => r.length < 3) || rings.reduce((n, r) => n + r.length, 0) > 4096)
      throw new Error('IFC 面边界无效或过于复杂');
    const outer = rings[0],
      normal = new Vector3();
    for (let i = 0; i < outer.length; i++)
      normal.add(
        outer[i]
          .clone()
          .sub(outer[0])
          .cross(outer[(i + 1) % outer.length].clone().sub(outer[0])),
      );
    const { x, y, z } = normal;
    const flat = rings.map((r) =>
      r.map((p) =>
        Math.abs(z) >= Math.max(Math.abs(x), Math.abs(y))
          ? new Vector2(p.x, p.y)
          : Math.abs(y) >= Math.abs(x)
            ? new Vector2(p.x, p.z)
            : new Vector2(p.y, p.z),
      ),
    );
    const pts = rings.flat();
    for (const [a, b, c] of ShapeUtils.triangulateShape(flat[0], flat.slice(1)))
      g.triangle(at(pts[a], m), at(pts[b], m), at(pts[c], m));
  }
  function outline(v: Value): Vector3[] | undefined {
    const e = ref(v);
    if (e.type === 'IFCPOLYLINE') return list(e.args[0]).map(coord);
    if (e.type === 'IFCINDEXEDPOLYCURVE' && !e.args[1]) return list(ref(e.args[0]).args[0]).map(vector);
  }
  function profile(e: Entity): Vector3[][] | undefined {
    if (e.type === 'IFCRECTANGLEPROFILEDEF' || e.type === 'IFCCIRCLEPROFILEDEF') {
      const m = axis(e.args[2]),
        a = num(e.args[3]);
      let points: Vector3[];
      if (e.type === 'IFCRECTANGLEPROFILEDEF') {
        const b = num(e.args[4]);
        points = [
          [-a, -b],
          [a, -b],
          [a, b],
          [-a, b],
        ].map(([x, y]) => new Vector3(x / 2, y / 2, 0));
      } else
        points = Array.from(
          { length: 72 },
          (_, i) => new Vector3(a * Math.cos((i * Math.PI) / 36), a * Math.sin((i * Math.PI) / 36), 0),
        );
      return [points.map((p) => p.applyMatrix4(m))];
    }
    if (e.type === 'IFCARBITRARYCLOSEDPROFILEDEF' || e.type === 'IFCARBITRARYPROFILEDEFWITHVOIDS') {
      const curves = [e.args[2], ...(e.args[3] ? list(e.args[3]) : [])].map(outline);
      if (curves.every((r): r is Vector3[] => !!r)) return curves;
    }
  }
  let visits = 0;
  function draw(e: Entity, m: Matrix4, depth = 0) {
    if (++visits > 200000 || depth > 32) throw new Error('IFC 引用数量过多或循环');
    const a = e.args;
    if (e.type === 'IFCTRIANGULATEDFACESET' || e.type === 'IFCPOLYGONALFACESET') {
      const tri = e.type === 'IFCTRIANGULATEDFACESET';
      const coords = list(ref(a[0]).args[0]).map(vector),
        remap = a[tri ? 4 : 3];
      const vertex = (index: Value) => {
        const i = num(index) - 1,
          n = remap ? num(list(remap)[i]) - 1 : i;
        if (!coords[n]) throw new Error('IFC 顶点索引越界');
        return coords[n];
      };
      for (const f of list(a[tri ? 3 : 2])) {
        if (tri) {
          const vs = list(f);
          if (vs.length !== 3) throw new Error('IFC 三角面无效');
          g.triangle(at(vertex(vs[0]), m), at(vertex(vs[1]), m), at(vertex(vs[2]), m));
        } else {
          const face = ref(f);
          polygon(
            [list(face.args[0]), ...(face.args[1] ? list(face.args[1]).map(list) : [])].map((r) =>
              r.map(vertex),
            ),
            m,
          );
        }
      }
    } else if (e.type === 'IFCEXTRUDEDAREASOLID') {
      const p = ref(a[0]),
        rings = profile(p);
      if (!rings) {
        g.notice('已跳过拉伸截面 ' + p.type);
        return;
      }
      const transform = m.clone().multiply(axis(a[1])),
        off = unitDirection(coord(a[2])).multiplyScalar(num(a[3]));
      polygon(rings, transform);
      polygon(
        rings.map((r) => r.map((v) => v.clone().add(off))),
        transform,
      );
      for (const ring of rings)
        for (let i = 0; i < ring.length; i++) {
          const p = ring[i],
            q = ring[(i + 1) % ring.length],
            up = q.clone().add(off),
            vp = p.clone().add(off);
          g.triangle(at(p, transform), at(q, transform), at(up, transform));
          g.triangle(at(p, transform), at(up, transform), at(vp, transform));
        }
    } else if (
      e.type === 'IFCFACETEDBREP' ||
      e.type === 'IFCSHELLBASEDSURFACEMODEL' ||
      e.type === 'IFCFACEBASEDSURFACEMODEL'
    ) {
      for (const shell of (e.type === 'IFCFACETEDBREP' ? [a[0]] : list(a[0])).map(ref)) {
        for (const f of list(shell.args[0]).map(ref)) {
          const bounds = list(f.args[0])
            .map(ref)
            .sort((l, r) => Number(r.type === 'IFCFACEOUTERBOUND') - Number(l.type === 'IFCFACEOUTERBOUND'));
          if (bounds.some((b) => ref(b.args[0]).type !== 'IFCPOLYLOOP')) {
            g.notice('已跳过非多边形面');
            continue;
          }
          polygon(
            bounds.map((b) => {
              const ring = list(ref(b.args[0]).args[0]).map(coord);
              return b.args[1] === '.F.' ? ring.reverse() : ring;
            }),
            m,
          );
        }
      }
    } else if (e.type === 'IFCMAPPEDITEM') {
      const map = ref(a[0]),
        op = ref(a[1]),
        t = op.args;
      if (!op.type.startsWith('IFCCARTESIANTRANSFORMATIONOPERATOR3D')) {
        g.notice('已跳过非三维映射');
        return;
      }
      const x = unitDirection(t[0] ? coord(t[0]) : new Vector3(1, 0, 0));
      const z = unitDirection(t[4] ? coord(t[4]) : new Vector3(0, 0, 1));
      const y = unitDirection(t[1] ? coord(t[1]) : z.clone().cross(x));
      const s = num(t[3] ?? 1);
      const mat = new Matrix4()
        .makeBasis(x.multiplyScalar(s), y.multiplyScalar(num(t[5] ?? s)), z.multiplyScalar(num(t[6] ?? s)))
        .setPosition(coord(t[2]));
      const tr = m.clone().multiply(mat).multiply(axis(map.args[0]).invert());
      for (const child of list(ref(map.args[1]).args[3])) draw(ref(child), tr, depth + 1);
    } else g.notice('已跳过 ' + e.type);
  }
  const shape = (v: Value) =>
    v && typeof v === 'object' && 'id' in v && entities.get(v.id)?.type === 'IFCPRODUCTDEFINITIONSHAPE';
  const componentIds = new Set<string>();
  const duplicates = new Set<string>();
  for (const p of entities.values()) {
    if (p.type === 'IFCRELVOIDSELEMENT') g.notice('请复核洞口，本次未执行布尔扣减');
    if (
      !shape(p.args[6]) ||
      ['IFCSPACE', 'IFCOPENINGELEMENT', 'IFCOPENINGSTANDARDCASE', 'IFCANNOTATION'].includes(p.type)
    )
      continue;
    const firstTriangle = g.faces.length / 9;
    for (const r of list(ref(p.args[6]).args[2]).map(ref)) {
      if (String(r.args[1]).toUpperCase() !== 'BODY') {
        g.notice('已略过非 Body 表示');
        continue;
      }
      let context = ref(r.args[0]);
      if (context.type === 'IFCGEOMETRICREPRESENTATIONSUBCONTEXT') context = ref(context.args[6]);
      const m = axis(context.args[4]).multiply(placement(p.args[5]));
      for (const item of list(r.args[3])) draw(ref(item), m);
    }
    const triangleCount = g.faces.length / 9 - firstTriangle;
    if (!triangleCount) continue;
    const [globalId, , name] = p.args;
    if (typeof globalId !== 'string' || !ifcGuid.test(globalId)) {
      g.notice('构件缺少有效 GlobalId，仅保留几何');
    } else if (componentIds.has(globalId)) {
      duplicates.add(globalId);
      g.notice('重复 GlobalId 的构件仅保留几何');
    } else {
      componentIds.add(globalId);
      g.components.push({
        globalId,
        type: p.type,
        name: typeof name === 'string' ? name : '',
        tag: productTag(p),
        firstTriangle,
        triangleCount,
      });
    }
  }
  if (duplicates.size) g.components = g.components.filter((c) => !duplicates.has(c.globalId));
  return g;
}
