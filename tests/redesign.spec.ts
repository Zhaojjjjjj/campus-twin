import { test, expect, type Page } from '@playwright/test';
import type { Engine } from '../src/core/engine';
import type { BuildingBuild } from '../src/world/building';
import type { AssetInfo, AssetState } from '../src/data/types';

interface TwinDebug {
  store: {
    assets: Map<string, AssetInfo>;
    getState(id: string): AssetState | undefined;
    alarmActive: boolean;
  };
  engine?: Engine;
  buildings?: BuildingBuild[];
  enterBuilding(id: string): void;
  enterFloor(idx: number): void;
  showAssetDetail(id: string): void;
  goCampus(): void;
}

declare global {
  interface Window { __twin: TwinDebug }
}

async function ready(page: Page, hash = '') {
  await page.goto(`/${hash}`);
  await page.waitForFunction(() => Boolean(window.__twin?.store));
}

const campusLabels = [
  { id: 'A', name: '研发中心', fullName: 'A座 · 研发中心', floors: 8 },
  { id: 'B', name: '数据中心', fullName: 'B座 · 数据中心', floors: 4 },
  { id: 'C', name: '综合办公', fullName: 'C座 · 综合办公', floors: 6 },
  { id: 'D', name: '会议中心', fullName: 'D座 · 会议中心', floors: 2 }
] as const;
const campusViewports = [[1440, 960], [820, 960], [390, 844], [812, 375], [320, 568]] as const;
type CampusView = '透视' | '俯视';
interface ClientBox { left: number; top: number; right: number; bottom: number; width: number; height: number }
const labelGuard = 14;
const envelopeGap = 2;
// Check the known C/D regression first, then every other unordered pair (six in total).
const labelPairs = [['C', 'D'], ['A', 'B'], ['A', 'C'], ['A', 'D'], ['B', 'C'], ['B', 'D']] as const;

// Actual BoxGeometry vertices from src/world/campus.ts, in each named mesh's local space.
// The gate is merged by material, not a separately named "gate" object.
const campusLandmarks = [
  { name: 'gate-beam-west', object: 'landscape-timber', vertex: [-12.9, 2.49, 86.9] },
  { name: 'gate-beam-east', object: 'landscape-timber', vertex: [-1.1, 2.49, 86.9] },
  { name: 'gate-post-west-foot', object: 'landscape-ivory', vertex: [-12.725, 0, 86.325] },
  { name: 'gate-post-east-foot', object: 'landscape-ivory', vertex: [-1.275, 0, 86.325] },
  { name: 'arrival-north-west', object: 'landscape-entry-arrival', vertex: [-6.2, 0.03, -4] },
  { name: 'arrival-south-east', object: 'landscape-entry-arrival', vertex: [6.2, 0.03, 4] },
  { name: 'entry-walk-north-west', object: 'landscape-entry-walk', vertex: [-2.4, 0.03, -4] },
  { name: 'entry-walk-south-east', object: 'landscape-entry-walk', vertex: [2.4, 0.03, 4] },
  { name: 'entry-inner-north-west', object: 'landscape-entry-inner', vertex: [-2.4, 0.03, -1.1] },
  { name: 'entry-inner-south-east', object: 'landscape-entry-inner', vertex: [2.4, 0.03, 1.1] },
  { name: 'promenade-north-west', object: 'landscape-promenade', vertex: [-2.4, 0.03, -74] },
  { name: 'promenade-south-east', object: 'landscape-promenade', vertex: [2.4, 0.03, 74] },
  { name: 'cross-path-west', object: 'landscape-cross-path', vertex: [-98, 0.03, -2.1] },
  { name: 'cross-path-east', object: 'landscape-cross-path', vertex: [98, 0.03, 2.1] }
];

const campusHash = (view: CampusView) => view === '俯视' ? '#v1/campus?view=top&time=600' : '';

