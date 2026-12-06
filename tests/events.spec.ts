import { test, expect, type Page } from '@playwright/test';
import type { AssetInfo } from '../src/data/types';
import type { SessionEvents } from '../src/data/events';

const NOW = 1_700_000_000_000;

declare global {
  interface Window {
    __events: {
      events: SessionEvents;
      assets: Map<string, AssetInfo>;
      info: AssetInfo;
      other: AssetInfo;
    };
  }
}

// Only the real pure-logic module is loaded in a fresh, isolated headless page.
async function fixture(page: Page) {
  await page.route('**/__events-fixture', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><html lang="zh-CN"><body></body></html>'
  }));
  await page.goto('/__events-fixture');
  await page.clock.install({ time: NOW });
  await page.clock.pauseAt(NOW);
  const loaded = await page.evaluate(async () => {
    const response = await fetch('/src/data/events.ts');
    if (!response.ok || response.headers.get('content-type')?.includes('text/html')) {
      return { status: response.status, module: false };
    }
    const moduleUrl = '/src/data/events.ts';
    const { SessionEvents } = await import(/* @vite-ignore */ moduleUrl) as typeof import('../src/data/events');
    const info: AssetInfo = {
      id: 'A-F1-SM1', type: 'smokeDetector', name: '一层烟感',
      buildingId: 'A', buildingName: 'A座', floorIdx: 0, meta: {}
    };
    const other: AssetInfo = { ...info, id: 'A-F1-SM2', name: '走廊烟感' };
    const assets = new Map([[info.id, info], [other.id, other]]);
    window.__events = { events: new SessionEvents(assets), assets, info, other };
    return { status: 200 };
  });
  expect(loaded, 'the actual SessionEvents module must be available').toEqual({ status: 200 });
}

test('first registered abnormal state opens one incident using local session time', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const { events, info } = window.__events;
    const initial = { active: events.active, history: events.history, revision: events.revision };
    const revisions: number[] = [];
    events.onChange(() => revisions.push(events.revision));
    events.observeState(info, undefined, { status: 'warning', ts: 123 });
    return { initial, active: events.active, history: events.history, revision: events.revision, revisions };
  });
  expect(result.initial).toEqual({ active: [], history: [], revision: 0 });
  expect(result.active).toHaveLength(1);
  expect(result.active[0]).toMatchObject({
    id: expect.any(String), kind: 'incident', assetId: 'A-F1-SM1', severity: 'warning',
    highestSeverity: 'warning', startedAtMs: NOW, updatedAtMs: NOW, read: false, active: true
  });
  expect(result.active[0].id.length).toBeGreaterThan(0);
  expect(result.active[0].title).toContain('一层烟感');
  expect(result.active[0].resolvedAtMs).toBeUndefined();
  expect(result.history).toEqual([]);
  expect(result.revision).toBe(1);
  expect(result.revisions).toEqual([1]);
});

test('repeated abnormal telemetry keeps the same row, timestamp and revision without notifying', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const { events, info } = window.__events;
    events.observeState(info, undefined, { status: 'offline' });
  });
  const before = await page.evaluate(() => ({ ...window.__events.events.active[0] }));
  await page.clock.runFor(2000);
  const result = await page.evaluate(() => {
    const { events, info } = window.__events;
    let notifications = 0;
    events.onChange(() => notifications++);
    for (let n = 0; n < 100; n++) {
      events.observeState(info, { status: 'offline' }, { status: 'offline', ts: 900 + n, metrics: { 温度: n } });
    }
    return { active: events.active, history: events.history, revision: events.revision, notifications };
  });
  expect(result.active).toEqual([before]);
  expect(result.active[0].severity).toBe('warning');
  expect(result.active[0].title).toContain('离线');
  expect(result.history).toEqual([]);
  expect(result.revision).toBe(1);
  expect(result.notifications).toBe(0);
});

