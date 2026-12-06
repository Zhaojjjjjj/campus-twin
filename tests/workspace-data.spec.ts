import { test, expect, type Page } from '@playwright/test';
import type { AssetInfo } from '../src/data/types';
import type { SpatialAsset, SpatialCatalog } from '../src/navigation';

// Blank, isolated headless contexts load only the data module under test.
async function fixture(page: Page, module: 'search' | 'bookmarks') {
  await page.route('**/__workspace-data-fixture', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><html lang="zh-CN"><body>workspace data fixture</body></html>'
  }));
  await page.goto('/__workspace-data-fixture');
  const loaded = await page.evaluate(async module => {
    const api = await import(`/src/data/${module}.ts`).catch(() => null);
    const assets: AssetInfo[] = [
      { id: 'B-F1-C01', type: 'cctv', name: '入口摄像头', buildingId: 'B', buildingName: '研发B座', floorIdx: 0, roomId: 'B-R101', roomName: '北厅', meta: {} },
      { id: 'A-F2-S01', type: 'smokeDetector', name: '北厅烟感', buildingId: 'A', buildingName: '创智A座', floorIdx: 1, roomId: 'A-R201', roomName: '北厅', meta: {} },
      { id: 'A-F1-L01', type: 'light', name: 'Ａtrium Light', buildingId: 'A', buildingName: '创智Ａ座', floorIdx: 0, roomId: 'Ａ－Ｒ１０１', roomName: '南翼会议室', meta: {} },
      { id: 'A-F1-L02', type: 'light', name: '走廊灯', buildingId: 'A', buildingName: '创智A座', floorIdx: 0, meta: {} },
      { id: 'A-F1-D01', type: 'desk', name: '共享工位', buildingId: 'A', buildingName: '创智A座', floorIdx: 0, roomId: 'A-R101', roomName: '南翼会议室', meta: {} }
    ];
    const catalog: SpatialCatalog = {
      buildings: [{ id: 'A', floors: 8 }, { id: 'B', floors: 4 }],
      assets: new Map<string, SpatialAsset>([
        ...assets.map(asset => [asset.id, asset] as const),
        ['A-EL1', { id: 'A-EL1', type: 'elevator', buildingId: 'A', floorIdx: 0 }]
      ]),
      hasRoom: (buildingId: string, floorIdx: number, id: string) => id === `${buildingId}-R${floorIdx + 1}01`,
      elevatorFloor: () => 3
    };
    const view = (overrides: Record<string, unknown> = {}) => ({
      version: 1, level: 'floor', buildingId: 'A', floorIdx: 0,
      target: { kind: 'asset', id: 'A-F1-L01' }, view: 'perspective', exploded: false, timeMinutes: 600,
      ...overrides
    });
    (window as any).__workspaceData = { ...api, assets, catalog, view };
    return typeof api?.[module === 'search' ? 'AssetSearch' : 'ViewBookmarks'];
  }, module);
  expect(loaded, `${module} data API is available`).toBe('function');
}

test('search NFKC-normalizes case and whitespace, matching every token across static fields', async ({ page }) => {
  await fixture(page, 'search');
  const result = await page.evaluate(() => {
    const { AssetSearch, assets } = (window as any).__workspaceData;
    const index = new AssetSearch(assets);
    const getState = () => undefined;
    return {
      allFields: index.query('  ａ－ｆ１－ｌ０１\tａｔｒｉｕｍ　照明灯 创智ａ座 ａ－ｒ１０１ 南翼  ', {}, getState),
      noMatch: index.query('atrium 北厅', {}, getState),
      literal: index.query('.*', {}, getState),
      roomName: index.query('会议室', {}, getState).items.map((asset: any) => asset.id),
      typeName: index.query('烟感探测器', {}, getState).items.map((asset: any) => asset.id)
    };
  });
  expect(result.allFields).toMatchObject({ total: 1, page: 0, pages: 1 });
  expect(result.allFields.items.map((asset: any) => asset.id)).toEqual(['A-F1-L01']);
  expect(result.noMatch).toEqual({ items: [], total: 0, page: 0, pages: 0 });
  expect(result.literal.total).toBe(0);
  expect(result.roomName).toEqual(['A-F1-D01', 'A-F1-L01']);
  expect(result.typeName).toEqual(['A-F2-S01']);
});

