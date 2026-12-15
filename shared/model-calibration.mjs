export function calibrateModel(points, tolerance) {
  if (!Array.isArray(points) || points.length < 3 || points.length > 100 || (tolerance !== undefined && (!Number.isFinite(tolerance) || tolerance <= 0))) throw new Error('至少需要三个控制点，容差须为正数');
  for (const p of points) if (![p?.source, p?.target].every(v => Array.isArray(v) && v.length === 3 && v.every(n => Number.isFinite(n) && Math.abs(n) < 1e8))) throw new Error('控制点坐标无效');
  for (const side of ['source', 'target']) if (new Set(points.map(p => JSON.stringify(p[side]))).size !== points.length) throw new Error('控制点重复');
  const mean = side => [0, 1, 2].map(i => points.reduce((s, p) => s + p[side][i], 0) / points.length);
  const a = mean('source'), b = mean('target');
  let dot = 0, cross = 0, xx = 0, zz = 0, xz = 0;
  for (const p of points) {
    const x = p.source[0] - a[0], z = p.source[2] - a[2], u = p.target[0] - b[0], v = p.target[2] - b[2];
    dot += x * u + z * v; cross += z * u - x * v;
    xx += x * x; zz += z * z; xz += x * z;
  }
  if (xx * zz - xz * xz < 1e-10 || Math.hypot(dot, cross) < 1e-10) throw new Error('控制点退化，需非共线水平控制点');
  const rad = Math.atan2(cross, dot), c = Math.cos(rad), s = Math.sin(rad);
  const placement = { x: b[0] - c * a[0] - s * a[2], z: b[2] + s * a[0] - c * a[2], angle: rad * 180 / Math.PI, elevation: b[1] - a[1] };
  const residuals = points.map(p => Math.hypot(c * p.source[0] + s * p.source[2] + placement.x - p.target[0], p.source[1] + placement.elevation - p.target[1], -s * p.source[0] + c * p.source[2] + placement.z - p.target[2]));
  const rms = Math.sqrt(residuals.reduce((s, n) => s + n * n, 0) / points.length), maxResidual = Math.max(...residuals);
  return { placement, residuals, rms, maxResidual, withinTolerance: tolerance === undefined ? null : maxResidual <= tolerance };
}