test('severity transitions update one incident while retaining the highest severity and start', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const { events, info } = window.__events;
    events.observeState(info, undefined, { status: 'warning' });
  });
  const initial = await page.evaluate(() => ({ ...window.__events.events.active[0] }));
  await page.clock.runFor(1000);
  const escalated = await page.evaluate(() => {
    const { events, info } = window.__events;
    events.observeState(info, { status: 'warning' }, { status: 'alarm' });
    return events.active[0];
  });
  expect(escalated).toMatchObject({
    id: initial.id, kind: 'incident', severity: 'alarm', highestSeverity: 'alarm',
    startedAtMs: NOW, updatedAtMs: NOW + 1000, active: true
  });
  await page.clock.runFor(1000);
  const result = await page.evaluate(() => {
    const { events, info } = window.__events;
    events.observeState(info, { status: 'alarm' }, { status: 'offline' });
    return { active: events.active, revision: events.revision };
  });
  expect(result.active).toHaveLength(1);
  expect(result.active[0]).toMatchObject({
    id: initial.id, severity: 'warning', highestSeverity: 'alarm', startedAtMs: NOW, updatedAtMs: NOW + 2000
  });
  expect(result.active[0].title).toContain('离线');
  expect(result.revision).toBe(3);
});

test('unknown or disconnected evidence never recovers an incident; explicit online does', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const { events, info } = window.__events;
    events.observeState(info, undefined, { status: 'alarm' });
  });
  const initial = await page.evaluate(() => ({ ...window.__events.events.active[0] }));
  await page.clock.runFor(1000);
  const unknown = await page.evaluate(() => {
    const { events, info } = window.__events;
    events.observeState(info, { status: 'alarm' }, { status: 'unknown' });
    events.observeState(info, undefined, { status: 'unknown' });
    return { active: events.active, history: events.history, revision: events.revision };
  });
  expect(unknown).toEqual({ active: [initial], history: [], revision: 1 });
  await page.clock.runFor(1000);
  const recovered = await page.evaluate(() => {
    const { events, info } = window.__events;
    events.observeState(info, { status: 'unknown' }, { status: 'online' });
    return { active: events.active, history: events.history, revision: events.revision };
  });
  expect(recovered.active).toEqual([]);
  expect(recovered.history).toHaveLength(1);
  expect(recovered.history[0]).toMatchObject({
    id: initial.id, kind: 'incident', severity: 'info', highestSeverity: 'alarm',
    startedAtMs: NOW, updatedAtMs: NOW + 2000, resolvedAtMs: NOW + 2000, read: false, active: false
  });
  expect(recovered.history[0].title).toContain('恢复');
  expect(recovered.revision).toBe(2);
});

test('a refiring incident gets a fresh ID even when the previous telemetry is also abnormal', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const { events, info } = window.__events;
    events.observeState(info, { status: 'alarm' }, { status: 'alarm' });
    const first = events.active[0];
    events.observeState(info, { status: 'alarm' }, { status: 'online' });
    events.observeState(info, { status: 'online' }, { status: 'alarm' });
    return { first, active: events.active, history: events.history, revision: events.revision };
  });
  expect(result.active).toHaveLength(1);
  expect(result.active[0].id).not.toBe(result.first.id);
  expect(result.history).toHaveLength(1);
  expect(result.history[0]).toMatchObject({ id: result.first.id, active: false });
  expect(result.revision).toBe(3);
});

test('only catalog IDs are admitted and authoritative registered names are used', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const { events, assets, info } = window.__events;
    const ghost = { ...info, id: 'unregistered', name: 'ghost' };
    events.observeState(ghost, undefined, { status: 'alarm' });
    const rejected = { active: events.active, revision: events.revision };
    assets.set(ghost.id, { ...ghost, name: '后注册烟感' });
    events.observeState({ ...ghost, name: 'forged name' }, undefined, { status: 'alarm' });
    return { rejected, active: events.active, revision: events.revision };
  });
  expect(result.rejected).toEqual({ active: [], revision: 0 });
  expect(result.active).toHaveLength(1);
  expect(result.active[0].assetId).toBe('unregistered');
  expect(result.active[0].title).toContain('后注册烟感');
  expect(result.active[0].title).not.toContain('forged name');
  expect(result.revision).toBe(1);
});