test('search combines static filters with live status without copying state', async ({ page }) => {
  await fixture(page, 'search');
  const result = await page.evaluate(() => {
    const { AssetSearch, assets } = (window as any).__workspaceData;
    const index = new AssetSearch(assets.values());
    const states = new Map<string, any>([
      ['A-F1-L01', { status: 'online' }], ['A-F1-L02', { status: 'offline' }],
      ['A-F1-D01', { status: 'unknown' }], ['B-F1-C01', { status: 'online' }]
    ]);
    const reads: string[] = [];
    const getState = (id: string) => { reads.push(id); return states.get(id); };
    const filters = { buildingId: 'A', floorIdx: 0, type: 'light', status: 'online' };
    const initial = index.query('', filters, getState);
    const identity = initial.items[0] === assets.find((asset: any) => asset.id === 'A-F1-L01');
    const initialReads = reads.splice(0);
    states.set('A-F1-L01', { status: 'warning', metrics: { 温度: 28 } });
    const after = index.query('', filters, getState);
    const warning = index.query('', { ...filters, status: 'warning' }, getState);
    const unknown = index.query('', { status: 'unknown' }, getState);
    const staticOnly = index.query('', { buildingId: 'A', floorIdx: 0, type: 'light' }, () => { throw new Error('static searches must not read telemetry'); });
    const noMatch = index.query('missing', { status: 'online' }, () => { throw new Error('nonmatching text must not read telemetry'); });
    return { initial, identity, initialReads, after, warning, unknown, staticOnly, noMatch };
  });
  expect(result.initial.items.map((asset: any) => asset.id)).toEqual(['A-F1-L01']);
  expect(result.identity).toBe(true);
  expect(result.initialReads).toEqual(['A-F1-L01', 'A-F1-L02']);
  expect(result.after.total).toBe(0);
  expect(result.warning.items.map((asset: any) => asset.id)).toEqual(['A-F1-L01']);
  expect(result.unknown.items.map((asset: any) => asset.id)).toEqual(['A-F1-D01', 'A-F2-S01']);
  expect(result.staticOnly.items.map((asset: any) => asset.id)).toEqual(['A-F1-L01', 'A-F1-L02']);
  expect(result.noMatch.total).toBe(0);
});

test('search caps pages at 50 with deterministic ID ordering and bounded page indices', async ({ page }) => {
  await fixture(page, 'search');
  const result = await page.evaluate(() => {
    const { AssetSearch, assets } = (window as any).__workspaceData;
    const many = Array.from({ length: 123 }, (_, i) => ({ ...assets[0], id: `item-${String(122 - i).padStart(3, '0')}` }));
    const index = new AssetSearch((function* () { yield* many; })());
    const search = (page?: number) => index.query('', {}, () => undefined, page);
    const first = search(), second = search(1), last = search(2);
    const summarize = (page: any) => ({ ...page, items: page.items.map((asset: any) => asset.id) });
    return {
      first: summarize(first), second: summarize(second), last: summarize(last),
      high: summarize(search(999)), negative: summarize(search(-3)), fractional: summarize(search(1.9)),
      nan: summarize(search(NaN)), infinite: summarize(search(Infinity)),
      stable: new AssetSearch(many.slice().reverse()).query('', {}, () => undefined, 1).items.map((asset: any) => asset.id),
      empty: index.query('not found', {}, () => undefined, 999),
      identity: first.items[0] === many.at(-1)
    };
  });
  expect(result.first).toMatchObject({ total: 123, page: 0, pages: 3 });
  expect(result.first.items).toHaveLength(50);
  expect(result.first.items[0]).toBe('item-000');
  expect(result.first.items.at(-1)).toBe('item-049');
  expect(result.second.items).toHaveLength(50);
  expect(result.second.items[0]).toBe('item-050');
  expect(result.last).toMatchObject({ total: 123, page: 2, pages: 3 });
  expect(result.last.items).toHaveLength(23);
  expect(result.high).toEqual(result.last);
  expect(result.negative).toEqual(result.first);
  expect(result.fractional).toEqual(result.second);
  expect(result.nan).toEqual(result.first);
  expect(result.infinite).toEqual(result.first);
  expect(result.stable).toEqual(result.second.items);
  expect(result.empty).toEqual({ items: [], total: 0, page: 0, pages: 0 });
  expect(result.identity).toBe(true);
});