// Observation only: never reset/fly, update controls, lookAt, or repair camera/aspect/offset.
async function observeCampus(page: Page, withLandmarks = false) {
  return page.evaluate(async landmarks => {
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const { engine, buildings } = window.__twin;
    const e = engine!;
    e.scene.updateMatrixWorld(true);
    e.camera.updateMatrixWorld(true);
    const box = (rect: DOMRect) => ({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, width: rect.width, height: rect.height });
    const canvas = box(e.renderer.domElement.getBoundingClientRect());
    const overlays = ['.scene-top', '.scene-time'].flatMap(selector => {
      const el = document.querySelector<HTMLElement>(selector);
      if (!el || !el.getClientRects().length || getComputedStyle(el).visibility === 'hidden') return [];
      return [{ selector, ...box(el.getBoundingClientRect()) }];
    });
    const labels = [...document.querySelectorAll<HTMLButtonElement>('[data-map-building]')].map(el => {
      const rect = box(el.getBoundingClientRect());
      const inset = 4;
      const hitPoints = [
        ['center', (rect.left + rect.right) / 2, (rect.top + rect.bottom) / 2],
        ['top-left', rect.left + inset, rect.top + inset],
        ['top-right', rect.right - inset, rect.top + inset],
        ['bottom-left', rect.left + inset, rect.bottom - inset],
        ['bottom-right', rect.right - inset, rect.bottom - inset]
      ] as const;
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
      const textRects = [];
      let node: Node | null;
      while ((node = walker.nextNode())) {
        if (!node.textContent?.trim() || node.parentElement?.closest('[aria-hidden="true"]')) continue;
        const range = document.createRange();
        range.selectNodeContents(node);
        for (const textRect of range.getClientRects()) if (textRect.width && textRect.height) {
          textRects.push({ text: node.textContent.trim(), ...box(textRect) });
        }
      }
      return {
        id: el.dataset.mapBuilding, tag: el.tagName, type: el.type, disabled: el.disabled,
        visible: Boolean(el.getClientRects().length) && !el.closest('[hidden], [inert]') && getComputedStyle(el).visibility === 'visible',
        text: el.innerText.replace(/\s+/g, ' ').trim(), ariaLabel: el.getAttribute('aria-label'),
        pressed: el.getAttribute('aria-pressed'), rect, textRects,
        hits: hitPoints.map(([name, x, y]) => ({ name, x, y, id: document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-map-building]')?.dataset.mapBuilding ?? null }))
      };
    });
    const project = (xyz: number[]) => {
      const p = e.controls.target.clone().set(xyz[0], xyz[1], xyz[2]).project(e.camera);
      return { xyz, ndc: p.toArray(), x: canvas.left + (p.x + 1) * canvas.width / 2, y: canvas.top + (1 - p.y) * canvas.height / 2 };
    };
    const bounds = [];
    for (const x of [-121.5, 121.5]) for (const z of [-91.5, 91.5]) bounds.push(project([x, -1.3, z]));
    for (const { cfg: b } of buildings!) for (const x of [b.x - b.w / 2 - 1, b.x + b.w / 2 + 1]) {
      for (const z of [b.z - b.d / 2 - 1, b.z + b.d / 2 + 1]) bounds.push(project([x, b.floors * b.floorH + 5, z]));
    }
    const points = landmarks.map(landmark => {
      const object = e.scene.getObjectByName(landmark.object) as import('three').Mesh | undefined;
      const positions = object?.geometry.getAttribute('position');
      const local = e.controls.target.clone().set(landmark.vertex[0], landmark.vertex[1], landmark.vertex[2]);
      let onGeometry = false;
      // Project a verified vertex of the real mesh, not a guessed point on an empty canvas.
      for (let i = 0; positions && i < positions.count; i++) {
        if (Math.abs(positions.getX(i) - local.x) < 0.001 && Math.abs(positions.getY(i) - local.y) < 0.001 && Math.abs(positions.getZ(i) - local.z) < 0.001) {
          local.set(positions.getX(i), positions.getY(i), positions.getZ(i));
          onGeometry = true;
          break;
        }
      }
      if (object) local.applyMatrix4(object.matrixWorld);
      let visible = Boolean(object);
      for (let ancestor = object as import('three').Object3D | null | undefined; ancestor; ancestor = ancestor.parent) visible &&= ancestor.visible;
      const point = project(local.toArray());
      return { name: landmark.name, object: landmark.object, onGeometry, visible, ...point,
        hit: Number.isFinite(point.x) && Number.isFinite(point.y) ? document.elementFromPoint(point.x, point.y)?.id ?? null : null };
    });
    const delta = e.camera.position.clone().sub(e.controls.target);
    return { canvas, overlays, labels, bounds, points, vertical: delta.y / delta.length(),
      camera: e.camera.position.toArray(), target: e.controls.target.toArray(),
      framing: { position: e.camera.position.toArray(), quaternion: e.camera.quaternion.toArray(), target: e.controls.target.toArray(),
        aspect: e.camera.aspect, fov: e.camera.fov, zoom: e.camera.zoom, offset: e.camera.view ? { ...e.camera.view } : null },
      visibleBuildings: buildings!.filter(b => b.group.visible).map(b => b.cfg.id),
      viewport: { width: innerWidth, height: innerHeight },
      overflow: document.documentElement.scrollWidth > innerWidth || document.body.scrollWidth > innerWidth };
  }, withLandmarks ? campusLandmarks : []);
}

type CampusSample = Awaited<ReturnType<typeof observeCampus>>;

function boxGap(a: ClientBox, b: ClientBox) {
  return Math.max(b.left - a.right, a.left - b.right, b.top - a.bottom, a.top - b.bottom);
}

function labelPairFailures(sample: CampusSample) {
  return labelPairs.flatMap(([a, b]) => {
    const first = sample.labels.find(label => label.id === a);
    const second = sample.labels.find(label => label.id === b);
    if (!first?.visible || !second?.visible) return [`${a}/${b}: missing visible native label`];
    // Expand EACH native button by 14px; their envelopes still need a 2px gap.
    const gap = boxGap(first.rect, second.rect) - 2 * labelGuard;
    return gap >= envelopeGap ? [] : [`${a}/${b}: envelope gap ${gap.toFixed(2)}px < ${envelopeGap}px (native gap must be >= 30px)`];
  });
}

function labelFailures(sample: CampusSample) {
  const failures = labelPairFailures(sample);
  if (sample.labels.map(label => label.id).join(',') !== 'A,B,C,D') failures.push('four labels must retain A/B/C/D DOM order');
  for (const expected of campusLabels) {
    const label = sample.labels.find(label => label.id === expected.id);
    if (!label) continue;
    const { rect } = label;
    if (label.tag !== 'BUTTON' || label.type !== 'button' || label.disabled || !label.visible) failures.push(`${expected.id}: not an enabled visible native button`);
    if (rect.width < 44 || rect.height < 44) failures.push(`${expected.id}: native target ${rect.width.toFixed(2)}×${rect.height.toFixed(2)} < 44×44`);
    if (!label.text.includes(expected.id) || !label.text.includes(expected.name) || !new RegExp(`${expected.floors}\\s*层`).test(label.text)) {
      failures.push(`${expected.id}: incomplete visible short name/floor text: ${label.text}`);
    }
    if (label.ariaLabel !== `进入 ${expected.fullName}` || label.pressed !== 'false') failures.push(`${expected.id}: incomplete campus accessible name/state`);
    if (!label.textRects.length || label.textRects.some(text => text.left < rect.left - 0.5 || text.right > rect.right + 0.5 || text.top < rect.top - 0.5 || text.bottom > rect.bottom + 0.5)) {
      failures.push(`${expected.id}: rendered name/floor text is clipped outside its native target`);
    }
    if (rect.left < sample.canvas.left || rect.right > sample.canvas.right || rect.top < sample.canvas.top || rect.bottom > sample.canvas.bottom ||
        rect.left < 0 || rect.right > sample.viewport.width || rect.top < 0 || rect.bottom > sample.viewport.height) failures.push(`${expected.id}: native target outside visible canvas/viewport`);
    for (const overlay of sample.overlays) if (boxGap(rect, overlay) < envelopeGap) failures.push(`${expected.id}: native target overlaps ${overlay.selector} (+2px)`);
    for (const hit of label.hits) if (hit.id !== expected.id) failures.push(`${expected.id}: ${hit.name} hit (${hit.x.toFixed(1)}, ${hit.y.toFixed(1)}) belongs to ${hit.id ?? 'another element'}`);
  }
  if (sample.overflow) failures.push('horizontal viewport overflow');
  return failures;
}

function projectionFailures(points: CampusSample['bounds']) {
  return points.flatMap(point => {
    const finite = [...point.xyz, ...point.ndc, point.x, point.y].every(Number.isFinite);
    return finite && point.ndc.every(value => Math.abs(value) <= 1) ? [] : [`world ${point.xyz.join(',')}: invalid/outside NDC ${point.ndc.join(',')}`];
  });
}

function landmarkFailures(sample: CampusSample) {
  const failures = projectionFailures(sample.points);
  for (const selector of ['.scene-top', '.scene-time']) if (!sample.overlays.some(box => box.selector === selector)) failures.push(`${selector}: expected visible measured HUD box`);
  for (const point of sample.points) {
    if (!point.visible || !point.onGeometry) failures.push(`${point.name}: missing real visible vertex in ${point.object}`);
    if (point.x < sample.canvas.left || point.x > sample.canvas.right || point.y < sample.canvas.top || point.y > sample.canvas.bottom) failures.push(`${point.name}: outside actual canvas`);
    for (const overlay of sample.overlays) {
      if (point.x >= overlay.left - envelopeGap && point.x <= overlay.right + envelopeGap && point.y >= overlay.top - envelopeGap && point.y <= overlay.bottom + envelopeGap) {
        failures.push(`${point.name}: (${point.x.toFixed(1)}, ${point.y.toFixed(1)}) occluded by measured ${overlay.selector} ${JSON.stringify(overlay)}`);
      }
    }
    if (point.hit !== 'scene') failures.push(`${point.name}: real screen point hits ${point.hit ?? 'a non-canvas element'}`);
  }
  return failures;
}

async function expectCampusOverview(page: Page, view: CampusView) {
  await expect(page.locator('#ui')).toHaveAttribute('data-mode', 'campus');
  await expect(page.getByRole('button', { name: view, exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('button', { name: view === '透视' ? '俯视' : '透视', exact: true })).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(async () => {
    const sample = await observeCampus(page);
    const failures = [...projectionFailures(sample.bounds), ...labelFailures(sample)];
    if (![...sample.camera, ...sample.target, sample.vertical].every(Number.isFinite)) failures.push('non-finite camera/target');
    if (view === '俯视' ? sample.vertical <= 0.99 : sample.vertical >= 0.9) failures.push(`${view}: actual camera vertical ${sample.vertical}`);
    if (sample.visibleBuildings.join(',') !== 'A,B,C,D') failures.push('overview must show all four actual buildings');
    return failures;
  }, { message: `${view}: passive bounds, four complete native labels, all six guarded gaps and real hit targets` }).toEqual([]);
}

// This regression is intentionally first: RED must expose the existing C/D overlap,
// not a future layout API/connector. No view button or Reset is used before measurement.
for (const [width, height] of [[390, 844], [812, 375]]) {
  test(`[campus-layout] ${width}×${height}默认透视先检查C/D及全部六对原生标签间距`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await ready(page);
    await expect(page.locator('[data-map-building]:visible')).toHaveCount(4);
    await expect.poll(async () => {
      const sample = await observeCampus(page);
      const failures = labelPairFailures(sample);
      if (failures.length) failures.push(`Actual default labels: ${sample.labels.map(label => `${label.id}: ${JSON.stringify(label.text)} (${label.rect.width.toFixed(1)}×${label.rect.height.toFixed(1)})`).join('; ')}`);
      return failures;
    }, {
      message: 'C/D first, all six pairs: 14px guard on each native label plus 2px envelope gap'
    }).toEqual([]);
    await expect.poll(async () => labelFailures(await observeCampus(page)), {
      message: 'All four default labels retain full short names/floors, 44×44 native targets, center and four inset-corner hits'
    }).toEqual([]);
  });
}

for (const view of ['透视', '俯视'] as const) {
  test(`[campus-layout] 812×375${view}真实门梁门柱及入口步道不被实测HUD遮挡`, async ({ page }) => {
    await page.setViewportSize({ width: 812, height: 375 });
    await ready(page, campusHash(view));
    await expect(page.getByRole('button', { name: view, exact: true })).toHaveAttribute('aria-pressed', 'true');
    await expect.poll(async () => landmarkFailures(await observeCampus(page, true)), {
      message: 'Real verified gate/entry/path vertices must be finite, inside NDC and outside visible .scene-top/.scene-time boxes'
    }).toEqual([]);
  });
}

test('暖白工作台提供语义空间导航，模型不被侧栏遮挡', async ({ page }) => {
  await ready(page);
  await expect(page.getByRole('complementary', { name: '空间导航' })).toBeVisible();
  await expect(page.locator('.bld-item')).toHaveCount(4);
  await expect(page.locator('.bld-item').first()).toHaveAttribute('type', 'button');
  const bounds = await page.locator('#scene').boundingBox();
  const side = await page.getByRole('complementary', { name: '空间导航' }).boundingBox();
  expect(bounds).not.toBeNull();
  expect(side).not.toBeNull();
  expect(bounds!.x).toBeGreaterThanOrEqual(side!.x + side!.width - 1);
});

test('四个屏幕空间楼栋标签可进入楼栋、楼层和返回园区', async ({ page }) => {
  await ready(page);
  await expect(page.locator('[data-map-building]')).toHaveCount(4);
  await page.locator('[data-map-building="A"]').click();
  await expect(page.locator('#floor-dock')).toBeVisible();
  await page.locator('#floor-dock button[data-f="2"]').click();
  await expect(page.locator('#crumb')).toContainText('3F');
  await page.getByRole('button', { name: '园区总览', exact: true }).click();
  await expect(page.locator('#floor-dock')).toBeHidden();
  await expect(page.locator('[data-map-building="A"]')).toBeVisible();
});

test('建筑保留米制参数，使用窗格而不是整层条纹', async ({ page }) => {
  await ready(page);
  const result = await page.evaluate(async () => {
    const moduleUrl = '/src/config/campus.ts';
    const { CAMPUS } = await import(moduleUrl);
    return { width: CAMPUS.width, depth: CAMPUS.depth, models: (window.__twin.buildings ?? []).map(b => {
      let panes = 0;
      b.group.traverse(o => {
        const mesh = o as typeof o & { isInstancedMesh?: boolean; count?: number };
        if (mesh.isInstancedMesh && mesh.name.startsWith('facade-window')) panes += mesh.count ?? 0;
      });
      return { id: b.cfg.id, x: b.cfg.x, z: b.cfg.z, w: b.cfg.w, d: b.cfg.d,
        floors: b.floors.length, floorH: b.cfg.floorH, panes,
        position: b.group.position.toArray(), rotation: b.group.rotation.toArray(), scale: b.group.scale.toArray() };
    }) };
  });
  expect([result.width, result.depth]).toEqual([240, 180]);
  expect(result.models).toHaveLength(4);
  expect(result.models.map(m => [m.id, m.x, m.z, m.w, m.d, m.floors, m.floorH])).toEqual([
    ['A', -52, -26, 44, 24, 8, 3.8], ['B', 38, -44, 36, 28, 4, 4.6],
    ['C', 30, 32, 32, 22, 6, 3.6], ['D', -46, 44, 48, 28, 2, 5.2]
  ]);
  result.models.forEach(m => {
    expect(m.panes).toBeGreaterThan(50);
    expect(m.position).toEqual([m.x, 0, m.z]);
    expect(m.rotation).toEqual([0, 0, 0, 'XYZ']);
    expect(m.scale).toEqual([1, 1, 1]);
  });
});

test('进入3F后照明开关同步修改当前楼层的三维灯具', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => {
    window.__twin.enterBuilding('A');
    window.__twin.enterFloor(2);
    window.__twin.showAssetDetail('A-F3-L1');
  });
  const before = await page.evaluate(() => {
    const floor = window.__twin.buildings?.find(b => b.cfg.id === 'A')?.floors[2];
    const light = floor?.instPicks.find(p => p.resolve(0) === 'A-F3-L1');
    const obj = light?.mesh as typeof light.mesh & { instanceColor?: { array: ArrayLike<number> } };
    return obj?.instanceColor ? Array.from(obj.instanceColor.array).slice(0, 3) : null;
  });
  expect(before).not.toBeNull();
  const on = await page.evaluate(() => window.__twin.store.getState('A-F3-L1')?.on);
  await page.locator('#detail .d-actions .btn').first().click();
  const after = await page.evaluate(() => {
    const floor = window.__twin.buildings?.find(b => b.cfg.id === 'A')?.floors[2];
    const light = floor?.instPicks.find(p => p.resolve(0) === 'A-F3-L1');
    const obj = light?.mesh as typeof light.mesh & { instanceColor?: { array: ArrayLike<number> } };
    return {
      on: window.__twin.store.getState('A-F3-L1')?.on,
      color: obj?.instanceColor ? Array.from(obj.instanceColor.array).slice(0, 3) : null,
      mapped: Boolean(light?.mesh.userData.pick?.resolve)
    };
  });
  expect(after.on).toBe(!on);
  expect(after.color).not.toEqual(before);
  expect(after.mapped).toBe(true);
});

test('俯视、重置、昼夜和消防演练保持可操作', async ({ page }) => {
  await ready(page);
  await page.getByRole('button', { name: '俯视', exact: true }).click();
  await expect(page.getByRole('button', { name: '俯视', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await page.getByRole('button', { name: '重置视角', exact: true }).click();
  await page.getByRole('button', { name: '夜景', exact: true }).click();
  await expect(page.locator('#time-slider')).toHaveValue('21');
  await page.locator('#btn-alarm').click();
  await expect(page.locator('#alarm-banner')).toBeVisible();
  await page.locator('#btn-alarm').click();
  await expect(page.locator('#alarm-banner')).toBeHidden();
});

test('窄屏导航可折叠，主要控件无横向溢出', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page);
  await page.getByRole('button', { name: '打开空间导航', exact: true }).click();
  await expect(page.getByRole('complementary', { name: '空间导航' })).toBeVisible();
  await page.locator('.bld-item[data-id="C"]').click();
  await expect(page.locator('#floor-dock')).toBeVisible();
  await page.locator('#floor-dock button[data-f="1"]').click();
  await expect(page.locator('#crumb')).toContainText('2F');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('资产注册与逐层生成设备一致，正常加载没有WebGL遮罩或脚本错误', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await ready(page);
  await expect(page.locator('#webgl-error')).toBeHidden();
  const totals = await page.evaluate(() => ({
    registered: window.__twin.store.assets.size,
    modeled: window.__twin.buildings!.reduce((sum, b) => sum + b.elevatorIds.length + b.floors.reduce((n, f) => n + f.assets.length, 0), 0)
  }));
  expect(totals.registered).toBe(totals.modeled);
  expect(totals.registered).toBeGreaterThan(600);
  await page.waitForTimeout(300);
  expect(errors).toEqual([]);
});

test('房间家具实际加入楼层场景，而不是只有标签与空墙', async ({ page }) => {
  await page.goto('/');
  const furniture = await page.evaluate(async () => {
    const { buildFloor } = await import('/src/world/floor.ts');
    const { CAMPUS } = await import('/src/config/campus.ts');
    const floor = buildFloor(CAMPUS.buildings[0], 2);
    const furniture = floor.interior.getObjectByName('floor-furniture');
    return furniture?.children.length ?? 0;
  });
  expect(furniture).toBeGreaterThan(0);
});

test('鼠标在三维灯具上点击可打开对应设备详情', async ({ page }) => {
  await ready(page);
  await page.evaluate(() => {
    window.__twin.enterBuilding('A');
    window.__twin.enterFloor(2);
  });
  const point = await page.evaluate(() => {
    const t = window.__twin;
    const engine = t.engine!;
    engine.scene.updateMatrixWorld(true);
    engine.camera.updateMatrixWorld(true);
    const floor = t.buildings!.find(b => b.cfg.id === 'A')!.floors[2];
    const light = floor.instPicks.find(p => p.resolve(0) === 'A-F3-L1')!;
    const mesh = light.mesh as typeof light.mesh & { getMatrixAt(i: number, matrix: typeof light.mesh.matrix): void };
    const matrix = mesh.matrix.clone();
    mesh.getMatrixAt(0, matrix);
    const center = mesh.position.clone().setFromMatrixPosition(matrix).applyMatrix4(mesh.matrixWorld).project(engine.camera);
    const rect = engine.renderer.domElement.getBoundingClientRect();
    return { x: rect.left + (center.x + 1) * rect.width / 2, y: rect.top + (1 - center.y) * rect.height / 2 };
  });
  await page.mouse.click(point.x, point.y);
  await expect(page.locator('#detail')).toBeVisible();
  await expect(page.locator('#detail')).toContainText('A-F3-L1');
});

test('夜景标题与实际场景背景保持可读对比', async ({ page }) => {
  await ready(page);
  await page.getByRole('button', { name: '夜景', exact: true }).click();
  const contrast = await page.evaluate(() => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = getComputedStyle(document.getElementById('scene-title')!).color;
    ctx.fillRect(0, 0, 1, 1);
    const text = Array.from(ctx.getImageData(0, 0, 1, 1).data).slice(0, 3);
    const background = window.__twin.engine!.scene.background as unknown as { getHexString(): string };
    const hex = background.getHexString();
    const bg = [0, 2, 4].map(i => parseInt(hex.slice(i, i + 2), 16));
    const luminance = (rgb: number[]) => rgb.map(c => {
      const v = c / 255;
      return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
    }).reduce((sum, value, i) => sum + value * [0.2126, 0.7152, 0.0722][i], 0);
    const a = luminance(text), b = luminance(bg);
    return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
  });
  expect(contrast).toBeGreaterThanOrEqual(4.5);
});

for (const [width, height] of campusViewports) {
  for (const view of ['透视', '俯视'] as const) {
    test(`[campus-layout] ${width}×${height}${view}真实启动、楼栋返回及Reset透视契约`, async ({ page }) => {
      await page.setViewportSize({ width, height });
      // A canonical top deep link tests top startup; perspective uses the real default root.
      // Never click a view button to repair startup framing before observing it.
      await ready(page, campusHash(view));
      await expectCampusOverview(page, view);
      await page.locator('[data-map-building="A"]').click();
      await expect(page.locator('#ui')).toHaveAttribute('data-mode', 'building');
      await page.getByRole('button', { name: '园区总览', exact: true }).click();
      await expectCampusOverview(page, view);
      await page.getByRole('button', { name: '重置视角', exact: true }).click();
      await expectCampusOverview(page, '透视');
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    });
  }
}

for (const [width, height, view] of [[390, 844, '透视'], [812, 375, '俯视']] as const) {
  test(`[campus-layout] ${width}×${height}${view}时间不改构图，楼栋清offset且楼层使用独立安全区`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await ready(page, campusHash(view));
    const before = (await observeCampus(page)).framing;
    await page.getByRole('button', { name: '夜景', exact: true }).click();
    await expect(page.locator('#time-val')).toHaveText('21:00');
    const after = (await observeCampus(page)).framing;
    for (const key of ['position', 'quaternion', 'target'] as const) {
      after[key].forEach((value, i) => expect(value, `time-only ${key}[${i}]`).toBeCloseTo(before[key][i], 6));
    }
    expect({ aspect: after.aspect, fov: after.fov, zoom: after.zoom, offset: after.offset }).toEqual({
      aspect: before.aspect, fov: before.fov, zoom: before.zoom, offset: before.offset
    });
    await page.locator('[data-map-building="A"]').click();
    await expect(page.locator('#ui')).toHaveAttribute('data-mode', 'building');
    // Three.js may retain camera.view after clearViewOffset(); enabled, not nullness, is the contract.
    expect((await observeCampus(page)).framing.offset?.enabled ?? false).toBe(false);
    await page.getByRole('button', { name: '进入 1F 室内', exact: true }).click();
    await expect(page.locator('#ui')).toHaveAttribute('data-mode', 'floor');
    const floor = await observeCampus(page);
    expect(floor.framing.offset?.enabled).toBe(true);
    expect(floor.framing.offset!.fullWidth).toBe(floor.canvas.width);
    expect(floor.framing.offset!.fullHeight).toBe(floor.canvas.height);
    expect(floor.framing.offset).not.toEqual(before.offset);
  });
}

for (const [width, height] of [[320, 568], [812, 375], [568, 320]]) {
  for (const view of ['透视', '俯视'] as const) {
    test(`[campus-layout] 复核 ${width}×${height}${view}演练提示与时间操作不遮挡四个入口`, async ({ page }) => {
      const errors: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      await page.setViewportSize({ width, height });
      await ready(page, campusHash(view));
      await expectCampusOverview(page, view);
      await page.locator('#btn-alarm').click();
      await expect(page.locator('#alarm-banner')).toBeVisible();
      await expectCampusOverview(page, view);
      const sample = await observeCampus(page);
      expect(boxGap(sample.overlays[0], sample.overlays[1]), 'heading and time controls must not overlap').toBeGreaterThanOrEqual(2);
      expect(await page.locator('.map-labels').getAttribute('data-overflow')).not.toBe('true');
      expect(await page.evaluate(() => {
        const e = window.__twin.engine!;
        return e.camera.position.distanceTo(e.controls.target) < e.controls.maxDistance;
      })).toBe(true);
      for (const selector of ['#btn-day', '#btn-night', '#time-slider', '#btn-view-reset', '#btn-zoom-in', '#btn-zoom-out']) {
        const target = page.locator(selector);
        expect(await target.evaluate(el => {
          const r = el.getBoundingClientRect();
          return r.width >= 40 && r.height >= 40 && document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('button,input') === el;
        }), `${selector} remains directly reachable`).toBe(true);
      }
      await page.locator('#btn-night').click();
      await expect(page.locator('#time-val')).toHaveText('21:00');
      await page.locator('#btn-day').click();
      await page.locator('#btn-alarm').click();
      await expect(page.locator('#alarm-banner')).toBeHidden();
      await expectCampusOverview(page, view);
      expect(errors).toEqual([]);
    });
  }
}

for (const [width, height] of [[320, 568], [568, 320], [812, 375]]) {
  test(`[campus-layout] 视觉复核 ${width}×${height}演练说明受网格行约束且滚动可读完`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await ready(page);
    await page.locator('#btn-alarm').click();
    await expect(page.locator('#alarm-banner')).toBeVisible();
    const heading = page.locator('.scene-heading');
    const measure = () => heading.evaluate(el => {
      const r = el.getBoundingClientRect();
      const tools = document.querySelector('.view-tools')!.getBoundingClientRect();
      return { bottom: r.bottom, toolsTop: tools.top, scrollHeight: el.scrollHeight, height: el.clientHeight, scrollTop: el.scrollTop };
    });
    const before = await measure();
    expect(before.toolsTop - before.bottom, 'scroll viewport must end before the fixed toolbar').toBeGreaterThanOrEqual(6);
    expect(before.scrollHeight).toBeGreaterThan(before.height);
    await heading.hover();
    await page.mouse.wheel(0, 500);
    await expect.poll(async () => (await measure()).scrollTop).toBeGreaterThan(0);
    expect(await page.locator('#alarm-description').evaluate(el => {
      const range = document.createRange();
      range.setStart(el.lastChild!, Math.max(0, el.lastChild!.textContent!.length - 10));
      range.setEnd(el.lastChild!, el.lastChild!.textContent!.length);
      const r = range.getBoundingClientRect();
      const viewport = document.querySelector('.scene-heading')!.getBoundingClientRect();
      return r.top >= viewport.top && r.bottom <= viewport.bottom;
    }), 'the ending instructions remain readable after native wheel scrolling').toBe(true);
    await expect(page.locator('#alarm-banner')).toBeVisible();
    expect((await measure()).bottom).toBeLessThanOrEqual(before.toolsTop - 6);
  });
}

