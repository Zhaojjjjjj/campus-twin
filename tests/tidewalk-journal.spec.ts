import { expect, test, type Page } from '@playwright/test';

const legacyKey = 'tidewalk:logs:v1';
const recordPrefix = 'tidewalk:logs:v2:';
const record = (id: string, distance = 1.2, place = '海岸小路', date = '2026-09-10T09:00:00.000Z') => ({
  id, distance, place, date, tide: 0.12,
});

async function modulePage(page: Page) {
  // Exercise the real journal without constructing a second instance of the app.
  await page.route(/\/tidewalk\/app\.js(?:\?.*)?$/, route => route.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.goto('/tidewalk/');
}

async function createJournal(page: Page) {
  await page.evaluate(async () => {
    const path = '/tidewalk/journal.js';
    const { createJournal } = await import(path);
    (window as any).journal = createJournal(['灯塔回环步道']);
  });
}

async function add(page: Page, place: string, distance = 1.2) {
  return page.evaluate(({ place, distance }) => (window as any).journal.add({ place, distance, tide: null }), { place, distance });
}

async function submit(page: Page, place: string, distance: number) {
  await page.evaluate(({ place, distance }) => {
    document.querySelector<HTMLButtonElement>('[data-action="open-log"]')!.click();
    const form = document.querySelector<HTMLFormElement>('[data-log-form]')!;
    (form.elements.namedItem('place') as HTMLInputElement).value = place;
    (form.elements.namedItem('distance') as HTMLInputElement).value = String(distance);
    form.requestSubmit();
  }, { place, distance });
}

test.describe('Tidewalk journal persistence and diagnostics', () => {
  for (const raw of ['{broken legacy bytes', '{"version":9,"records":[]}']) {
    test(`corrupt legacy data stays byte-for-byte intact and has a TDZ-safe visible diagnosis: ${raw}`, async ({ page }) => {
      const errors: string[] = [];
      const diagnostics: string[] = [];
      page.on('pageerror', error => errors.push(error.message));
      page.on('console', message => { if (['warning', 'error'].includes(message.type())) diagnostics.push(message.text()); });
      await page.addInitScript(({ key, raw }) => { localStorage.setItem(key, raw); }, { key: legacyKey, raw });
      await page.goto('/tidewalk/');
      await expect(page.locator('.toast')).toBeVisible();
      await expect(page.locator('.toast')).toContainText(/损坏|格式|无法读取/);
      expect(diagnostics.some(message => message.includes(legacyKey))).toBe(true);
      await submit(page, '新的一段海岸', 2.4);
      expect(await page.evaluate(key => localStorage.getItem(key), legacyKey)).toBe(raw);
      await expect(page.locator('[data-user-log]')).toHaveCount(1);
      await expect(page.locator('[data-testid="distance-total"]')).toHaveText('188.4');
      expect(errors).toEqual([]);
    });
  }

  test('one malformed v2 entry is isolated without hiding good entries or changing its bytes', async ({ page }) => {
    const good = record('good');
    const mismatch = record('different-id', 50);
    await page.addInitScript(({ good, mismatch, prefix }) => {
      localStorage.setItem(prefix + good.id, JSON.stringify(good));
      localStorage.setItem(prefix + 'bad', 'not-json');
      localStorage.setItem(prefix + 'wrong-key', JSON.stringify(mismatch));
    }, { good, mismatch, prefix: recordPrefix });
    const diagnostics: string[] = [];
    page.on('console', message => { if (['warning', 'error'].includes(message.type())) diagnostics.push(message.text()); });
    await page.goto('/tidewalk/');
    await expect(page.locator('[data-user-log]')).toHaveCount(1);
    await expect(page.locator('[data-user-log="good"]')).toContainText('1.2 公里');
    await expect(page.locator('[data-testid="distance-total"]')).toHaveText('187.2');
    await expect(page.locator('.toast')).toContainText(/损坏|格式/);
    expect(await page.evaluate(prefix => localStorage.getItem(prefix + 'bad'), recordPrefix)).toBe('not-json');
    expect(diagnostics.some(message => message.includes(recordPrefix + 'bad'))).toBe(true);
  });

  test('an inaccessible storage getter reports the problem but leaves synchronous in-page recording usable', async ({ page }) => {
    const errors: string[] = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(() => {
      Object.defineProperty(window, 'localStorage', { configurable: true, get() { throw new DOMException('blocked storage getter', 'SecurityError'); } });
    });
    await page.goto('/tidewalk/');
    await expect(page.locator('.toast')).toContainText(/无法读取|不可用/);
    await submit(page, '仅存在本页', 1.1);
    await expect(page.locator('[data-user-log]')).toHaveCount(1);
    await expect(page.locator('[data-testid="distance-total"]')).toHaveText('187.1');
    await expect(page.locator('.toast')).toContainText('仅保留在本页');
    expect(errors).toEqual([]);
  });

  test('read and write exceptions retain every in-page note across subsequent reconciliation', async ({ page }) => {
    await modulePage(page);
    const result = await page.evaluate(async () => {
      const originalGet = Storage.prototype.getItem;
      const originalSet = Storage.prototype.setItem;
      Storage.prototype.getItem = () => { throw new DOMException('read denied', 'SecurityError'); };
      Storage.prototype.setItem = () => { throw new DOMException('quota reached', 'QuotaExceededError'); };
      const path = '/tidewalk/journal.js';
      const { createJournal } = await import(path);
      const journal = createJournal([]);
      const first = journal.add({ place: '未落盘甲', distance: 1.1, tide: null });
      const second = journal.add({ place: '未落盘乙', distance: 2.2, tide: null });
      Storage.prototype.getItem = originalGet;
      Storage.prototype.setItem = originalSet;
      window.dispatchEvent(new Event('focus'));
      document.dispatchEvent(new Event('visibilitychange'));
      return { first, second, total: journal.total() };
    });
    expect(result).toEqual({ first: { total: 187.1, persisted: false }, second: { total: 189.3, persisted: false }, total: 189.3 });
    await expect(page.locator('[data-user-log]')).toHaveCount(2);
  });

  for (const secureRandom of [true, false]) {
    test(`UUID-unavailable fallback makes consecutive distinct record IDs (secure random: ${secureRandom})`, async ({ page }) => {
      await modulePage(page);
      await page.evaluate(secureRandom => {
        Object.defineProperty(crypto, 'randomUUID', { configurable: true, value: undefined });
        if (!secureRandom) {
          Object.defineProperty(crypto, 'getRandomValues', { configurable: true, value: undefined });
          Date.now = () => 1796000000000;
          Math.random = () => .25;
        } else {
          const original = crypto.getRandomValues.bind(crypto);
          (window as any).randomCalls = 0;
          Object.defineProperty(crypto, 'getRandomValues', { configurable: true, value: (array: any) => { (window as any).randomCalls++; return original(array); } });
        }
      }, secureRandom);
      await createJournal(page);
      const totals = await page.evaluate(() => Array.from({ length: 25 }, (_, index) => (window as any).journal.add({ place: `连续海岸${index}`, distance: .1, tide: null })));
      expect(totals.every(result => result.persisted)).toBe(true);
      expect(totals.at(-1)!.total).toBe(188.5);
      await expect(page.locator('[data-user-log]')).toHaveCount(25);
      const ids = await page.locator('[data-user-log]').evaluateAll(entries => entries.map(entry => entry.getAttribute('data-user-log')));
      expect(new Set(ids).size).toBe(25);
      if (secureRandom) expect(await page.evaluate(() => (window as any).randomCalls)).toBeGreaterThan(0);
      expect(await page.evaluate(prefix => Object.keys(localStorage).filter(key => key.startsWith(prefix)).length, recordPrefix)).toBe(25);
    });
  }

  test('v1 import deduplicates, validates precision and never rewrites the legacy payload', async ({ page }) => {
    await modulePage(page);
    const records = [record('duplicate', 1.1), record('duplicate', 2.4), record('precise', .1), record('fraction', .14), { ...record('tide-fraction'), tide: .001 }];
    const raw = JSON.stringify({ version: 1, records });
    await page.evaluate(({ raw, key, prefix, overlap }) => {
      localStorage.setItem(key, raw);
      localStorage.setItem(prefix + overlap.id, JSON.stringify(overlap));
    }, { raw, key: legacyKey, prefix: recordPrefix, overlap: record('duplicate', 2.4) });
    await createJournal(page);
    await expect(page.locator('[data-user-log]')).toHaveCount(2);
    expect(await page.evaluate(() => (window as any).journal.total())).toBe(188.5);
    await expect(page.locator('[data-user-log="duplicate"]')).toContainText('0.12 米');
    const result = await add(page, '精度保留', .1);
    expect(result).toEqual({ total: 188.6, persisted: true });
    expect(await page.evaluate(key => localStorage.getItem(key), legacyKey)).toBe(raw);
    expect(await page.evaluate(prefix => Object.keys(localStorage).filter(key => key.startsWith(prefix)).length, recordPrefix)).toBe(2);
  });

  test('v2 ownership remains authoritative when an equal legacy import later changes', async ({ page, context }) => {
    await modulePage(page);
    const saved = record('shared-id', 2.4);
    await page.evaluate(({ saved, legacyKey, recordPrefix }) => {
      localStorage.setItem(legacyKey, JSON.stringify({ version: 1, records: [saved] }));
      localStorage.setItem(recordPrefix + saved.id, JSON.stringify(saved));
    }, { saved, legacyKey, recordPrefix });
    await createJournal(page);
    await page.evaluate(key => {
      (window as any).receivedLegacyChange = false;
      window.addEventListener('storage', event => { if (event.key === key) (window as any).receivedLegacyChange = true; });
    }, legacyKey);
    const other = await context.newPage();
    await other.goto('/tidewalk/');
    await other.evaluate(({ legacyKey, changed }) => {
      localStorage.setItem(legacyKey, JSON.stringify({ version: 1, records: [changed] }));
    }, { legacyKey, changed: { ...saved, distance: 9.9 } });
    await expect.poll(() => page.evaluate(() => (window as any).receivedLegacyChange)).toBe(true);
    expect(await page.evaluate(() => (window as any).journal.total())).toBe(188.4);
    await expect(page.locator('[data-user-log="shared-id"]')).toContainText('2.4 公里');
  });

  test('show more keeps chronology when a previously mounted record changes date in another tab', async ({ page, context }) => {
    await modulePage(page);
    const history = Array.from({ length: 60 }, (_, index) => record(`ordered-${index}`, .1, `顺序${index}`, new Date(Date.UTC(2026, 8, 10, 9, 0, 60 - index)).toISOString()));
    await page.evaluate(({ history, recordPrefix }) => {
      for (const item of history) localStorage.setItem(recordPrefix + item.id, JSON.stringify(item));
    }, { history, recordPrefix });
    await createJournal(page);
    const first = await page.locator('[data-user-log="ordered-0"]').elementHandle();
    const other = await context.newPage();
    await other.goto('/tidewalk/');
    await other.evaluate(({ changed, recordPrefix }) => localStorage.setItem(recordPrefix + changed.id, JSON.stringify(changed)), {
      recordPrefix, changed: { ...history[0], date: '2026-01-01T00:00:00.000Z' },
    });
    await expect(page.locator('[data-user-log]').last()).toHaveAttribute('data-user-log', 'ordered-0');
    // The module-only page has no navigation handlers; reveal the existing journal view.
    await page.locator('[data-view="footprints"]').evaluate(view => { (view as HTMLElement).hidden = false; });
    await page.getByRole('button', { name: /显示更多/ }).click();
    await expect(page.locator('[data-user-log]')).toHaveCount(60);
    await expect(page.locator('[data-user-log]').last()).toHaveAttribute('data-user-log', 'ordered-0');
    expect(await first!.evaluate(entry => entry === document.querySelector('[data-user-log="ordered-0"]'))).toBe(true);
  });

  test('append writes exactly one record key, does not rescan storage and preserves old DOM identity', async ({ page }) => {
    await modulePage(page);
    await createJournal(page);
    await add(page, '第一段', 1.1);
    const result = await page.evaluate(() => {
      const old = document.querySelector('[data-user-log]')!;
      const get = Storage.prototype.getItem;
      const key = Storage.prototype.key;
      const set = Storage.prototype.setItem;
      let reads = 0;
      const writes: { key: string; value: any }[] = [];
      Storage.prototype.getItem = function (...args) { reads++; return get.apply(this, args); };
      Storage.prototype.key = function (...args) { reads++; return key.apply(this, args); };
      Storage.prototype.setItem = function (key, value) { writes.push({ key, value: JSON.parse(value) }); return set.call(this, key, value); };
      const added = (window as any).journal.add({ place: '<img src=x onerror=alert(1)>', distance: 2.2, tide: null });
      Storage.prototype.getItem = get;
      Storage.prototype.key = key;
      Storage.prototype.setItem = set;
      return { added, reads, writes, identity: document.querySelector(`[data-user-log="${(old as HTMLElement).dataset.userLog}"]`) === old, imageCount: document.querySelectorAll('[data-user-log] img').length };
    });
    expect(result.added).toEqual({ total: 189.3, persisted: true });
    expect(result.reads).toBe(0);
    expect(result.writes).toHaveLength(1);
    expect(result.writes[0].key).toBe(recordPrefix + result.writes[0].value.id);
    expect(result.writes[0].value.place).toBe('<img src=x onerror=alert(1)>');
    expect(result.writes[0].value.records).toBeUndefined();
    expect(result.identity).toBe(true);
    expect(result.imageCount).toBe(0);
  });

  test('1000 saved records have bounded first DOM, cached exact summaries and keyboard-accessible show more', async ({ page }) => {
    const history = Array.from({ length: 1000 }, (_, index) => record(`history-${index}`, .1, `地点${index % 10}`, new Date(Date.UTC(2026, 8, 10, 9, 0, index)).toISOString()));
    await page.addInitScript(({ history, prefix }) => { for (const item of history) localStorage.setItem(prefix + item.id, JSON.stringify(item)); }, { history, prefix: recordPrefix });
    await page.goto('/tidewalk/');
    await page.getByRole('button', { name: '我的足迹', exact: true }).click();
    const count = await page.locator('[data-user-log]').count();
    expect(count).toBeGreaterThan(0);
    expect(count).toBeLessThanOrEqual(100);
    await expect(page.locator('[data-total-distance]').first()).toHaveText('286');
    await expect(page.locator('[data-total-places]').first()).toHaveText('38');
    await expect(page.locator('[data-total-days]').first()).toHaveText('18');
    await expect(page.locator('[data-longest-distance]').first()).toHaveText('64');
    const first = await page.locator('[data-user-log]').first().elementHandle();
    const more = page.getByRole('button', { name: /显示更多/ });
    await expect(more).toBeVisible();
    await more.focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => page.locator('[data-user-log]').count()).toBeGreaterThan(count);
    expect(await first!.evaluate(entry => entry === document.querySelector(`[data-user-log="${(entry as HTMLElement).dataset.userLog}"]`))).toBe(true);
    await submit(page, '第1001条', .1);
    await expect(page.locator('[data-total-distance]').first()).toHaveText('286.1');
    expect(await page.locator('[data-user-log]').count()).toBeLessThanOrEqual(201);
  });
});