test('search builds static strings only once while returning registered asset references', async ({ page }) => {
  await fixture(page, 'search');
  const result = await page.evaluate(() => {
    const { AssetSearch, assets } = (window as any).__workspaceData;
    const asset = { ...assets[2] };
    let reads = 0;
    Object.defineProperty(asset, 'name', { get() { reads++; return '原始名称'; } });
    const index = new AssetSearch([asset]);
    const first = index.query('原始名称', {}, () => undefined);
    const second = index.query('原始名称', {}, () => undefined);
    return { reads, same: first.items[0] === asset && second.items[0] === asset };
  });
  expect(result).toEqual({ reads: 1, same: true });
});

test('bookmarks persist only canonical semantic views and deduplicate before reload', async ({ page }) => {
  await fixture(page, 'bookmarks');
  const result = await page.evaluate(() => {
    const { ViewBookmarks, BOOKMARK_STORAGE_KEY, MAX_BOOKMARKS, catalog, view } = (window as any).__workspaceData;
    localStorage.setItem('unrelated-setting', 'keep');
    const bookmarks = new ViewBookmarks(catalog);
    const first = bookmarks.add(view({
      buildingId: 'B', floorIdx: 1, timeMinutes: 1440,
      state: { status: 'alarm', metrics: { 温度: 40 } }, camera: { x: 20 }, sourceTs: 99
    }), '  南翼灯光  ');
    const duplicate = bookmarks.add(view({ timeMinutes: 1440 }), '同一视图');
    const distinct = bookmarks.add(view({ view: 'top', timeMinutes: 1440 }), '俯视');
    const serialized = localStorage.getItem(BOOKMARK_STORAGE_KEY);
    const restored = new ViewBookmarks(catalog);
    return {
      key: BOOKMARK_STORAGE_KEY, max: MAX_BOOKMARKS, first, duplicate, distinct,
      mode: bookmarks.mode, notice: bookmarks.notice, items: bookmarks.items,
      serialized, restored: restored.items, restoredMode: restored.mode,
      unrelated: localStorage.getItem('unrelated-setting')
    };
  });
  expect(result.key).toBe('campus-twin:bookmarks:v1');
  expect(result.max).toBe(50);
  expect(result.first).toMatchObject({ ok: true, id: expect.any(String) });
  expect(result.duplicate).toMatchObject({ ok: false, reason: expect.any(String) });
  expect(result.distinct.ok).toBe(true);
  expect(result.mode).toBe('persistent');
  expect(typeof result.notice).toBe('string');
  expect(result.items).toHaveLength(2);
  expect(result.items[0]).toEqual({
    id: result.first.id, name: '南翼灯光', view: {
      version: 1, level: 'floor', buildingId: 'A', floorIdx: 0,
      target: { kind: 'asset', id: 'A-F1-L01' }, view: 'perspective', exploded: false, timeMinutes: 1440
    }
  });
  expect(JSON.parse(result.serialized!)).toEqual({ version: 1, items: result.items });
  expect(result.serialized).not.toContain('metrics');
  expect(result.serialized).not.toContain('camera');
  expect(result.serialized).not.toContain('sourceTs');
  expect(result.restored).toEqual(result.items);
  expect(result.restoredMode).toBe('persistent');
  expect(result.unrelated).toBe('keep');
});