test('[campus-layout] 正常动效同帧返回再进入楼栋取消尚未写入的园区投影', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.setViewportSize({ width: 812, height: 375 });
  await ready(page);
  await page.locator('[data-map-building="A"]').click();
  await expect.poll(async () => (await observeCampus(page)).framing.offset?.enabled ?? false).toBe(false);
  // Same-turn native activations model rapid navigation/replay without advancing the tween clock.
  await page.evaluate(() => {
    document.querySelector<HTMLButtonElement>('#crumb [data-l="home"]')!.click();
    document.querySelector<HTMLButtonElement>('.bld-item[data-id="B"]')!.click();
  });
  await expect(page.locator('#scene-title')).toHaveText('B座 · 数据中心');
  expect((await observeCampus(page)).framing.offset?.enabled ?? false).toBe(false);
  await page.waitForTimeout(1000);
  expect((await observeCampus(page)).framing.offset?.enabled ?? false).toBe(false);
});

test('[campus-layout] 复核 减少动效的视图切换后HUD立即采用新安全区', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await ready(page);
  await expectCampusOverview(page, '透视');
  await page.locator('#btn-view-top').click();
  await page.locator('#btn-alarm').click();
  const sample = await observeCampus(page);
  const top = sample.overlays.find(box => box.selector === '.scene-top')!;
  const time = sample.overlays.find(box => box.selector === '.scene-time')!;
  const centerY = (top.bottom + time.top) / 2 - sample.canvas.top;
  expect(sample.framing.offset?.offsetY).toBeCloseTo(sample.canvas.height / 2 - centerY, 1);
});

