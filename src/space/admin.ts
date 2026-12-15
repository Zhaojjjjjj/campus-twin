import './admin.css';
import { importPanel } from './importPanel';
import { modelError } from '../../shared/space-model.mjs';
import { CAMPUS, type BuildingCfg } from '../config/campus';
import { loadPublishedBuildings, publishedBuildings } from '../config/published';
import { FLOOR_PROGRAMS, ROOM_KIND_LABEL, type FloorProgram, type RoomKind } from '../world/interior-plan';
import { operationsRequest } from '../ui/operations';
import { escapeHtml as h } from '../ui/html';
import type { AssetInfo } from '../data/types';

type Building = BuildingCfg & { programs: FloorProgram[] };
interface Impact {
  id: string;
  name: string;
  modelId: string;
  revision: number;
  type: string;
}
interface ImportChange {
  floor: number | null;
  fileName: string;
  label: string;
}
interface Draft {
  devices: { added: string[]; removed: string[]; changed: string[] };
  roomChanges: { id: string; from?: string; to?: string }[];
  imports: {
    added: ImportChange[];
    removed: ImportChange[];
    changed: ImportChange[];
    affectedIfcAssets: { id: string; name: string; ifcGlobalId: string; modelId: string }[];
  };
  building: Building;
  assets: AssetInfo[];
  token: string;
  base: number;
  revision: number;
  impacts: Impact[];
}
interface History {
  revision: number;
  id: number;
  building: string;
  actor: string;
  at: number;
}
const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const select = (id: string) => el<HTMLSelectElement>(id);
const message = (s: string) => {
  el('message').textContent = s;
};
const button = (id: string) => el<HTMLButtonElement>(id);
const option = (key: string, label: string) => new Option(label, key);
const fields = [
  ['id', '楼栋编号'],
  ['name', '楼栋名称'],
  ['desc', '用途说明'],
  ['x', '中心 X（米）'],
  ['z', '中心 Z（米）'],
  ['w', '宽度（米）'],
  ['d', '进深（米）'],
  ['floors', '层数'],
  ['floorH', '层高（米）'],
] as const;
const form = el<HTMLFormElement>('params');
const drafts = new Map<string, Draft>();
let building: Building,
  draft: Draft | undefined,
  floor = 0,
  dirty = false,
  locked = false;