test('bookmarks remove by id, notify only changes, and unsubscribe idempotently', async ({ page }) => {
  await fixture(page, 'bookmarks');
  const result = await page.evaluate(() => {
    const { ViewBookmarks, BOOKMARK_STORAGE_KEY, catalog, view } = (window as any).__workspaceData;
    let raw: string | null = null;
    const keys: string[] = [];
    const storage = {
      getItem(key: string) { keys.push(key); return raw; },
      setItem(key: string, value: string) { keys.push(key); raw = value; }
    };
    let gets = 0;
    const bookmarks = new ViewBookmarks(catalog, () => { gets++; return storage; });
    const changes: string[][] = [];
    const off = bookmarks.onChange(() => changes.push(bookmarks.items.map((item: any) => item.name)));
    const first = bookmarks.add(view(), '一');
    const second = bookmarks.add(view({ view: 'top' }), '二');
    bookmarks.add(view(), '重复');
    const missing = bookmarks.remove('missing');
    const removed = bookmarks.remove(first.id);
    const repeated = bookmarks.remove(first.id);
    off(); off();
    bookmarks.remove(second.id);
    return { changes, missing, removed, repeated, items: bookmarks.items, raw, keys, key: BOOKMARK_STORAGE_KEY, gets };
  });
  expect(result.changes).toEqual([['一'], ['一', '二'], ['二']]);
  expect(result.missing).toBe(false);
  expect(result.removed).toBe(true);
  expect(result.repeated).toBe(false);
  expect(result.items).toEqual([]);
  expect(JSON.parse(result.raw!)).toEqual({ version: 1, items: [] });
  expect(result.keys.every((key: string) => key === result.key)).toBe(true);
  expect(result.gets).toBe(1);
});

for (const failure of ['getter', 'getItem', 'setItem', 'stringify', 'unavailable']) {
  test(`bookmarks retain page-only operations when ${failure} storage access fails`, async ({ page }) => {
    await fixture(page, 'bookmarks');
    const result = await page.evaluate(failure => {
      const { ViewBookmarks, catalog, view } = (window as any).__workspaceData;
      let writes = 0;
      const storage = {
        getItem() { if (failure === 'getItem') throw new Error('read denied'); return null; },
        setItem() { writes++; if (failure === 'setItem') throw new Error('write denied'); }
      };
      const stringify = JSON.stringify;
      try {
        const source = failure === 'getter' ? () => { throw new Error('storage getter denied'); }
          : failure === 'unavailable' ? () => undefined : storage;
        const bookmarks = new ViewBookmarks(catalog, source);
        if (failure === 'stringify') JSON.stringify = () => { throw new Error('serialization denied'); };
        let changes = 0;
        bookmarks.onChange(() => changes++);
        const first = bookmarks.add(view(), '本页收藏');
        JSON.stringify = stringify;
        const second = bookmarks.add(view({ view: 'top' }), '本页俯视');
        const removed = bookmarks.remove(first.id);
        return { threw: false, first, second, removed, mode: bookmarks.mode, notice: bookmarks.notice, items: bookmarks.items, writes, changes };
      } catch {
        return { threw: true };
      } finally {
        JSON.stringify = stringify;
      }
    }, failure);
    expect(result.threw).toBe(false);
    expect(result.mode).toBe('memory');
    expect(result.notice).toContain('仅本页');
    expect(result.notice!.length).toBeLessThanOrEqual(240);
    expect(result.first?.ok).toBe(true);
    expect(result.second?.ok).toBe(true);
    expect(result.removed).toBe(true);
    expect(result.items?.map((item: any) => item.name)).toEqual(['本页俯视']);
    expect(result.writes).toBe(failure === 'setItem' ? 1 : 0);
    expect(result.changes).toBe(3);
  });
}

