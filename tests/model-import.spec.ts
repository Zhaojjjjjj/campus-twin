import { test, expect } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createServer, type ViteDevServer } from 'vite';
import { openAccounts, manageAccount } from '../server/accounts.mjs';
import { createAssetRegistry } from '../server/assets.mjs';
import { ifcBindings } from '../server/ifc-bindings.mjs';
import { initSpace, manageSpace } from '../server/space.mjs';
import { runBackup } from '../server/backup.mjs';
import { parseDxf } from '../src/space/dxf';
import { parseIfc } from '../src/space/ifc';
import { calibrateModel } from '../shared/model-calibration.mjs';
import { modelBounds, modelError, signModelCalibration } from '../shared/space-model.mjs';

const dxf = [
  0,
  'SECTION',
  2,
  'HEADER',
  9,
  '$INSUNITS',
  70,
  4,
  0,
  'ENDSEC',
  0,
  'SECTION',
  2,
  'BLOCKS',
  0,
  'BLOCK',
  2,
  'Outline',
  10,
  0,
  20,
  0,
  30,
  0,
  0,
  'LWPOLYLINE',
  90,
  4,
  70,
  1,
  10,
  0,
  20,
  0,
  10,
  6000,
  20,
  0,
  10,
  6000,
  20,
  4000,
  10,
  0,
  20,
  4000,
  0,
  'ENDBLK',
  0,
  'ENDSEC',
  0,
  'SECTION',
  2,
  'ENTITIES',
  0,
  'INSERT',
  2,
  'Outline',
  10,
  500000,
  20,
  800000,
  30,
  0,
  0,
  'TEXT',
  1,
  'CAD annotation',
  0,
  'ENDSEC',
  0,
  'EOF',
].join('\r\n');
const ifc = `ISO-10303-21;
HEADER;
FILE_SCHEMA(('IFC4'));
ENDSEC;
DATA;
#1=IFCPROJECT('project',$,'楼栋',$,$,$,$,(#4),#3);
#2=IFCSIUNIT(*,.LENGTHUNIT.,.MILLI.,.METRE.);
#3=IFCUNITASSIGNMENT((#2));
#4=IFCGEOMETRICREPRESENTATIONCONTEXT($,'Model',3,1.E-5,#6,$);
#5=IFCCARTESIANPOINT((0.,0.,0.));
#6=IFCAXIS2PLACEMENT3D(#5,$,$);
#7=IFCLOCALPLACEMENT($,#6);
#8=IFCCARTESIANPOINT((1000.,2000.,3000.));
#9=IFCAXIS2PLACEMENT3D(#8,$,$);
#10=IFCLOCALPLACEMENT(#7,#9);
#11=IFCDIRECTION((0.,0.,1.));
#12=IFCRECTANGLEPROFILEDEF(.AREA.,$,$,8000.,4000.);
#13=IFCEXTRUDEDAREASOLID(#12,#6,#11,3200.);
#14=IFCSHAPEREPRESENTATION(#4,'Body','SweptSolid',(#13));
#15=IFCPRODUCTDEFINITIONSHAPE($,$,(#14));
#16=IFCWALL('0AAAAAAAAAAAAAAAAAAAA1',$,'Wall; north',$,$,#10,#15,'EQ-01',$);
ENDSEC;
END-ISO-10303-21;`;