test('markRead is session-local and idempotent without changing telemetry or event ordering time', async ({ page }) => {
  await fixture(page);
  expect(await page.evaluate(() => typeof window.__events.events.markRead)).toBe('function');
  await page.evaluate(() => {
    const { events, info } = window.__events;
    events.observeState(info, undefined, { status: 'warning' });
  });
  await page.clock.runFor(1000);
  const result = await page.evaluate(() => {
    const { events, info } = window.__events;
    const state = Object.freeze({ status: 'warning' as const, ts: 123, metrics: Object.freeze({ 温度: 24 }) });
    const before = JSON.stringify(state);
    let notifications = 0;
    events.onChange(() => notifications++);
    const id = events.active[0].id;
    events.markRead(id);
    events.markRead(id);
    events.markRead('missing');
    events.observeState(info, state, state);
    return { active: events.active, history: events.history, revision: events.revision, notifications, unchanged: before === JSON.stringify(state) };
  });
  expect(result.active).toHaveLength(1);
  expect(result.active[0]).toMatchObject({ read: true, active: true, startedAtMs: NOW, updatedAtMs: NOW });
  expect(result.history).toEqual([]);
  expect(result.revision).toBe(2);
  expect(result.notifications).toBe(1);
  expect(result.unchanged).toBe(true);
});

test('escalating a read warning makes the incident unread again without losing its ID', async ({ page }) => {
  await fixture(page);
  expect(await page.evaluate(() => typeof window.__events.events.markRead)).toBe('function');
  const result = await page.evaluate(() => {
    const { events, info } = window.__events;
    events.observeState(info, undefined, { status: 'warning' });
    const id = events.active[0].id;
    events.markRead(id);
    events.observeState(info, { status: 'warning' }, { status: 'alarm' });
    return { id, active: events.active, revision: events.revision };
  });
  expect(result.active[0]).toMatchObject({ id: result.id, read: false, severity: 'alarm', highestSeverity: 'alarm' });
  expect(result.revision).toBe(3);
});

test('recovery preserves read state and historical rows can be marked read independently', async ({ page }) => {
  await fixture(page);
  expect(await page.evaluate(() => typeof window.__events.events.markRead)).toBe('function');
  const result = await page.evaluate(() => {
    const { events, info, other } = window.__events;
    events.observeState(info, undefined, { status: 'alarm' });
    const firstId = events.active[0].id;
    events.markRead(firstId);
    events.observeState(info, { status: 'alarm' }, { status: 'online' });
    const first = events.history[0];
    events.observeState(other, undefined, { status: 'offline' });
    const secondId = events.active[0].id;
    events.observeState(other, { status: 'offline' }, { status: 'online' });
    events.markRead(secondId);
    events.markRead(secondId);
    return { first, history: events.history, active: events.active, revision: events.revision };
  });
  expect(result.first.read).toBe(true);
  expect(result.history).toHaveLength(2);
  expect(result.history.every(row => row.read && !row.active)).toBe(true);
  expect(result.history[0].assetId).toBe('A-F1-SM2');
  expect(result.active).toEqual([]);
  expect(result.revision).toBe(6);
});

test('old unsubscribe is harmless after the same callback is subscribed again', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const { events, info } = window.__events;
    const revisions: number[] = [];
    const listener = () => revisions.push(events.revision);
    const oldOff = events.onChange(listener);
    oldOff();
    const off = events.onChange(listener);
    oldOff(); oldOff();
    events.observeState(info, undefined, { status: 'alarm' });
    off(); off();
    events.observeState(info, { status: 'alarm' }, { status: 'online' });
    return { revisions, revision: events.revision };
  });
  expect(result.revisions).toEqual([1]);
  expect(result.revision).toBe(2);
});

test('logs are bounded plain text history records, never active incidents', async ({ page }) => {
  await fixture(page);
  expect(await page.evaluate(() => typeof window.__events.events.addLog)).toBe('function');
  const result = await page.evaluate(() => {
    const { events } = window.__events;
    events.addLog('   ');
    const ignoredRevision = events.revision;
    const text = '<img src=x onerror="window.bad=true">';
    events.addLog(text);
    const markup = events.history[0];
    events.addLog('x'.repeat(10_000));
    return { ignoredRevision, markup, long: events.history[0], active: events.active, revision: events.revision, elements: document.body.childElementCount };
  });
  expect(result.ignoredRevision).toBe(0);
  expect(result.markup).toMatchObject({
    kind: 'log', title: '<img src=x onerror="window.bad=true">', severity: 'info', highestSeverity: 'info',
    startedAtMs: NOW, updatedAtMs: NOW, read: false, active: false
  });
  expect(result.markup.assetId).toBeUndefined();
  expect(result.markup.resolvedAtMs).toBeUndefined();
  expect(result.long.title.length).toBe(1000);
  expect(result.active).toEqual([]);
  expect(result.revision).toBe(2);
  expect(result.elements).toBe(0);
});