test('[campus-layout] 正常动效进入楼栋不在flight开始前瞬移投影', async ({ page }) => {
  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.setViewportSize({ width: 812, height: 375 });
  await ready(page);
  await expectCampusOverview(page, '透视');
  await page.evaluate(() => {
    const button = document.querySelector<HTMLButtonElement>('[data-map-building="A"]')!;
    const position = () => {
      const e = window.__twin.engine!;
      e.camera.updateMatrixWorld(true);
      const p = e.controls.target.clone().set(-52, 32.8, -26).project(e.camera);
      const r = e.renderer.domElement.getBoundingClientRect();
      return [r.left + (p.x + 1) * r.width / 2, r.top + (1 - p.y) * r.height / 2];
    };
    let before: number[];
    button.addEventListener('click', () => { before = position(); }, { capture: true, once: true });
    button.addEventListener('click', () => { button.dataset.projectionJump = String(Math.hypot(...position().map((value, i) => value - before[i]))); }, { once: true });
  });
  await page.locator('[data-map-building="A"]').click();
  expect(Number(await page.locator('[data-map-building="A"]').getAttribute('data-projection-jump'))).toBeLessThan(.2);
  await expect.poll(async () => (await observeCampus(page)).framing.offset?.enabled ?? false).toBe(false);
});

