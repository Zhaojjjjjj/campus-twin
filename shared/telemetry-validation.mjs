export function isRecord(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function validText(value, max) {
  return (
    typeof value === 'string' && value.length > 0 && value.length <= max && !/[\x00-\x1f\x7f]/.test(value)
  );
}
export function finite(value, min, max) {
  return typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
}
const fail = reason => ({ ok: false, reason });
const good = value => ({ ok: true, value });
const has = Object.hasOwn;

export function validateStatePatch(input, client = false) {
  if (!isRecord(input)) return fail('状态必须是对象');
  const patch = {};
  if (has(input, 'status')) {
    if (!['online', 'offline', 'warning', 'alarm', ...(client ? ['unknown'] : [])].includes(input.status))
      return fail('业务状态无效');
    patch.status = input.status;
  }
  for (const key of ['on', 'open', 'occupied']) {
    if (!has(input, key)) continue;
    if (typeof input[key] !== 'boolean') return fail('开关字段必须是布尔值');
    patch[key] = input[key];
  }
  if (has(input, 'seq')) {
    if (!Number.isSafeInteger(input.seq) || input.seq < 0) return fail('设备序号无效');
    patch.seq = input.seq;
  }
  if (has(input, 'ts')) {
    if (!finite(input.ts, 0, 8_640_000_000_000)) return fail('设备时间无效');
    patch.ts = input.ts;
  }
  if (has(input, 'metrics')) {
    if (!isRecord(input.metrics)) return fail('指标必须是对象');
    const entries = Object.entries(input.metrics);
    if (entries.length > 64) return fail('指标数量超过上限');
    const metrics = {};
    for (const [key, value] of entries) {
      if (!validText(key, 80) || ['__proto__', 'prototype', 'constructor'].includes(key))
        return fail('指标名称无效');
      if (!(finite(value, -1e12, 1e12) || (typeof value === 'string' && value.length <= 256)))
        return fail('指标值无效');
      metrics[key] = value;
    }
    patch.metrics = metrics;
  }
  return Object.keys(patch).length ? good(patch) : fail('状态补丁为空');
}
