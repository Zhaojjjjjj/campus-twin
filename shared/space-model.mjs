import { calibrateModel } from './model-calibration.mjs';

// The space API and the importer share the same geometry budget and metre-based envelope.
export const maxModelValues = 450000;
export const ifcGuid = /^[0-3][A-Za-z0-9_$]{21}$/;
const sha256 = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const close = (a, b) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= 1e-6;
function validComponents(model) {
  if (model.components === undefined) return true;
  if (model.format !== 'IFC' || !Array.isArray(model.components)) return false;
  let end = 0;
  const ids = new Set();
  return model.components.every((c) => {
    if (
      !c ||
      typeof c.globalId !== 'string' ||
      !ifcGuid.test(c.globalId) ||
      ids.has(c.globalId) ||
      ![c.name, c.tag].every((v) => typeof v === 'string' && v.length <= 255) ||
      typeof c.type !== 'string' ||
      !/^IFC[A-Z0-9_]{1,100}$/.test(c.type) ||
      !Number.isSafeInteger(c.firstTriangle) ||
      c.firstTriangle < end ||
      !Number.isSafeInteger(c.triangleCount) ||
      c.triangleCount < 1
    )
      return false;
    ids.add(c.globalId);
    end = c.firstTriangle + c.triangleCount;
    return end <= model.faces.length / 9;
  });
}
export function modelBounds(model) {
  const min = [Infinity, Infinity, Infinity],
    max = [-Infinity, -Infinity, -Infinity];
  const { x = 0, z = 0, angle = 0, elevation = 0 } = model.placement ?? {};
  const rad = (angle * Math.PI) / 180,
    c = Math.cos(rad),
    s = Math.sin(rad);
  for (const values of [model.lines, model.faces]) {
    for (let i = 0; i < values.length; i += 3) {
      const px = c * values[i] + s * values[i + 2] + x,
        pz = -s * values[i] + c * values[i + 2] + z;
      min[0] = Math.min(min[0], px);
      max[0] = Math.max(max[0], px);
      min[1] = Math.min(min[1], values[i + 1]);
      max[1] = Math.max(max[1], values[i + 1]);
      min[2] = Math.min(min[2], pz);
      max[2] = Math.max(max[2], pz);
    }
  }
  min[1] += elevation;
  max[1] += elevation;
  return { min, max };
}
function provenanceError(model) {
  const record = model.provenance;
  if (record === undefined) return;
  if (
    !record ||
    !sha256(record.sha256) ||
    !Number.isSafeInteger(record.size) ||
    record.size < 1 ||
    record.size > 12 * 1024 * 1024 ||
    record.fileName !== model.fileName ||
    record.format !== model.format ||
    !Number.isFinite(record.unitScale) ||
    record.unitScale <= 0 ||
    typeof record.axisMapping !== 'string' ||
    !record.axisMapping.trim() ||
    record.axisMapping.length > 120 ||
    !Array.isArray(record.normalizedOrigin) ||
    record.normalizedOrigin.length !== 3 ||
    !record.normalizedOrigin.every(Number.isFinite) ||
    !sha256(record.geometrySha256)
  )
    return '模型来源记录无效';
}
function calibrationError(model) {
  const evidence = model.calibration;
  if (evidence === undefined) return;
  if (!model.provenance) return '校准证据缺少模型来源记录';
  if (
    !evidence ||
    !Array.isArray(evidence.points) ||
    !Number.isFinite(evidence.tolerance) ||
    evidence.tolerance <= 0 ||
    !evidence.placement ||
    !['x', 'z', 'angle', 'elevation'].every((key) => Number.isFinite(evidence.placement[key]))
  )
    return '校准记录无效';
  let fit;
  try {
    fit = calibrateModel(evidence.points, evidence.tolerance);
  } catch (error) {
    return '控制点校准无效：' + error.message;
  }
  if (!['x', 'z', 'angle', 'elevation'].every((key) => close(evidence.placement[key], fit.placement[key])))
    return '校准记录与重新计算结果不一致';
  if (
    !Array.isArray(evidence.residuals) ||
    evidence.residuals.length !== fit.residuals.length ||
    !evidence.residuals.every((value, index) => close(value, fit.residuals[index])) ||
    !close(evidence.rms, fit.rms) ||
    !close(evidence.maxResidual, fit.maxResidual) ||
    evidence.withinTolerance !== fit.withinTolerance
  )
    return '校准残差记录无效';
  if (
    evidence.fileSha256 !== model.provenance.sha256 ||
    evidence.geometrySha256 !== model.provenance.geometrySha256
  )
    return '校准证据与当前导入文件不一致，请重新校准';
  const placement = model.placement ?? { x: 0, z: 0, angle: 0, elevation: 0 };
  if (!['x', 'z', 'angle', 'elevation'].every((key) => close(placement[key] ?? 0, fit.placement[key])))
    return '校准证据与当前定位不一致，请重新校准';
}
// A signature survives only when the published record carries the same evidence and the same fit.
function sameEvidence(evidence, previous) {
  return Boolean(
    previous &&
      typeof previous.actor === 'string' &&
      previous.actor.trim() &&
      Number.isSafeInteger(previous.at) &&
      previous.at > 0 &&
      JSON.stringify(evidence.points) === JSON.stringify(previous.points) &&
      close(evidence.tolerance, previous.tolerance) &&
      ['x', 'z', 'angle', 'elevation'].every((key) => close(evidence.placement?.[key], previous.placement?.[key])) &&
      evidence.fileSha256 === previous.fileSha256 &&
      evidence.geometrySha256 === previous.geometrySha256,
  );
}
// The server recomputes the fit; it keeps the previous signature only for evidence already published under it.
export function signModelCalibration(model, actor, at = Date.now(), previous) {
  const evidence = model.calibration;
  if (!evidence) return model;
  if (typeof actor !== 'string' || !actor.trim() || actor.length > 80) throw new Error('签认账号无效');
  const fit = calibrateModel(evidence.points, evidence.tolerance);
  const placement = model.placement ?? { x: 0, z: 0, angle: 0, elevation: 0 };
  if (!['x', 'z', 'angle', 'elevation'].every((key) => close(placement[key] ?? 0, fit.placement[key])))
    throw new Error('校准结果与当前定位不一致');
  if (
    !model.provenance ||
    evidence.fileSha256 !== model.provenance.sha256 ||
    evidence.geometrySha256 !== model.provenance.geometrySha256
  )
    throw new Error('校准证据与当前导入文件不一致');
  const next = {
    ...evidence,
    ...fit,
    fileSha256: model.provenance.sha256,
    geometrySha256: model.provenance.geometrySha256,
  };
  const unchanged = sameEvidence(next, previous);
  model.calibration = {
    ...next,
    actor: unchanged ? previous.actor : actor,
    at: unchanged ? previous.at : at,
  };
  return model;
}
export function modelError(models, b) {
  if (models === undefined) return;
  if (!Array.isArray(models) || models.length > b.floors + 1) return '导入模型清单无效';
  let count = 0;
  const targets = new Set();
  for (const m of models) {
    if (
      !m ||
      !['DXF', 'IFC'].includes(m.format) ||
      typeof m.fileName !== 'string' ||
      !m.fileName.trim() ||
      m.fileName.length > 180 ||
      /[\x00-\x1f<>]/.test(m.fileName) ||
      (m.floor !== null && (!Number.isInteger(m.floor) || m.floor < 0 || m.floor >= b.floors)) ||
      targets.has(m.floor) ||
      !Array.isArray(m.warnings) ||
      m.warnings.length > 32 ||
      m.warnings.some((w) => typeof w !== 'string' || w.length > 250)
    )
      return '导入模型信息或目标楼层无效';
    if (
      m.placement !== undefined &&
      (!m.placement ||
        ![m.placement.x, m.placement.z, m.placement.angle].every(Number.isFinite) ||
        Math.abs(m.placement.angle) > 360 ||
        (m.placement.elevation !== undefined &&
          (!Number.isFinite(m.placement.elevation) || Math.abs(m.placement.elevation) > 1000)))
    )
      return '模型定位无效';
    const originError = provenanceError(m);
    if (originError) return originError;
    const evidenceError = calibrationError(m);
    if (evidenceError) return evidenceError;
    targets.add(m.floor);
    if (
      !Array.isArray(m.lines) ||
      !Array.isArray(m.faces) ||
      m.lines.length % 6 ||
      m.faces.length % 9 ||
      !(m.lines.length + m.faces.length)
    )
      return '导入模型几何无效';
    if (!validComponents(m)) return 'IFC 构件标识或几何范围无效';
    count += m.lines.length + m.faces.length;
    if (count > maxModelValues) return '模型过于复杂，请分栋裁剪或简化模型';
    if (![m.lines, m.faces].every((list) => list.every(Number.isFinite))) return '模型坐标无效';
    const { min, max } = modelBounds(m);
    if (
      min[0] < -b.w / 2 - 0.01 ||
      max[0] > b.w / 2 + 0.01 ||
      min[2] < -b.d / 2 - 0.01 ||
      max[2] > b.d / 2 + 0.01 ||
      min[1] < -0.01 ||
      max[1] > (m.floor === null ? b.floors : 1) * b.floorH + 0.01
    )
      return m.fileName + ' 超出当前楼栋或楼层尺寸，请核对单位、朝向及楼栋参数';
  }
}

// A whole-building model and a floor model may contain the same IFC product.
export function buildingComponents(building) {
  const found = new Map();
  for (const model of building.imports ?? []) {
    for (const component of model.components ?? []) {
      const previous = found.get(component.globalId);
      const display = previous && previous.floor !== null ? previous : { ...component, floor: model.floor };
      // Different tags for one product across exports require a manual choice.
      found.set(component.globalId, {
        ...display,
        tag: previous && previous.tag !== component.tag ? '' : component.tag,
      });
    }
  }
  return found;
}