test('bookmarks quarantine malformed or unknown storage without writing over the raw payload', async ({ page }) => {
  await fixture(page, 'bookmarks');
  const result = await page.evaluate(() => {
    const { ViewBookmarks, catalog, view } = (window as any).__workspaceData;
    const good = { id: 'keep', name: '有效收藏', view: view() };
    const cases = [
      { raw: '{invalid json', expected: 0 },
      { raw: 'null', expected: 0 },
      { raw: '[]', expected: 0 },
      { raw: JSON.stringify({ version: 1, items: 'wrong' }), expected: 0 },
      { raw: JSON.stringify({ version: 9, items: [good] }), expected: 1 },
      { raw: JSON.stringify({ items: [good] }), expected: 1 },
      { raw: JSON.stringify({ version: 1, items: [good, null, { id: 'future', name: '未来版本', view: view({ version: 2 }) }] }), expected: 1 }
    ];
    return cases.map(({ raw: original, expected }) => {
      let raw = original, writes = 0;
      try {
        const bookmarks = new ViewBookmarks(catalog, {
          getItem() { return raw; }, setItem(_key: string, value: string) { writes++; raw = value; }
        });
        let changes = 0;
        bookmarks.onChange(() => changes++);
        const added = bookmarks.add(view({ view: 'top' }), '不允许覆盖');
        const removed = bookmarks.remove('keep');
        return { threw: false, mode: bookmarks.mode, notice: bookmarks.notice, names: bookmarks.items.map((item: any) => item.name), added, removed, writes, unchanged: raw === original, expected, changes };
      } catch {
        return { threw: true, expected };
      }
    });
  });
  for (const item of result) {
    expect(item.threw).toBe(false);
    expect(item.mode).toBe('quarantined');
    expect(item.notice).toContain('只读');
    expect(item.notice!.length).toBeLessThanOrEqual(240);
    expect(item.names).toEqual(item.expected === 1 ? ['有效收藏'] : []);
    expect(item.added).toMatchObject({ ok: false, reason: expect.any(String) });
    expect(item.removed).toBe(false);
    expect(item.writes).toBe(0);
    expect(item.unchanged).toBe(true);
    expect(item.changes).toBe(0);
  }
});

test('bookmarks reject the 51st view without eviction or a storage write', async ({ page }) => {
  await fixture(page, 'bookmarks');
  const result = await page.evaluate(() => {
    const { ViewBookmarks, MAX_BOOKMARKS, catalog, view } = (window as any).__workspaceData;
    let raw: string | null = null, writes = 0;
    const storage = { getItem() { return raw; }, setItem(_key: string, value: string) { writes++; raw = value; } };
    const bookmarks = new ViewBookmarks(catalog, storage);
    const additions = Array.from({ length: MAX_BOOKMARKS }, (_, i) => bookmarks.add(view({ timeMinutes: i }), `收藏${i}`));
    const before = raw;
    const refused = bookmarks.add(view({ timeMinutes: 999 }), '超额收藏');
    const full = { count: bookmarks.items.length, names: bookmarks.items.map((item: any) => item.name), writes, unchanged: before === raw };
    const removed = bookmarks.remove(additions[0].id);
    const afterRemoval = bookmarks.add(view({ timeMinutes: 999 }), '新收藏');
    const restored = new ViewBookmarks(catalog, storage);
    return { additions, refused, full, removed, afterRemoval, restored: restored.items };
  });
  expect(result.additions.every((item: any) => item.ok)).toBe(true);
  expect(result.refused).toMatchObject({ ok: false, reason: expect.stringContaining('50') });
  expect(result.full).toEqual({ count: 50, names: Array.from({ length: 50 }, (_, i) => `收藏${i}`), writes: 50, unchanged: true });
  expect(result.removed).toBe(true);
  expect(result.afterRemoval.ok).toBe(true);
  expect(result.restored).toHaveLength(50);
  expect(result.restored[0].name).toBe('收藏1');
  expect(result.restored.at(-1)?.name).toBe('新收藏');
});