test('[campus-layout] 复核 820×600当前楼栋的原生标签不被首页面包屑截获', async ({ page }) => {
  await page.setViewportSize({ width: 820, height: 600 });
  await ready(page);
  await page.locator('[data-map-building="A"]').click();
  const label = page.locator('[data-map-building="A"]');
  await expect(label).toBeVisible();
  await expect.poll(async () => (await observeCampus(page)).labels.find(item => item.id === 'A')!.hits.map(hit => hit.id)).toEqual(['A', 'A', 'A', 'A', 'A']);
  await label.click();
  await expect(page.locator('#ui')).toHaveAttribute('data-mode', 'floor');
  await expect(page.locator('#crumb')).toContainText('1F');
});

// Separate short cycles cover the sidebar breakpoint, orientation change, and 320px edge
// without putting every viewport/view/entry transition into one 25-second test.
for (const [from, to] of [
  [[1440, 960], [820, 960]],
  [[390, 844], [812, 375]],
  [[320, 568], [390, 844]]
] as const) {
  for (const view of ['透视', '俯视'] as const) {
    test(`[campus-layout] ${from.join('×')}→${to.join('×')}→${from.join('×')}${view}切换及resize循环`, async ({ page }) => {
      await page.setViewportSize({ width: from[0], height: from[1] });
      await ready(page, campusHash(view));
      await expectCampusOverview(page, view);
      const other: CampusView = view === '透视' ? '俯视' : '透视';
      await page.getByRole('button', { name: other, exact: true }).click();
      await expectCampusOverview(page, other);
      await page.setViewportSize({ width: to[0], height: to[1] });
      await expectCampusOverview(page, other);
      await page.setViewportSize({ width: from[0], height: from[1] });
      await expectCampusOverview(page, other);
      await page.getByRole('button', { name: view, exact: true }).click();
      await expectCampusOverview(page, view);
    });
  }
}