test('the shared recovered/log history caps at 200 without evicting active assets', async ({ page }) => {
  await fixture(page);
  expect(await page.evaluate(() => typeof window.__events.events.addLog)).toBe('function');
  const result = await page.evaluate(() => {
    const { events, info, other } = window.__events;
    events.observeState(info, undefined, { status: 'alarm' });
    events.observeState(other, undefined, { status: 'offline' });
    const activeIds = events.active.map(row => row.id);
    events.observeState(other, { status: 'offline' }, { status: 'online' });
    for (let n = 0; n < 250; n++) events.addLog(`log-${n}`);
    const filled = { active: events.active, history: events.history };
    events.observeState(info, { status: 'alarm' }, { status: 'online' });
    return { activeIds, filled, active: events.active, history: events.history };
  });
  expect(result.filled.active).toHaveLength(1);
  expect(result.filled.active[0]).toMatchObject({ id: result.activeIds[0], assetId: 'A-F1-SM1', severity: 'alarm' });
  expect(result.filled.history).toHaveLength(200);
  expect(result.filled.history.every(row => row.kind === 'log')).toBe(true);
  expect(result.filled.history[0].title).toBe('log-249');
  expect(result.filled.history.at(-1)?.title).toBe('log-50');
  expect(result.active).toEqual([]);
  expect(result.history).toHaveLength(200);
  expect(result.history[0]).toMatchObject({ id: result.activeIds[0], kind: 'incident', active: false });
});

test('active and history expose immutable snapshots rather than mutable internal records', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const { events, info } = window.__events;
    events.observeState(info, undefined, { status: 'warning' });
    const active = events.active;
    const activeFrozen = Object.isFrozen(active) && Object.isFrozen(active[0]);
    events.observeState(info, { status: 'warning' }, { status: 'alarm' });
    events.observeState(info, { status: 'alarm' }, { status: 'online' });
    const history = events.history;
    const historyFrozen = Object.isFrozen(history) && Object.isFrozen(history[0]);
    events.observeState(info, { status: 'online' }, { status: 'offline' });
    events.observeState(info, { status: 'offline' }, { status: 'online' });
    return { activeFrozen, historyFrozen, snapshotActive: active, snapshotHistory: history, currentHistory: events.history };
  });
  expect(result.activeFrozen).toBe(true);
  expect(result.historyFrozen).toBe(true);
  expect(result.snapshotActive).toHaveLength(1);
  expect(result.snapshotActive[0]).toMatchObject({ severity: 'warning', highestSeverity: 'warning', active: true });
  expect(result.snapshotHistory).toHaveLength(1);
  expect(result.currentHistory).toHaveLength(2);
});

test('a contextual mock self-test is distinct from a real incident and deduplicates until normal', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const { events, info } = window.__events;
    const revisions: number[] = [];
    events.onChange(() => revisions.push(events.revision));
    events.observeState(info, { status: 'online' }, { status: 'alarm' }, 'mock-test');
    const started = events.active;
    events.observeState(info, { status: 'alarm' }, { status: 'alarm', ts: 123 }, 'mock-test');
    events.observeState(info, { status: 'alarm' }, { status: 'unknown' }, 'mock-test');
    const unknown = events.active;
    events.observeState(info, { status: 'unknown' }, { status: 'online' }, 'mock-test');
    return { started, unknown, active: events.active, history: events.history, revisions };
  });
  expect(result.started).toHaveLength(1);
  expect(result.started[0]).toMatchObject({ kind: 'test', assetId: 'A-F1-SM1', severity: 'info', highestSeverity: 'info', active: true });
  expect(result.started[0].title).toContain('自检');
  expect(result.started[0].message).toContain('模拟');
  expect(result.unknown).toEqual(result.started);
  expect(result.active).toEqual([]);
  expect(result.history).toHaveLength(1);
  expect(result.history[0]).toMatchObject({ id: result.started[0].id, kind: 'test', active: false, resolvedAtMs: NOW });
  expect(result.history[0].title).toContain('自检结束');
  expect(result.revisions).toEqual([1, 2]);
});