test('bookmarks reject malformed view and name input instead of persisting fallback views', async ({ page }) => {
  await fixture(page, 'bookmarks');
  const result = await page.evaluate(() => {
    const { ViewBookmarks, catalog, view } = (window as any).__workspaceData;
    let writes = 0;
    const bookmarks = new ViewBookmarks(catalog, { getItem() { return null; }, setItem() { writes++; } });
    const inputs = [
      null, {}, view({ version: 2 }), view({ version: undefined }), view({ level: 'room' }),
      view({ view: 'side' }), view({ exploded: 'false' }), view({ timeMinutes: Infinity }),
      view({ timeMinutes: -1 }), view({ timeMinutes: 1441 }), view({ timeMinutes: '600' }),
      view({ floorIdx: NaN }), view({ floorIdx: 99 }), view({ floorIdx: -1 }),
      view({ buildingId: 'unknown' }), view({ buildingId: 'x'.repeat(200) }),
      view({ target: { kind: 'asset', id: 'missing' } }), view({ target: { kind: 'asset', id: 'x'.repeat(200) } }),
      view({ target: { kind: 'room', id: 'missing' } }), view({ target: { kind: 'unknown', id: 'A-F1-L01' } }),
      view({ target: null }), view({ target: { kind: 'asset', id: 'A-F1-L01' + String.fromCharCode(0) + '' } })
    ];
    const views = inputs.map(input => {
      try { return bookmarks.add(input, '无效视图'); }
      catch { return { threw: true }; }
    });
    const names = [null, 4, '', '   ', 'x'.repeat(400), '坏' + String.fromCharCode(0) + '名称'].map(name => {
      try { return bookmarks.add(view(), name); }
      catch { return { threw: true }; }
    });
    return { views, names, count: bookmarks.items.length, writes, mode: bookmarks.mode };
  });
  for (const item of [...result.views, ...result.names]) {
    expect(item).toMatchObject({ ok: false, reason: expect.any(String) });
    expect(item.reason!.length).toBeLessThanOrEqual(240);
  }
  expect(result.count).toBe(0);
  expect(result.writes).toBe(0);
  expect(result.mode).toBe('persistent');
});

test('bookmarks quarantine invalid or duplicate stored items while retaining valid views', async ({ page }) => {
  await fixture(page, 'bookmarks');
  const result = await page.evaluate(() => {
    const { ViewBookmarks, catalog, view } = (window as any).__workspaceData;
    const good = { id: 'valid', name: '有效收藏', view: view() };
    const payload = { version: 1, items: [
      good,
      { ...good, id: '' }, { ...good, id: 'long'.repeat(60) }, { ...good, id: 'invalid' + String.fromCharCode(0) + 'id' },
      { ...good, id: 'blank-name', name: '   ' }, { ...good, id: 'long-name', name: 'x'.repeat(400) },
      { ...good, id: 'bad-name', name: '坏' + String.fromCharCode(0) + '名称' },
      { ...good, id: 'future', view: view({ version: 2 }) },
      { ...good, id: 'bad-time', view: view({ timeMinutes: 'bad' }) },
      { ...good, id: 'bad-target', view: view({ target: { kind: 'asset', id: 'missing' } }) },
      { ...good, name: '重复ID', view: view({ view: 'top' }) },
      { ...good, id: 'same-view', name: '重复语义' },
      { id: 'second', name: '另一有效收藏', view: view({ view: 'top' }) }
    ] };
    const original = JSON.stringify(payload);
    let raw = original, writes = 0;
    try {
      const bookmarks = new ViewBookmarks(catalog, { getItem() { return raw; }, setItem(_key: string, value: string) { writes++; raw = value; } });
      return { threw: false, items: bookmarks.items, mode: bookmarks.mode, notice: bookmarks.notice, writes, unchanged: raw === original };
    } catch { return { threw: true }; }
  });
  expect(result.threw).toBe(false);
  expect(result.mode).toBe('quarantined');
  expect(result.notice).toContain('只读');
  expect(result.items?.map((item: any) => item.id)).toEqual(['valid', 'second']);
  expect(result.writes).toBe(0);
  expect(result.unchanged).toBe(true);
});