let draw3d: ReturnType<typeof import('./preview').previewRenderer> | undefined;
let editingNew = false;
function existing(id: string) {
  return CAMPUS.buildings.find((b) => b.id === id);
}
function materialize(b: BuildingCfg): Building {
  const copy = structuredClone(b);
  delete copy.aliases;
  return { ...copy, programs: copy.programs ?? structuredClone(FLOOR_PROGRAMS[b.id]) };
}
const templates = Object.entries(FLOOR_PROGRAMS).flatMap(([id, list]) =>
  list.map((p, i) => ({ id: id + '-' + i, p })),
);
function refreshMap() {
  const rect = (b: BuildingCfg, current = false) =>
    `<rect class="${current ? 'current' : ''}" x="${b.x - b.w / 2}" y="${b.z - b.d / 2}" width="${b.w}" height="${b.d}"/><text x="${b.x}" y="${b.z + 1.6}">${h(b.id)}</text>`;
  el('map').innerHTML =
    CAMPUS.buildings
      .filter((b) => b.id !== building.id)
      .map((b) => rect(b))
      .join('') + rect(building, true);
}
function changed() {
  el('preview').hidden = true;
  el('preview-caption').textContent = '参数已修改，点击上方按钮更新预览。';
  dirty = true;
  button('publish').disabled = true;
  el('impact').textContent = '当前编辑尚未保存。';
  message('可预览修改，再保存草稿。');
}
function renderFloor() {
  select('floor').replaceChildren(
    ...building.programs.map((p, i) => option(String(i), i + 1 + 'F · ' + p.title)),
  );
  select('floor').value = String(floor);
  el('model-import').querySelector<HTMLOptionElement>('[value=floor]')!.textContent = (floor + 1) + 'F 楼层参考层';
  const p = building.programs[floor];
  el<HTMLInputElement>('title').value = p.title;
  const container = el('rooms');
  container.replaceChildren();
  for (const side of ['anchor', 'north', 'south'] as const) {
    const rooms = side === 'anchor' ? (p.anchor ? [p.anchor] : []) : p[side];
    if (!rooms.length) continue;
    const heading = document.createElement('h3');
    heading.textContent = { anchor: '端部房间', north: '北侧房间', south: '南侧房间' }[side];
    container.append(heading);
    rooms.forEach((r, i) => {
      const row = document.createElement('div');
      row.className = 'room';
      const name = document.createElement('input');
      name.value = r.title;
      name.maxLength = 80;
      name.setAttribute('aria-label', heading.textContent + ' ' + (i + 1) + ' 名称');
      name.oninput = () => {
        r.title = name.value;
        changed();
      };
      const kind = document.createElement('select');
      kind.setAttribute('aria-label', heading.textContent + ' ' + (i + 1) + ' 用途');
      for (const [key, label] of Object.entries(ROOM_KIND_LABEL)) kind.add(option(key, label));
      kind.value = r.kind;
      kind.onchange = () => {
        r.kind = kind.value as RoomKind;
        changed();
      };
      row.append(name, kind);
      if (side !== 'anchor' && i + 1 < rooms.length) {
        const merge = document.createElement('button');
        merge.textContent = '与下一间合并';
        merge.onclick = () => {
          [p.anchor, ...p.north, ...p.south]
            .filter((r) => !!r)
            .forEach((r, k) => {
              r!.key ??= k + 1;
            });
          r.weight += rooms[i + 1].weight;
          rooms.splice(i + 1, 1);
          changed();
          renderFloor();
        };
        row.append(merge);
      }
      container.append(row);
    });
  }
}
function impactView() {
  const area = el('impact');
  area.replaceChildren();
  button('publish').disabled = !draft || dirty;
  if (!draft) {
    area.textContent = '保存草稿后可核对设备目录和实物绑定。';
    return;
  }
  const p = document.createElement('p');
  p.textContent = `待发布 v${draft.revision} · ${draft.assets.length} 个设备点位 · ${draft.impacts.length} 项实物绑定需要确认`;
  area.append(p);
  const imports = draft.imports ?? { added: [], removed: [], changed: [], affectedIfcAssets: [] };
  const importLine = document.createElement('p');
  importLine.textContent =
    `模型变更 · 新增 ${imports.added.length} · 移除 ${imports.removed.length} · 变更 ${imports.changed.length}` +
    (imports.affectedIfcAssets.length
      ? ' · 受影响 IFC 绑定 ' + imports.affectedIfcAssets.map((asset) => asset.id).join('、')
      : '');
  area.append(importLine);
  const details = document.createElement('details');
  const { added, removed, changed: modified } = draft.devices;
  const caption = document.createElement('summary');
  caption.textContent =
    '变更明细 · 房间 ' +
    draft.roomChanges.length +
    ' 项 · 新增点位 ' +
    added.length +
    ' · 移除 ' +
    removed.length +
    ' · 更新 ' +
    modified.length;
  details.append(caption);
  details.addEventListener('toggle', () => {
    if (!details.open || details.children.length > 1) return;
    const text = document.createElement('div');
    const changes = draft!.imports ?? { added: [], removed: [], changed: [] };
    for (const [label, list] of [
      ['新增模型', changes.added],
      ['移除模型', changes.removed],
      ['变更模型', changes.changed],
    ] as const) {
      if (!list.length) continue;
      const line = document.createElement('p');
      line.textContent = label + ' · ' + list.map((model) => model.label + ' ' + model.fileName).join('、');
      text.append(line);
    }
    for (const r of draft!.roomChanges) {
      const line = document.createElement('p');
      line.textContent = r.id + ' · ' + (r.from ?? '新增') + ' → ' + (r.to ?? '移除');
      text.append(line);
    }
    for (const [label, ids] of [
      ['新增', added],
      ['移除', removed],
      ['更新', modified],
    ] as const) {
      if (!ids.length) continue;
      const line = document.createElement('p');
      line.textContent = label + ' · ' + ids.join('、');
      text.append(line);
    }
    details.append(text);
  });
  area.append(details);
  for (const a of draft.impacts) {
    const label = document.createElement('label');
    label.textContent = a.name + '（' + a.id + '） · 原点位 ' + a.modelId;
    const targets = document.createElement('select');
    targets.dataset.asset = a.id;
    targets.add(option('', '请选择迁移目标'));
    for (const pt of draft.assets.filter((pt) => pt.type === a.type))
      targets.add(option(pt.id, (pt.id === a.modelId ? '保留 · ' : '') + pt.id + ' · ' + pt.name));
    targets.add(option('__unbind', '解除绑定，保留实物台账'));
    label.append(targets);
    area.append(label);
  }
}
const showImports = importPanel(el('model-import'), () => building, () => floor, changed, work, async target => {
  if (target !== null) { floor = target; renderFloor(); }
  await drawPreview(target ?? undefined);
});
function render() {
  showImports();
  const ids = [...new Set([...CAMPUS.buildings.map((b) => b.id), ...drafts.keys(), building.id])];
  select('building').replaceChildren(
    ...ids.map((id) =>
      option(
        id,
        (drafts.get(id)?.building.name ?? existing(id)?.name ?? building.name) +
          (drafts.has(id) ? ' · 草稿' : ''),
      ),
    ),
  );
  select('building').value = building.id;
  for (const [k] of fields) {
    const input = form.elements.namedItem(k) as HTMLInputElement;
    input.value = String(building[k]);
    if (k === 'id') input.readOnly = !editingNew;
  }
  floor = Math.min(floor, building.floors - 1);
  refreshMap();
  renderFloor();
  impactView();
}
function choose(id: string) {
  el('preview').hidden = true;
  el('preview-caption').textContent = '选择外观或楼层查看预览。';
  draft = drafts.get(id);
  building = materialize(draft?.building ?? existing(id)!);
  floor = 0;
  dirty = false;
  editingNew = false;
  render();
  message('');
}
function newBuilding(copy: boolean) {
  el('preview').hidden = true;
  el('preview-caption').textContent = '选择外观或楼层查看预览。';
  const source = copy ? building : materialize(existing('A')!);
  building = materialize(source);
  let n = 1;
  while (existing('N' + n) || drafts.has('N' + n)) n++;
  building.id = 'N' + n;
  building.name = source.name + '（新楼）';
  if (!copy) {
    delete building.imports;
    building.kind = 'office';
    building.desc = '办公楼';
    building.w = 44;
    building.d = 24;
    building.floors = 3;
    building.programs = [0, 1, 1].map((i) => structuredClone(FLOOR_PROGRAMS.A[i]));
  }
  outer: for (let z = -72; z <= 72; z += 8)
    for (let x = -96; x <= 96; x += 8) {
      if (
        Math.abs(x) + building.w / 2 <= 120 &&
        Math.abs(z) + building.d / 2 <= 90 &&
        CAMPUS.buildings.every(
          (b) =>
            Math.abs(x - b.x) >= (b.w + building.w) / 2 + 2 ||
            Math.abs(z - b.z) >= (b.d + building.d) / 2 + 2,
        )
      ) {
        building.x = x;
        building.z = z;
        break outer;
      }
    }
  draft = undefined;
  floor = 0;
  editingNew = true;
  dirty = true;
  render();
  changed();
}
function guardSwitch() {
  return !dirty || window.confirm('离开当前未保存的修改？');
}
function checkForm() {
  const issue = modelError(building.imports, building);
  if (issue) throw new Error(issue);
  if (!form.reportValidity()) throw new Error('请检查楼栋参数');
  if (editingNew && (existing(building.id) || drafts.has(building.id))) throw new Error('楼栋编号已使用');
  if (
    building.programs.some(
      (p) => !p.title.trim() || [...p.north, ...p.south, p.anchor].some((r) => r && !r.title.trim()),
    )
  )
    throw new Error('请补全楼层及房间名称');
  if (Math.abs(building.x) + building.w / 2 > 120 || Math.abs(building.z) + building.d / 2 > 90)
    throw new Error('楼栋超出园区边界');
  const conflict = CAMPUS.buildings.find(
    (b) =>
      b.id !== building.id &&
      Math.abs(b.x - building.x) < (b.w + building.w) / 2 &&
      Math.abs(b.z - building.z) < (b.d + building.d) / 2,
  );
  if (conflict) throw new Error('楼栋与 ' + conflict.name + ' 重叠');
}
async function work(action: () => Promise<void>) {
  if (locked) return;
  locked = true;
  el('editor').inert = true;
  try {
    await action();
  } catch (e) {
    message((e as Error).message);
  } finally {
    locked = false;
    el('editor').inert = false;
  }
}
async function drawPreview(level?: number) {
  const { previewRenderer } = await import('./preview');
  draw3d ??= previewRenderer(el<HTMLCanvasElement>('preview'));
  el('preview').hidden = false;
  draw3d(building, level);
  const model = building.imports?.find(m => m.floor === (level ?? null));
  el('preview-caption').textContent = building.name + ' · ' +
    (level === undefined ? '建筑外观' : (level + 1) + 'F 楼层剖面') +
    (model ? ' · ' + model.fileName : '');
}
async function preview(interior: boolean) {
  await work(async () => {
    checkForm();
    await drawPreview(interior ? floor : undefined);
    message('预览已更新 · ' + (interior ? floor + 1 + 'F' : building.name));
  });
}
for (const [k, label] of fields) {
  const field = document.createElement('label');
  field.textContent = label;
  const i = document.createElement('input');
  i.name = k;
  i.required = true;
  const ranges = { x: [-120, 120], z: [-90, 90], w: [30, 80], d: [18, 56], floors: [1, 24], floorH: [3, 7] };
  if (k === 'id' || k === 'name' || k === 'desc') {
    i.maxLength = k === 'id' ? 8 : k === 'name' ? 64 : 128;
    if (k === 'id') i.pattern = '[A-Z][A-Z0-9]{0,7}';
    i.oninput = () => {
      building[k] = i.value;
      changed();
      refreshMap();
    };
  } else {
    i.type = 'number';
    i.min = String(ranges[k][0]);
    i.max = String(ranges[k][1]);
    i.step = k === 'floors' ? '1' : 'any';
    i.oninput = () => {
      changed();
      if (!i.validity.valid) return;
      building[k] = i.valueAsNumber;
      if (k === 'floors') {
        while (building.programs.length < building.floors)
          building.programs.push(structuredClone(building.programs.at(-1)!));
        building.programs.length = building.floors;
        floor = Math.min(floor, building.floors - 1);
        renderFloor();
      }
      refreshMap();
    };
  }
  field.append(i);
  form.querySelector('.fields')!.append(field);
}
form.onsubmit = (e) => e.preventDefault();
select('template').replaceChildren(...templates.map((t) => option(t.id, t.p.title)));
select('building').onchange = () => {
  if (guardSwitch()) choose(select('building').value);
  else select('building').value = building.id;
};
select('floor').onchange = () => {
  floor = Number(select('floor').value);
  renderFloor();
};
el<HTMLInputElement>('title').oninput = (e) => {
  building.programs[floor].title = (e.target as HTMLInputElement).value;
  changed();
};
button('copy').onclick = () => {
  if (guardSwitch()) newBuilding(true);
};
button('new').onclick = () => {
  if (guardSwitch()) newBuilding(false);
};
button('apply').onclick = () => {
  building.programs[floor] = structuredClone(templates.find((t) => t.id === select('template').value)!.p);
  changed();
  renderFloor();
};
button('repeat').onclick = () => {
  for (let i = floor + 1; i < building.floors; i++)
    building.programs[i] = structuredClone(building.programs[floor]);
  changed();
  renderFloor();
};
const map = document.querySelector<SVGSVGElement>('#map')!;
map.onclick = (e) => {
  const p = new DOMPoint(e.clientX, e.clientY).matrixTransform(map.getScreenCTM()!.inverse());
  building.x = Math.round(p.x);
  building.z = Math.round(p.y);
  render();
  changed();
};
button('outside').onclick = () => void preview(false);
button('inside').onclick = () => void preview(true);
button('save').onclick = () =>
  void work(async () => {
    checkForm();
    const { generateCatalog } = await import('./preview');
    const assets = await generateCatalog(building, (n) =>
      message('正在生成设备目录 · ' + n + '/' + building.floors + ' 层'),
    );
    draft = await operationsRequest<Draft>('space/draft', undefined, 'POST', {
      id: building.id,
      base: draft?.base ?? publishedBuildings.get(building.id)?.revision ?? 0,
      token: draft?.token ?? null,
      building,
      assets,
    });
    drafts.set(building.id, draft);
    editingNew = false;
    dirty = false;
    render();
    message('草稿已保存。');
  });