test('DXF 按声明单位展开块，IFC 采用构件坐标并保留实际尺寸', () => {
  const plan = parseDxf(dxf, 1).finish('outline.dxf', 'DXF', 1);
  expect(modelBounds(plan)).toEqual({ min: [-3, 0, -2], max: [3, 0, 2] });
  expect(plan.lines).toHaveLength(24);
  expect(plan.warnings.join(' ')).toContain('TEXT');
  const raw = parseIfc(ifc);
  expect(modelBounds(raw)).toEqual({ min: [-3, 3, -4], max: [5, 6.2, 0] });
  const model = raw.finish('wall.ifc', 'IFC', null);
  expect(model.faces.length / 9).toBe(12);
  expect(model.components).toEqual([
    {
      globalId: '0AAAAAAAAAAAAAAAAAAAA1',
      type: 'IFCWALL',
      name: 'Wall; north',
      tag: 'EQ-01',
      firstTriangle: 0,
      triangleCount: 12,
    },
  ]);
  const duplicated = parseIfc(
    ifc.replace(
      '#16=IFCWALL',
      "#20=IFCWALL('0AAAAAAAAAAAAAAAAAAAA1',$,'Duplicate',$,$,#10,#15,'EQ-02',$);\n#16=IFCWALL",
    ),
  ).finish('duplicate.ifc', 'IFC', null);
  expect(duplicated.components).toEqual([]);
  const storey = parseIfc(ifc.replace('IFCWALL(', 'IFCBUILDINGSTOREY(')).finish('storey.ifc', 'IFC', null);
  expect(storey.components![0].tag).toBe('');
  const proxy = parseIfc(
    ifc.replace('IFCWALL(', 'IFCPROXY(').replace("#15,'EQ-01',$", "#15,.PRODUCT.,'EQ-01'"),
  ).finish('proxy.ifc', 'IFC', null);
  expect(proxy.components![0].tag).toBe('EQ-01');
  expect(duplicated.faces.length).toBe(2 * model.faces.length);
  const bounds = { w: 44, d: 24, floorH: 4, floors: 3 };
  expect(modelError([{ ...model, components: undefined }], bounds)).toBeUndefined();
  expect(
    modelError([{ ...model, components: [{ ...model.components![0], triangleCount: 13 }] }], bounds),
  ).toContain('构件');
  expect(modelBounds(model)).toEqual({ min: [-4, 0, -2], max: [4, 3.2, 2] });
  expect(() =>
    parseIfc(ifc.replace('IFCEXTRUDEDAREASOLID', 'IFCUNSUPPORTED')).finish('none.ifc', 'IFC', null),
  ).toThrow(/没有可读取/);
  expect(() => parseDxf('binary\x00', 1)).toThrow(/ASCII DXF/);
  expect(
    modelError([{ ...plan, lines: [0, 0, 0, 1, NaN, 1] }], { w: 44, d: 24, floorH: 4, floors: 3 }),
  ).toContain('坐标');
});