test('bookmarks bound raw payload parsing and stored arrays without deleting overflow', async ({ page }) => {
  await fixture(page, 'bookmarks');
  const result = await page.evaluate(() => {
    const { ViewBookmarks, catalog, view } = (window as any).__workspaceData;
    const huge = 'x'.repeat(1_000_000);
    const parse = JSON.parse;
    let parses = 0;
    JSON.parse = (...args: Parameters<typeof JSON.parse>) => { parses++; return parse(...args); };
    let large: any;
    try {
      const bookmarks = new ViewBookmarks(catalog, { getItem() { return huge; }, setItem() { throw new Error('quarantined storage must not be written'); } });
      large = { mode: bookmarks.mode, count: bookmarks.items.length, notice: bookmarks.notice, parses };
    } catch { large = { threw: true, parses }; }
    finally { JSON.parse = parse; }
    const original = JSON.stringify({ version: 1, items: Array.from({ length: 51 }, (_, i) => ({ id: `stored-${i}`, name: `收藏${i}`, view: view({ timeMinutes: i }) })) });
    let raw = original, writes = 0;
    const bookmarks = new ViewBookmarks(catalog, { getItem() { return raw; }, setItem(_key: string, value: string) { raw = value; writes++; } });
    bookmarks.add(view({ timeMinutes: 999 }), '不覆盖');
    bookmarks.remove('stored-0');
    return { large, overflow: { mode: bookmarks.mode, count: bookmarks.items.length, first: bookmarks.items[0]?.id, notice: bookmarks.notice, writes, unchanged: raw === original } };
  });
  expect(result.large).toMatchObject({ mode: 'quarantined', count: 0, parses: 0 });
  expect(result.large.notice).toContain('只读');
  expect(result.overflow).toMatchObject({ mode: 'quarantined', count: 50, first: 'stored-0', writes: 0, unchanged: true });
  expect(result.overflow.notice).toContain('50');
});

test('bookmarks expose immutable snapshots and retain markup names as inert text', async ({ page }) => {
  await fixture(page, 'bookmarks');
  const result = await page.evaluate(() => {
    const { ViewBookmarks, catalog, view } = (window as any).__workspaceData;
    const bookmarks = new ViewBookmarks(catalog, () => undefined);
    const name = '<img src=x onerror="window.__bookmarkExecuted=true">';
    bookmarks.add(view(), name);
    const snapshot = bookmarks.items;
    for (const mutate of [
      () => snapshot.push({}), () => snapshot[0].name = 'mutated',
      () => snapshot[0].view.timeMinutes = 20, () => snapshot[0].view.target.id = 'mutated'
    ]) { try { mutate(); } catch { /* Immutable data may throw in module strict mode. */ } }
    let secondError = false;
    try { bookmarks.add(view({ view: 'top' }), '俯视'); } catch { secondError = true; }
    return {
      secondError, snapshotLength: snapshot.length, currentLength: bookmarks.items.length,
      item: snapshot[0], frozen: [snapshot, snapshot[0], snapshot[0].view, snapshot[0].view.target].every(Object.isFrozen),
      executed: (window as any).__bookmarkExecuted === true, imgCount: document.querySelectorAll('img').length
    };
  });
  expect(result.secondError).toBe(false);
  expect(result.snapshotLength).toBe(1);
  expect(result.currentLength).toBe(2);
  expect(result.item.name).toBe('<img src=x onerror="window.__bookmarkExecuted=true">');
  expect(result.item.view.timeMinutes).toBe(600);
  expect(result.item.view.target.id).toBe('A-F1-L01');
  expect(result.frozen).toBe(true);
  expect(result.executed).toBe(false);
  expect(result.imgCount).toBe(0);
});