button('publish').onclick = () =>
  void work(async () => {
    if (!draft || dirty) return;
    const moves = draft.impacts.map((a, i) => ({
      id: a.id,
      revision: a.revision,
      target: el('impact').querySelectorAll('select')[i].value,
    }));
    if (moves.some((m) => !m.target)) throw new Error('请逐项选择受影响实物的目标');
    await operationsRequest('space/publish', undefined, 'POST', {
      id: building.id,
      token: draft.token,
      base: draft.base,
      moves,
    });
    location.replace('./space-admin.html?published=' + encodeURIComponent(building.id));
  });
async function start() {
  const access = el('access');
  try {
    const state = await operationsRequest<{ drafts: Draft[]; history: History[] }>('space/manage');
    await loadPublishedBuildings();
    for (const d of state.drafts) drafts.set(d.building.id, d);
    el('history').innerHTML =
      state.history
        .map(
          (v) =>
            `<li>${h(v.building)} · v${v.revision} · ${h(v.actor)} · ${h(new Date(v.at).toLocaleString())}</li>`,
        )
        .join('') || '<li>暂无发布记录</li>';
    access.replaceChildren();
    el('editor').hidden = false;
    const id = new URL(location.href).searchParams.get('published');
    choose(id && existing(id) ? id : 'A');
    if (id && existing(id)) message('楼栋已发布。返回园区可查看最新版本。');
    if (!id) void preview(false);
  } catch (e) {
    access.innerHTML =
      '<p role="status"></p><form><label>管理员账号<input required autocomplete="username" name="name"></label><label>密码<input required type="password" autocomplete="current-password" name="password"></label><button>登录空间管理</button></form>';
    access.querySelector('p')!.textContent = (e as Error).message;
    const login = access.querySelector('form')!;
    login.onsubmit = async (ev) => {
      ev.preventDefault();
      try {
        await operationsRequest(
          'work-orders/session',
          undefined,
          'POST',
          Object.fromEntries(new FormData(login)),
        );
        await start();
      } catch (error) {
        access.querySelector('p')!.textContent = (error as Error).message;
      }
    };
  }
}
void start();