test('explicit mock-test completion restores an abnormal baseline without resolving its independent incident', async ({ page }) => {
  await fixture(page);
  expect(await page.evaluate(() => typeof window.__events.events.observeTest)).toBe('function');
  const result = await page.evaluate(() => {
    const { events, info } = window.__events;
    events.observeState(info, undefined, { status: 'alarm' });
    const incidentId = events.active[0].id;
    events.markRead(incidentId);
    const incident = events.active[0];
    events.observeTest(info, true);
    const testId = events.active.find(row => row.kind === 'test')!.id;
    events.markRead(testId);
    events.observeTest(info, true);
    events.observeState(info, { status: 'alarm' }, { status: 'alarm' }, 'mock-test');
    events.observeState(info, { status: 'alarm' }, { status: 'offline' }, 'mock-test');
    events.observeTest(info, false);
    events.observeTest(info, false);
    return { incident, testId, active: events.active, history: events.history, revision: events.revision };
  });
  expect(result.active).toEqual([result.incident]);
  expect(result.active[0]).toMatchObject({ kind: 'incident', severity: 'alarm', highestSeverity: 'alarm', read: true });
  expect(result.history).toHaveLength(1);
  expect(result.history[0]).toMatchObject({ id: result.testId, kind: 'test', severity: 'info', highestSeverity: 'info', read: true, active: false });
  expect(result.revision).toBe(5);
});

test('untagged telemetry during a self-test can open a separate incident which test recovery cannot clear', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const { events, info } = window.__events;
    events.observeState(info, { status: 'online' }, { status: 'alarm' }, 'mock-test');
    events.observeState(info, { status: 'alarm' }, { status: 'alarm' });
    const during = events.active;
    events.observeState(info, { status: 'alarm' }, { status: 'online' }, 'mock-test');
    return { during, active: events.active, history: events.history };
  });
  expect(result.during.map(row => row.kind).sort()).toEqual(['incident', 'test']);
  expect(result.active).toHaveLength(1);
  expect(result.active[0]).toMatchObject({ kind: 'incident', severity: 'alarm', active: true });
  expect(result.history).toHaveLength(1);
  expect(result.history[0].kind).toBe('test');
});

test('drill batches count distinct registered impacts without per-device incidents or notifications', async ({ page }) => {
  await fixture(page);
  expect(await page.evaluate(() => typeof window.__events.events.observeAlarm)).toBe('function');
  const result = await page.evaluate(() => {
    const { events, assets, info } = window.__events;
    events.observeState(info, undefined, { status: 'alarm' });
    const incident = events.active[0];
    const revisions: number[] = [];
    events.onChange(() => revisions.push(events.revision));
    events.observeAlarm(true, 'mock-drill');
    const started = events.active.find(row => row.kind === 'drill')!;
    const affected: AssetInfo[] = [];
    for (let n = 0; n < 120; n++) {
      const device = { ...info, id: `exit-${n}`, type: 'exitSign' as const };
      assets.set(device.id, device);
      affected.push(device);
      events.observeState(device, { status: 'online' }, { status: 'alarm' }, 'mock-drill');
      events.observeState(device, { status: 'alarm' }, { status: 'alarm' }, 'mock-drill');
    }
    events.observeState({ ...info, id: 'ghost' }, undefined, { status: 'alarm' }, 'mock-drill');
    events.observeAlarm(true, 'mock-drill');
    const during = { active: events.active, history: events.history, revisions: [...revisions] };
    events.observeAlarm(false, 'mock-drill');
    for (const device of affected) events.observeState(device, { status: 'alarm' }, { status: 'online' }, 'mock-drill');
    // A simulated restore must never recover an independently observed incident.
    events.observeState(info, { status: 'alarm' }, { status: 'online' }, 'mock-drill');
    events.observeAlarm(false, 'mock-drill');
    return { incident, started, during, active: events.active, history: events.history, revisions };
  });
  expect(result.started).toMatchObject({ kind: 'drill', severity: 'info', highestSeverity: 'info', active: true, affectedCount: 0 });
  expect(result.started.title).toContain('演练');
  expect(result.during.active).toHaveLength(2);
  expect(result.during.active.find(row => row.kind === 'drill')).toMatchObject({ id: result.started.id, affectedCount: 120 });
  expect(result.during.history).toEqual([]);
  expect(result.during.revisions).toEqual([2]);
  expect(result.active).toEqual([result.incident]);
  expect(result.history).toHaveLength(1);
  expect(result.history[0]).toMatchObject({ id: result.started.id, kind: 'drill', severity: 'info', affectedCount: 120, active: false, resolvedAtMs: NOW });
  expect(result.history[0].title).toContain('演练结束');
  expect(result.history[0].message).toContain('120');
  expect(result.revisions).toEqual([2, 3]);
});