test('控制点校准证据绑定文件指纹与当前定位，手动改动后失效', () => {
  const raw = parseDxf(dxf, 1).finish('outline.dxf', 'DXF', 1);
  expect(raw.unitScale).toBe(0.001);
  expect(raw.normalizedOrigin).toHaveLength(3);
  expect(raw.normalizedOrigin!.every(Number.isFinite)).toBe(true);
  const provenance = {
    sha256: 'a'.repeat(64),
    size: 2048,
    fileName: 'outline.dxf',
    format: 'DXF' as const,
    unitScale: raw.unitScale!,
    axisMapping: 'X→X · Y→-Z · Z→Y',
    normalizedOrigin: raw.normalizedOrigin!,
    geometrySha256: 'b'.repeat(64),
  };
  const points = [
    { source: [-3, 0, -2] as [number, number, number], target: [-1, 0, -1] as [number, number, number] },
    { source: [3, 0, -2] as [number, number, number], target: [5, 0, -1] as [number, number, number] },
    { source: [-3, 0, 2] as [number, number, number], target: [-1, 0, 3] as [number, number, number] },
  ];
  const fit = calibrateModel(points, 0.01);
  const model = {
    ...raw,
    provenance,
    placement: fit.placement,
    calibration: {
      points,
      tolerance: 0.01,
      ...fit,
      fileSha256: provenance.sha256,
      geometrySha256: provenance.geometrySha256,
      actor: '',
      at: 0,
    },
  };
  const bounds = { w: 44, d: 24, floorH: 4, floors: 3 };
  expect(modelError([model], bounds)).toBeUndefined();
  signModelCalibration(model, 'designer', 1234);
  expect(model.calibration).toMatchObject({ actor: 'designer', at: 1234, withinTolerance: true });
  const signed = structuredClone(model.calibration);
  // Re-submitting unchanged evidence against the published record keeps the original signature.
  signModelCalibration(model, 'other', 9999, signed);
  expect(model.calibration.actor).toBe('designer');
  expect(model.calibration.at).toBe(1234);
  // New evidence must be re-signed even when the fitted placement stays the same.
  model.calibration!.tolerance = 2;
  signModelCalibration(model, 'inspector', 5678, signed);
  expect(model.calibration).toMatchObject({ actor: 'inspector', at: 5678, tolerance: 2 });
  const resigned = structuredClone(model.calibration);
  model.calibration!.points = [
    ...points,
    { source: [0, 0, 0] as [number, number, number], target: [2, 0, 1] as [number, number, number] },
  ];
  signModelCalibration(model, 'surveyor', 7777, resigned);
  expect(model.calibration).toMatchObject({ actor: 'surveyor', at: 7777 });
  expect(
    modelError([{ ...model, placement: { ...model.placement!, x: model.placement!.x + 0.2 } }], bounds),
  ).toContain('校准');
  expect(
    modelError([{ ...model, provenance: { ...provenance, sha256: 'c'.repeat(64) } }], bounds),
  ).toContain('校准');
  expect(modelBounds({ ...raw, placement: { x: 0, z: 0, angle: 0, elevation: 1 } }).min[1]).toBe(1);
  expect(
    modelError([{ ...raw, placement: { x: 0, z: 0, angle: 0, elevation: 5 } }], bounds),
  ).toContain('超出');
  expect(modelError([{ ...raw, provenance: { ...provenance, sha256: 'bad' } }], bounds)).toContain('来源');
});

