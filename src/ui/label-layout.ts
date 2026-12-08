/** Bounded screen-space placement for the four campus building buttons. */
export interface LabelRect { left: number; top: number; right: number; bottom: number }
export interface BuildingLabelAnchor { id: string; x: number; y: number; visible: boolean }
export interface LabelInput extends BuildingLabelAnchor {
  width: number;
  height: number;
  previous?: { dx: number; dy: number };
}
export interface LabelPlacement { id: string; left: number; top: number; width: number; height: number }
export interface LabelLayout { placements: LabelPlacement[]; codes: boolean; overflow: boolean; clearanceRelaxed?: boolean }

const guard = 14;
// Half a pixel of rounding clearance keeps one-decimal DOM writes above the 2px gap.
const separation = guard * 2 + 2.5;
const clamp = (value: number, min: number, max: number) => Math.max(min, Math.min(max, value));
const overlaps = (a: LabelRect, b: LabelRect, gap: number) =>
  a.left < b.right + gap && a.right > b.left - gap && a.top < b.bottom + gap && a.bottom > b.top - gap;
const rect = (p: LabelPlacement): LabelRect => ({ left: p.left, top: p.top, right: p.left + p.width, bottom: p.top + p.height });

export function layoutBuildingLabels(inputs: readonly LabelInput[], safe: LabelRect, obstacles: readonly LabelRect[], clearance: readonly LabelRect[] = []): LabelLayout {
  const labels = inputs.filter(label => label.visible && Number.isFinite(label.x) && Number.isFinite(label.y));
  const valid = (p: LabelPlacement, placed: readonly LabelPlacement[], keepClear = true) => {
    const r = rect(p);
    return r.left >= safe.left + guard && r.right <= safe.right - guard && r.top >= safe.top + guard && r.bottom <= safe.bottom - guard &&
      placed.every(other => !overlaps(r, rect(other), separation)) && obstacles.every(other => !overlaps(r, other, guard)) &&
      (!keepClear || clearance.every(other => !overlaps(r, other, 4)));
  };
  const placed: LabelPlacement[] = [];
  for (const label of labels) {
    const left = label.x - label.width / 2, top = label.y - label.height - 10;
    const candidates: LabelPlacement[] = [];
    const add = (x: number, y: number) => {
      if (candidates.length >= 18) return;
      candidates.push({ id: label.id, left: x, top: y, width: label.width, height: label.height });
    };
    const clamped = (x: number, y: number) => add(
      clamp(x, safe.left + guard, safe.right - guard - label.width),
      clamp(y, safe.top + guard, safe.bottom - guard - label.height)
    );
    add(left, top);
    if (label.previous) add(left + label.previous.dx, top + label.previous.dy);
    clamped(left, top);
    if (label.previous) clamped(left + label.previous.dx, top + label.previous.dy);
    for (const other of placed) {
      clamped(other.left - separation - label.width, top);
      clamped(other.left + other.width + separation, top);
      clamped(left, other.top - separation - label.height);
      clamped(left, other.top + other.height + separation);
    }
    clamped(safe.left + guard, top);
    clamped(safe.right - guard - label.width, top);
    let best: LabelPlacement | undefined, score = Infinity;
    for (const candidate of candidates) {
      if (!valid(candidate, placed)) continue;
      const dx = candidate.left - left, dy = candidate.top - top;
      const retained = label.previous && Math.abs(dx - label.previous.dx) < .2 && Math.abs(dy - label.previous.dy) < .2;
      const cost = dx * dx + dy * dy - (retained ? 64 : 0);
      if (cost < score) { best = candidate; score = cost; }
    }
    if (!best) break;
    placed.push(best);
  }
  if (placed.length === labels.length) return { placements: placed, codes: false, overflow: false };

  // Prefer the stable two-column rack, then bounded single-column/row alternatives.
  const rack = (codes: boolean, keepClear = true): LabelPlacement[] | undefined => {
    for (const columns of new Set([Math.min(2, labels.length), 1, labels.length])) {
      const rows = Math.ceil(labels.length / columns);
      const width = codes ? 44 : Math.max(...labels.map(label => label.width));
      const height = codes ? 44 : Math.max(...labels.map(label => label.height));
      const rackWidth = columns * width + (columns - 1) * separation;
      const rackHeight = rows * height + (rows - 1) * separation;
      const x0 = safe.left + guard, x1 = safe.right - guard - rackWidth;
      const y0 = safe.top + guard, y1 = safe.bottom - guard - rackHeight;
      if (x1 < x0 || y1 < y0) continue;
      const meanX = labels.reduce((sum, label) => sum + label.x, 0) / labels.length;
      const centered = clamp(meanX - rackWidth / 2, x0, x1);
      const step = height + separation;
      const spread = rows > 1 ? (safe.bottom - guard - height - y0) / (rows - 1) : step;
      const origins = [[centered, y0, step], [x0, y0, step], [x1, y0, step], [x0, y1, step], [x1, y1, step],
        [centered, y0, spread], [x0, y0, spread], [x1, y0, spread]];
      // A failed edge rack does not imply an empty middle strip; inspect HUD edges too.
      for (const obstacle of obstacles) {
        for (const y of [obstacle.bottom + guard, obstacle.top - guard - rackHeight]) {
          origins.push([centered, y, step], [x0, y, step], [x1, y, step]);
        }
        for (const x of [obstacle.right + guard, obstacle.left - guard - rackWidth]) {
          origins.push([x, y0, step], [x, y1, step]);
        }
      }
      for (const [x, y, rowStep] of origins) {
        const result: LabelPlacement[] = [];
        for (let i = 0; i < labels.length; i++) {
          const p = { id: labels[i].id, left: x + (i % columns) * (width + separation), top: y + Math.floor(i / columns) * rowStep, width: codes ? 44 : labels[i].width, height: codes ? 44 : labels[i].height };
          if (!valid(p, result, keepClear)) break;
          result.push(p);
        }
        if (result.length === labels.length) return result;
      }
    }
  };
  const full = rack(false);
  if (full) return { placements: full, codes: false, overflow: false };
  // Full native entrances take priority over secondary path mouths in extreme viewports.
  const relaxed = clearance.length ? rack(false, false) : undefined;
  if (relaxed) return { placements: relaxed, codes: false, overflow: false, clearanceRelaxed: true };
  const codes = rack(true);
  if (codes) return { placements: codes, codes: true, overflow: false };
  // Never emit unchecked coordinates: HUD contains the same native buttons in a scroll rack.
  return { placements: [], codes: true, overflow: true };
}