test('unclassified source alarms remain independent of mock drill start and stop', async ({ page }) => {
  await fixture(page);
  expect(await page.evaluate(() => typeof window.__events.events.observeAlarm)).toBe('function');
  const result = await page.evaluate(() => {
    const { events } = window.__events;
    const revisions: number[] = [];
    events.onChange(() => revisions.push(events.revision));
    events.observeAlarm(false);
    events.observeAlarm(false, 'mock-drill');
    events.observeAlarm(true);
    const source = events.active[0];
    events.observeAlarm(true);
    events.observeAlarm(true, 'mock-drill');
    const drill = events.active.find(row => row.kind === 'drill')!;
    events.markRead(source.id);
    events.markRead(drill.id);
    events.observeAlarm(false, 'mock-drill');
    const sourceStillActive = events.active;
    events.observeAlarm(true, 'mock-drill');
    const nextDrill = events.active.find(row => row.kind === 'drill')!;
    events.observeAlarm(false);
    const drillStillActive = events.active;
    events.observeAlarm(true);
    const nextSource = events.active.find(row => row.kind === 'source-alarm')!;
    return { source, drill, nextDrill, nextSource, sourceStillActive, drillStillActive, active: events.active, history: events.history, revisions };
  });
  expect(result.source).toMatchObject({ kind: 'source-alarm', severity: 'warning', highestSeverity: 'warning', active: true });
  expect(result.source.title).toContain('远端上报');
  expect(result.source.message).toContain('用途未标明');
  expect(result.source.assetId).toBeUndefined();
  expect(result.sourceStillActive).toHaveLength(1);
  expect(result.sourceStillActive[0]).toMatchObject({ id: result.source.id, kind: 'source-alarm', read: true });
  expect(result.drillStillActive).toHaveLength(1);
  expect(result.drillStillActive[0]).toMatchObject({ id: result.nextDrill.id, kind: 'drill', affectedCount: 0 });
  expect(result.nextDrill.id).not.toBe(result.drill.id);
  expect(result.nextSource.id).not.toBe(result.source.id);
  expect(result.active).toHaveLength(2);
  expect(result.history).toHaveLength(2);
  expect(result.history.every(row => row.read && !row.active)).toBe(true);
  expect(result.history.find(row => row.kind === 'source-alarm')?.message).toContain('用途未标明');
  expect(result.revisions).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
});

test('more than 200 registered incidents and tests stay active despite history overflow', async ({ page }) => {
  await fixture(page);
  expect(await page.evaluate(() => typeof window.__events.events.observeTest)).toBe('function');
  expect(await page.evaluate(() => typeof window.__events.events.observeAlarm)).toBe('function');
  const result = await page.evaluate(() => {
    const { events, assets, info } = window.__events;
    const ghost = { ...info, id: 'ghost' };
    events.observeTest(ghost, true);
    events.observeState(ghost, undefined, { status: 'alarm' }, 'mock-test');
    const rejected = { active: events.active, revision: events.revision };
    for (let n = 0; n < 240; n++) {
      const device = { ...info, id: `device-${n}` };
      assets.set(device.id, device);
      for (let repeat = 0; repeat < 3; repeat++) {
        events.observeState(device, undefined, { status: 'alarm' });
        events.observeTest(device, true);
        events.observeState({ ...device, id: `unregistered-${n}` }, undefined, { status: 'alarm' });
      }
    }
    events.observeAlarm(true);
    events.observeAlarm(true, 'mock-drill');
    const ids = events.active.map(row => row.id);
    for (let n = 0; n < 500; n++) events.addLog(`history-${n}`);
    return { rejected, ids, active: events.active, history: events.history, registered: assets.size };
  });
  expect(result.rejected).toEqual({ active: [], revision: 0 });
  expect(result.active).toHaveLength(482);
  expect(result.active.length).toBeLessThanOrEqual(2 * result.registered + 2);
  expect(new Set(result.ids).size).toBe(482);
  expect(result.active.map(row => row.id)).toEqual(result.ids);
  expect(result.active.filter(row => row.kind === 'incident')).toHaveLength(240);
  expect(result.active.filter(row => row.kind === 'test')).toHaveLength(240);
  expect(result.history).toHaveLength(200);
});