test('服务端签认控制点校准，并在发布审阅中提示模型变化与受影响的IFC绑定', () => {
  const campus = JSON.parse(readFileSync(new URL('../shared/campus.json', import.meta.url), 'utf8'));
  const floorPrograms = JSON.parse(readFileSync(new URL('../shared/floor-programs.json', import.meta.url), 'utf8'));
  const base = () => ({
    ...structuredClone(campus.buildings.find((b: any) => b.id === 'A')),
    programs: structuredClone(floorPrograms.A),
  });
  const assets = (building: { floors: number; name: string }) => {
    const list: any[] = [];
    for (let floor = 0; floor < building.floors; floor++)
      list.push({
        id: `A-F${floor + 1}-S1`,
        type: 'sensor',
        name: `A-F${floor + 1}-S1`,
        buildingId: 'A',
        buildingName: building.name,
        floorIdx: floor,
        roomId: '',
        meta: {},
      });
    for (const shaft of [1, 2])
      list.push({
        id: `A-EL${shaft}`,
        type: 'elevator',
        name: `A 座 电梯${shaft}`,
        buildingId: 'A',
        buildingName: building.name,
        floorIdx: 0,
        meta: {},
      });
    return list;
  };
  const db = new DatabaseSync(':memory:');
  try {
    initSpace(db);
    const registry = createAssetRegistry(db);
    const raw = parseIfc(ifc).finish('wall.ifc', 'IFC', null);
    const provenance = {
      sha256: 'd'.repeat(64),
      size: 4096,
      fileName: 'wall.ifc',
      format: 'IFC' as const,
      unitScale: raw.unitScale!,
      axisMapping: 'X→X · Y→-Z · Z→Y',
      normalizedOrigin: raw.normalizedOrigin!,
      geometrySha256: 'e'.repeat(64),
    };
    const points = [
      { source: [-4, 0, -2] as [number, number, number], target: [-2, 0, -1] as [number, number, number] },
      { source: [4, 0, -2] as [number, number, number], target: [6, 0, -1] as [number, number, number] },
      { source: [-4, 0, 2] as [number, number, number], target: [-2, 0, 3] as [number, number, number] },
    ];
    const fit = calibrateModel(points, 0.01);
    const calibrated = {
      ...raw,
      provenance,
      placement: fit.placement,
      calibration: {
        points,
        tolerance: 0.01,
        ...fit,
        fileSha256: provenance.sha256,
        geometrySha256: provenance.geometrySha256,
        actor: '',
        at: 0,
      },
    };
    db.prepare('INSERT INTO space_versions(building,data) VALUES(?,?)').run(
      'A',
      JSON.stringify({ revision: 1, building: { ...base(), imports: [{ ...raw, provenance }] }, assets: [] }),
    );
    registry.create(
      { id: 'EQ-01', name: 'EQ-01', source: 'north', externalId: 'eq-01', buildingId: 'A' },
      'admin',
    );
    const asset = registry.get('EQ-01');
    registry.bindIfc(asset, 'A', raw.components![0].globalId, 'admin');
    const result = manageSpace(
      db,
      { role: 'admin', name: 'planner' },
      'POST',
      'draft',
      { id: 'A', token: null, base: 1, building: { ...base(), imports: [calibrated] }, assets: assets(base()) },
    );
    expect(result.building.imports[0].calibration).toMatchObject({
      actor: 'planner',
      withinTolerance: true,
    });
    expect(result.building.imports[0].calibration.at).toBeGreaterThan(0);
    expect(result.imports.changed).toContainEqual(
      expect.objectContaining({ floor: null, fileName: 'wall.ifc' }),
    );
    expect(result.imports.affectedIfcAssets).toContainEqual(
      expect.objectContaining({ id: 'EQ-01', ifcGlobalId: raw.components![0].globalId }),
    );
  } finally {
    db.close();
  }
});