test.describe('Tidewalk journal multi-tab reconciliation', () => {
  test('same-context pages append concurrently, sync live totals and retain the union after reload', async ({ page, context }) => {
    const other = await context.newPage();
    await Promise.all([page.goto('/tidewalk/'), other.goto('/tidewalk/')]);
    await Promise.all([submit(page, '并发甲', 1.1), submit(other, '并发乙', 2.2)]);
    for (const tab of [page, other]) {
      await expect(tab.locator('[data-user-log]')).toHaveCount(2);
      await expect(tab.locator('[data-total-distance]').first()).toHaveText('189.3');
      await expect(tab.locator('[data-distance-summary]')).toHaveText('累计行走 189.3 公里');
    }
    expect(await page.evaluate(prefix => Object.keys(localStorage).filter(key => key.startsWith(prefix)).length, recordPrefix)).toBe(2);
    await Promise.all([page.reload(), other.reload()]);
    for (const tab of [page, other]) {
      await expect(tab.locator('[data-user-log]')).toHaveCount(2);
      await expect(tab.locator('[data-total-distance]').first()).toHaveText('189.3');
    }
  });

  test('storage events update incrementally without scanning unrelated keys or replacing old rows', async ({ page, context }) => {
    const other = await context.newPage();
    await Promise.all([page.goto('/tidewalk/'), other.goto('/tidewalk/')]);
    await submit(page, '已有的节点', 1.1);
    await expect(other.locator('[data-user-log]')).toHaveCount(1);
    await page.evaluate(() => {
      (window as any).oldLog = document.querySelector('[data-user-log]');
      (window as any).storageReads = 0;
      const get = Storage.prototype.getItem;
      const key = Storage.prototype.key;
      Storage.prototype.getItem = function (...args) { (window as any).storageReads++; return get.apply(this, args); };
      Storage.prototype.key = function (...args) { (window as any).storageReads++; return key.apply(this, args); };
    });
    await submit(other, '远方的新节点', 2.2);
    await expect(page.locator('[data-user-log]')).toHaveCount(2);
    expect(await page.evaluate(() => ({ reads: (window as any).storageReads, same: (window as any).oldLog === document.querySelector(`[data-user-log="${(window as any).oldLog.dataset.userLog}"]`) }))).toEqual({ reads: 0, same: true });
    await expect(page.locator('[data-total-distance]').first()).toHaveText('189.3');
  });

  test('foreground reconciliation recovers a missed storage event and keeps unsaved local notes', async ({ page, context }) => {
    await page.addInitScript(() => window.addEventListener('storage', event => event.stopImmediatePropagation()));
    await page.goto('/tidewalk/');
    await page.evaluate(() => { Storage.prototype.setItem = () => { throw new DOMException('quota', 'QuotaExceededError'); }; });
    await submit(page, '尚未保存的本页记录', 1.1);
    const other = await context.newPage();
    await other.goto('/tidewalk/');
    await submit(other, '错过事件的记录', 2.2);
    await page.evaluate(() => { window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange')); });
    await expect(page.locator('[data-user-log]')).toHaveCount(2);
    await expect(page.locator('[data-total-distance]').first()).toHaveText('189.3');
  });

  test('deletion and clear retain the current page snapshot explicitly instead of silently losing notes', async ({ page, context }) => {
    await page.goto('/tidewalk/');
    await submit(page, '保留的当前快照', 1.1);
    const other = await context.newPage();
    await other.goto('/tidewalk/');
    await other.evaluate(prefix => {
      const key = Object.keys(localStorage).find(key => key.startsWith(prefix))!;
      localStorage.removeItem(key);
    }, recordPrefix);
    await expect(page.locator('.toast')).toContainText(/删除|清除|移除/);
    await expect(page.locator('[data-user-log]')).toHaveCount(1);
    await expect(page.locator('[data-total-distance]').first()).toHaveText('187.1');
    await other.evaluate(() => { localStorage.setItem('unrelated', 'present'); localStorage.clear(); });
    await expect(page.locator('.toast')).toContainText(/清除|删除/);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(page.locator('[data-user-log]')).toHaveCount(1);
  });

  test('an incoming record retargets an active distance animation, including a reduced-motion interruption', async ({ page, context }) => {
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    const other = await context.newPage();
    await Promise.all([page.goto('/tidewalk/'), other.goto('/tidewalk/')]);
    await submit(page, '动画的第一段', 1.1);
    await expect(page.locator('[data-testid="distance-total"]')).toHaveAttribute('data-counting', 'true');
    await submit(other, '动画中的跨页追加', 2.2);
    await expect(page.locator('[data-user-log]')).toHaveCount(2);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await expect(page.locator('[data-total-distance]').first()).toHaveText('189.3');
    await expect(page.locator('[data-testid="distance-total"]')).not.toHaveAttribute('data-counting', 'true');
    await submit(page, '连续保存第二段', .1);
    await expect(page.locator('[data-total-distance]').first()).toHaveText('189.4');
    await page.reload();
    await expect(page.locator('[data-total-distance]').first()).toHaveText('189.4');
  });
});