test('test, drill and source-alarm recoveries share the same 200-row history budget', async ({ page }) => {
  await fixture(page);
  expect(await page.evaluate(() => typeof window.__events.events.observeTest)).toBe('function');
  expect(await page.evaluate(() => typeof window.__events.events.observeAlarm)).toBe('function');
  const result = await page.evaluate(() => {
    const { events, info } = window.__events;
    for (let n = 0; n < 199; n++) events.addLog(`log-${n}`);
    events.observeTest(info, true); events.observeTest(info, false);
    events.observeAlarm(true, 'mock-drill'); events.observeAlarm(false, 'mock-drill');
    events.observeAlarm(true); events.observeAlarm(false);
    const history = events.history;
    events.markRead('missing-or-evicted');
    return { active: events.active, history, revision: events.revision };
  });
  expect(result.active).toEqual([]);
  expect(result.history).toHaveLength(200);
  expect(result.history.slice(0, 3).map(row => row.kind)).toEqual(['source-alarm', 'drill', 'test']);
  expect(result.history.at(-1)?.title).toBe('log-2');
  expect(result.revision).toBe(205);
});

test('change subscribers receive the exact immutable changed row for keyed ticker updates', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const { events, info } = window.__events;
    const changes: Array<{ record: unknown; frozen: boolean } | null> = [];
    events.onChange(record => changes.push(record ? { record, frozen: Object.isFrozen(record) } : null));
    events.observeState(info, undefined, { status: 'alarm' });
    const id = events.active[0].id;
    events.markRead(id);
    events.observeState(info, { status: 'alarm' }, { status: 'online' });
    events.addLog('操作日志');
    return { changes, id, history: events.history };
  });
  expect(result.changes).toHaveLength(4);
  expect(result.changes.every(change => change?.frozen)).toBe(true);
  expect(result.changes[0]?.record).toMatchObject({ id: result.id, kind: 'incident', read: false, active: true });
  expect(result.changes[1]?.record).toMatchObject({ id: result.id, kind: 'incident', read: true, active: true });
  expect(result.changes[2]?.record).toEqual(result.history[1]);
  expect(result.changes[3]?.record).toEqual(result.history[0]);
});

test('reentrant markRead reaches both listeners in publication order without dropping same-ID transitions', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const { events, info } = window.__events;
    const first: Array<{ id: string; read: boolean }> = [];
    const second: Array<{ id: string; read: boolean }> = [];
    events.onChange(record => {
      first.push({ id: record.id, read: record.read });
      if (!record.read) events.markRead(record.id);
    });
    events.onChange(record => second.push({ id: record.id, read: record.read }));
    events.observeState(info, undefined, { status: 'alarm' });
    return { first, second, active: events.active, revision: events.revision };
  });
  const id = result.active[0].id;
  const expected = [{ id, read: false }, { id, read: true }];
  expect(result.first).toEqual(expected);
  expect(result.second).toEqual(expected);
  expect(result.active[0].read).toBe(true);
  expect(result.revision).toBe(2);
});

test('multiple nested transitions for one ID are delivered individually rather than coalesced', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const { events, info } = window.__events;
    const received: Array<{ id: string; read: boolean; active: boolean }> = [];
    events.onChange(record => {
      if (record.kind !== 'incident' || !record.active || record.read) return;
      events.markRead(record.id);
      events.observeState(info, { status: 'alarm' }, { status: 'online' });
    });
    events.onChange(record => received.push({ id: record.id, read: record.read, active: record.active }));
    events.observeState(info, undefined, { status: 'alarm' });
    return { received, active: events.active, history: events.history, revision: events.revision };
  });
  const id = result.history[0].id;
  expect(result.received).toEqual([
    { id, read: false, active: true },
    { id, read: true, active: true },
    { id, read: true, active: false }
  ]);
  expect(result.active).toEqual([]);
  expect(result.history).toHaveLength(1);
  expect(result.revision).toBe(3);
});