test('模型导入提示区分独立自动归一化、人工定位与未记录的实测校准', async ({ page }) => {
  test.setTimeout(60000);
  const dir = await mkdtemp(join(tmpdir(), 'twin-import-status-')),
    file = join(dir, 'work.sqlite');
  const before = process.env.TWIN_WORK_ORDERS_FILE,
    backup = process.env.TWIN_BACKUP_ENABLED;
  process.env.TWIN_WORK_ORDERS_FILE = file;
  process.env.TWIN_BACKUP_ENABLED = 'false';
  let server: ViteDevServer | undefined;
  try {
    const accounts = await openAccounts(file + '.accounts.sqlite');
    const password = await manageAccount(accounts, 'create', 'designer', 'admin');
    accounts.close();
    server = await createServer({ server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
    await server.listen();
    const base = server.resolvedUrls!.local[0];
    await page.request.post(base + 'api/work-orders/session', { data: { name: 'designer', password } });
    await page.goto(base + 'space-admin.html');
    await expect(page.locator('#editor')).toBeVisible();
    await expect(page.locator('#message')).toContainText('预览已更新', { timeout: 20000 });
    await expect(page.locator('#editor')).toHaveJSProperty('inert', false);
    const panel = page.locator('#model-import');
    await page.getByLabel('选择模型文件', { exact: false }).setInputFiles({
      name: 'status.dxf',
      mimeType: 'application/octet-stream',
      buffer: Buffer.from(dxf),
    });
    await expect(panel.locator('[role=status]')).toContainText('导入成功', { timeout: 20000 });
    const record = panel.locator('.import-record');
    await expect(record).toContainText('自动归一化：每个文件独立按自身几何范围居中、底部对齐');
    await expect(record).toContainText('定位状态：默认未与其他文件或现场校准');
    await expect(record).toContainText('实测校准状态：未记录');
    await expect(record).toContainText('范围检查仅检查本文件是否超出楼栋或楼层尺寸范围，不证明跨文件配准');
    await expect(record).toContainText('SHA-256');
    await expect(record).toContainText('几何指纹');

    await record.getByRole('button', { name: '旋转 90°' }).click();
    await expect(record).toContainText('定位状态：已人工调整；未由控制点验证');
    await expect(record).toContainText('实测校准状态：未记录');
    await record.getByText('平面定位', { exact: true }).click();
    await record.getByLabel('X 偏移（米）').fill('1.5');
    await record.getByRole('button', { name: '应用定位' }).click();
    await expect(record).toContainText('定位状态：已人工调整；未由控制点验证');
    await expect(record).toContainText('实测校准状态：未记录');
    await record.getByText('控制点校准', { exact: true }).click();
    await record
      .getByLabel('控制点（每行：源X,源Y,源Z => 目标X,目标Y,目标Z）')
      .fill('-3,0,-2 => -1,0,-1\n3,0,-2 => 5,0,-1\n-3,0,2 => -1,0,3');
    await record.getByLabel('容差（米）').fill('0.01');
    await record.getByRole('button', { name: '计算并应用校准' }).click();
    await expect(record).toContainText('实测校准状态：计算配准（保存草稿后由服务端签认）');
  } finally {
    await server?.close();
    if (before === undefined) delete process.env.TWIN_WORK_ORDERS_FILE;
    else process.env.TWIN_WORK_ORDERS_FILE = before;
    if (backup === undefined) delete process.env.TWIN_BACKUP_ENABLED;
    else process.env.TWIN_BACKUP_ENABLED = backup;
    await rm(dir, { recursive: true, force: true });
  }
});

test('外部设备编号在预览后重号时，自动匹配必须重新核对，管理员仍可手选', () => {
  const db = new DatabaseSync(':memory:');
  try {
    initSpace(db);
    const registry = createAssetRegistry(db);
    const model = parseIfc(ifc).finish('equipment.ifc', 'IFC', null);
    db.prepare('INSERT INTO space_versions(building,data) VALUES(?,?)').run(
      'A',
      JSON.stringify({
        revision: 1,
        building: { id: 'A', imports: [model] },
        assets: [],
      }),
    );
    const create = (id: string, source: string) =>
      registry.create({ id, name: id, source, buildingId: 'A', externalId: ' eq-01 ' }, 'admin');
    create('asset-1', 'north');
    const params = new URLSearchParams({ building: 'A', field: 'externalId' });
    const request = (method: string, body = {}) =>
      ifcBindings(db, registry, { name: 'admin', role: 'admin' }, method, params, body);
    const preview = request('GET');
    expect(preview.rows[0]).toMatchObject({ status: 'unique', suggestion: model.components![0].globalId });
    const binding = { id: 'asset-1', revision: 1, globalId: preview.rows[0].suggestion, automatic: true };
    const save = () =>
      request('POST', { building: 'A', field: 'externalId', spaceRevision: 1, bindings: [binding] });
    create('asset-2', 'south');
    expect(save).toThrow(/重新匹配/);
    expect(registry.get('asset-1').revision).toBe(1);
    binding.automatic = false;
    expect(save()).toEqual({ saved: 1 });
    expect(registry.get('asset-1').externalId).toBe('eq-01');
  } finally {
    db.close();
  }
});

test('导入并发布 DXF 和 IFC，批量绑定设备、双向定位、备份恢复与撤回模型', async ({ page }) => {
  test.setTimeout(150000);
  const dir = await mkdtemp(join(tmpdir(), 'twin-import-')),
    file = join(dir, 'work.sqlite');
  const before = process.env.TWIN_WORK_ORDERS_FILE,
    backup = process.env.TWIN_BACKUP_ENABLED;
  process.env.TWIN_WORK_ORDERS_FILE = file;
  process.env.TWIN_BACKUP_ENABLED = 'false';
  let server: ViteDevServer | undefined;
  try {
    const accounts = await openAccounts(file + '.accounts.sqlite');
    const pass = await manageAccount(accounts, 'create', 'designer', 'admin');
    const reader = await manageAccount(accounts, 'create', 'reader', 'viewer');
    accounts.close();
    server = await createServer({ server: { host: '127.0.0.1', port: 0 }, logLevel: 'error' });
    await server.listen();
    const base = server.resolvedUrls!.local[0],
      api = (s: string) => base + 'api/' + s;
    await page.request.post(api('work-orders/session'), { data: { name: 'designer', password: pass } });
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(base + 'space-admin.html');
    const upload = page.getByLabel('选择模型文件', { exact: false }),
      panel = page.locator('#model-import');
    const send = async (name: string, data: string) => {
      await expect(page.locator('#editor')).toBeVisible();
      await expect(page.locator('#editor')).toHaveJSProperty('inert', false);
      await upload.setInputFiles({ name, mimeType: 'application/octet-stream', buffer: Buffer.from(data) });
    };
    await expect(page.locator('#message')).toContainText('预览已更新', { timeout: 20000 });
    const guid = (n: number) => '0AAAAAAAAAAAAAAAAAAAA' + n;
    const additional = [2, 3, 4]
      .map(
        (n) =>
          `#${n + 20}=IFCPUMP('${guid(n)}',$,'水泵 ${n}',$,$,#10,#15,'${n === 4 ? 'P-04' : 'EQ-02'}',$);`,
      )
      .join('\n');
    await send('wall.ifc', ifc.replace('ENDSEC;\nEND-ISO', additional + '\nENDSEC;\nEND-ISO'));
    await expect(page.locator('#preview-caption')).toContainText('wall.ifc', { timeout: 15000 });
    await page.getByLabel('编辑楼层').selectOption('1');
    await page.getByLabel('导入位置').selectOption('floor');
    await send('floor.dxf', dxf);
    await expect(page.locator('#preview-caption')).toContainText('2F 楼层剖面 · floor.dxf');
    await panel.getByRole('button', { name: '旋转 90°' }).last().click();
    await expect(panel).toContainText('宽 4 × 深 6');
    const align = panel.locator('.import-record').last();
    await align.getByText('平面定位', { exact: true }).click();
    await align.getByLabel('X 偏移（米）').fill('1.5');
    await align.getByRole('button', { name: '应用定位' }).click();
    await send('broken.dxf', 'not a drawing');
    await expect(panel.locator('[role=status]')).toContainText('DXF');
    await expect(panel).toContainText('floor.dxf');
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
    await page.locator('#save').click();
    await expect(page.locator('#message')).toContainText('草稿已保存', { timeout: 30000 });
    await expect(page.locator('#impact')).toContainText('模型变更');
    expect(await (await page.request.get(api('space'))).json()).toEqual([]);
    const {
      drafts: [draft],
    } = await (await page.request.get(api('space/manage'))).json();
    const invalid = { ...draft.building, imports: [{ ...draft.building.imports[0], faces: [0, 0, 0] }] };
    expect(
      (
        await page.request.post(api('space/draft'), {
          data: { id: 'A', token: draft.token, base: draft.base, building: invalid, assets: draft.assets },
        })
      ).status(),
    ).toBe(400);
    await page.reload();
    await expect(panel).toContainText('floor.dxf');
    await page.locator('#publish').click();
    await expect(page.locator('#message')).toContainText('楼栋已发布', { timeout: 15000 });
    const [{ building }] = await (await page.request.get(api('space'))).json();
    expect(building.imports.map((m: any) => [m.format, m.floor])).toEqual([
      ['IFC', null],
      ['DXF', 1],
    ]);
    expect(building.imports[1].placement).toEqual({ x: 1.5, z: 0, angle: 90 });
    await page.goto(base);
    await expect.poll(() => page.evaluate(() => window.__twin?.buildings.length), { timeout: 20000 }).toBe(4);
    expect(
      await page.evaluate(() => {
        const b = window.__twin.buildings.find((b) => b.cfg.id === 'A')!;
        const outer = b.group.getObjectByName('imported-IFC-wall.ifc');
        return [
          outer?.children.length,
          b.pickMeshes.includes(outer!.children[0]),
          !!b.loadFloor(1).group.getObjectByName('imported-DXF-floor.dxf'),
          !!b.loadFloor(0).group.getObjectByName('imported-DXF-floor.dxf'),
        ];
      }),
    ).toEqual([1, true, true, false]);
    for (const id of ['EQ-01', 'EQ-02', 'OTHER']) {
      expect((await page.request.post(api('assets'), { data: { id, name: id, buildingId: 'A' } })).ok()).toBe(
        true,
      );
    }
    const preview = await page.request.get(api('ifc-bindings?building=A&field=id'));
    expect(preview.status()).toBe(200);
    const result = await preview.json();
    expect(result.rows.map((r: any) => [r.id, r.status])).toEqual([
      ['EQ-01', 'unique'],
      ['EQ-02', 'ambiguous'],
      ['OTHER', 'unmatched'],
    ]);
    const batch = (bindings: unknown[], spaceRevision = result.spaceRevision) =>
      page.request.post(api('ifc-bindings'), {
        data: { building: 'A', spaceRevision, bindings },
      });
    const row = (id: string, n: number, revision = 1) => ({ id, globalId: guid(n), revision });
    expect((await batch([row('EQ-01', 1), row('OTHER', 1)])).status()).toBe(409);
    expect((await batch([row('EQ-01', 1), row('OTHER', 4, 8)])).status()).toBe(409);
    expect((await batch([row('EQ-01', 1)], 0)).status()).toBe(409);
    expect((await (await page.request.get(api('assets/EQ-01'))).json()).asset.revision).toBe(1);
    await page.keyboard.press('/');
    await page.locator('#workspace-tab-assets').click();
    const ledger = page.locator('#workspace-pane-assets');
    await ledger.getByRole('button', { name: '批量绑定 IFC 构件' }).click();
    await expect(ledger).toContainText('编号重复');
    await ledger.getByRole('button', { name: '为 OTHER 选择构件' }).click();
    await ledger.getByLabel('搜索 IFC 构件').fill('P-04');
    await ledger.getByRole('button', { name: /水泵 4/ }).click();
    await ledger.getByRole('button', { name: '保存 2 项绑定' }).click();
    await expect(ledger).toContainText('已保存 2 项绑定');
    const linked = (await (await page.request.get(api('assets/OTHER'))).json()).asset;
    expect(linked).toMatchObject({ ifcGlobalId: guid(4), modelId: '', revision: 2 });
    expect((await batch([row('EQ-02', 4)])).status()).toBe(409);
    await ledger.getByRole('button', { name: '返回资产列表' }).click();
    await ledger.getByRole('button', { name: 'EQ-01', exact: true }).click();
    await ledger.getByRole('button', { name: '定位 IFC 构件' }).click({ timeout: 5000 });
    await expect.poll(() => page.evaluate(() => window.__twin.context.mode)).toBe('building');
    await expect
      .poll(() => page.evaluate(() => window.__twin.engine.scene.getObjectByName('asset-selection')?.visible))
      .toBe(true);
    // Project the centre of the selected component to the canvas and use the real pointer handler.
    await page.setViewportSize({ width: 1440, height: 960 });
    await expect
      .poll(
        async () => {
          const target = await page.evaluate(() => {
            const { engine } = window.__twin;
            const box = engine.scene.getObjectByName('asset-selection') as import('three').Box3Helper;
            const p = box.box.getCenter(engine.camera.position.clone()).project(engine.camera);
            const r = engine.renderer.domElement.getBoundingClientRect();
            const x = r.left + ((1 + p.x) * r.width) / 2,
              y = r.top + ((1 - p.y) * r.height) / 2;
            return { x, y, visible: document.elementFromPoint(x, y) === engine.renderer.domElement };
          });
          if (target.visible) {
            await page.mouse.click(target.x, target.y);
          }
          return (
            (await ledger.locator('[data-detail] h3').isVisible()) &&
            (await page.locator('#workspace-dialog').evaluate((el) => el.hasAttribute('open')))
          );
        },
        { timeout: 10000 },
      )
      .toBe(true);
    await expect(ledger.locator('[data-detail] h3')).toHaveText('EQ-01');
    const history = await (await page.request.get(api('assets/EQ-01/history'))).json();
    expect(history.history[0]).toMatchObject({ changedBy: 'designer', snapshot: { ifcGlobalId: guid(1) } });
    // External numbers may repeat across sources.
    const create = (id: string, externalId: string, source: string) =>
      page.request.post(api('assets'), { data: { id, name: id, externalId, source, buildingId: 'A' } });
    await create('field-2', ' eq-02 ', 'north');
    await create('field-3', 'EQ-02', 'south');
    const external = await (await page.request.get(api('ifc-bindings?building=A&field=externalId'))).json();
    expect(external.rows.filter((r: any) => r.id.startsWith('field-')).map((r: any) => r.status)).toEqual([
      'ambiguous',
      'ambiguous',
    ]);
    await page.request.post(api('work-orders/session'), { data: { name: 'reader', password: reader } });
    expect((await batch([row('EQ-02', 2)])).status()).toBe(403);
    expect((await (await page.request.get(api('assets/OTHER'))).json()).asset.ifcGlobalId).toBe(guid(4));
    await page.request.post(api('work-orders/session'), { data: { name: 'designer', password: pass } });
    const snapshot = join(dir, 'backup.json'),
      restored = join(dir, 'restored.sqlite');
    await runBackup('create', snapshot, undefined, file);
    await runBackup('restore', snapshot, restored);
    const db = new DatabaseSync(restored);
    try {
      expect(
        JSON.parse(db.prepare('SELECT data FROM physical_assets WHERE id=?').get('OTHER')!.data as string)
          .ifcGlobalId,
      ).toBe(guid(4));
      expect(
        JSON.parse(db.prepare('SELECT data FROM space_versions').get()!.data as string).building.imports,
      ).toEqual(building.imports);
    } finally {
      db.close();
    }
    await page.goto(base + 'space-admin.html');
    await panel.getByRole('button', { name: '移除模型' }).last().click();
    await expect(panel).not.toContainText('floor.dxf');
    expect((await (await page.request.get(api('space'))).json())[0].building.imports).toHaveLength(2);
    await panel.getByRole('button', { name: '移除模型' }).click();
    await page.locator('#save').click();
    await expect(page.locator('#message')).toContainText('草稿已保存');
    await page.locator('#publish').click();
    await expect(page.locator('#message')).toContainText('先在实物台账解除绑定');
    for (const id of ['EQ-01', 'OTHER']) {
      expect(
        (
          await page.request.patch(api('assets/' + id), {
            data: { ifcGlobalId: '', revision: 2, reason: '撤回模型' },
          })
        ).ok(),
      ).toBe(true);
    }
    await page.locator('#publish').click();
    await expect(page.locator('#message')).toContainText('楼栋已发布');
  } finally {
    await server?.close();
    if (before === undefined) delete process.env.TWIN_WORK_ORDERS_FILE;
    else process.env.TWIN_WORK_ORDERS_FILE = before;
    if (backup === undefined) delete process.env.TWIN_BACKUP_ENABLED;
    else process.env.TWIN_BACKUP_ENABLED = backup;
    await rm(dir, { recursive: true, force: true });
  }
});
