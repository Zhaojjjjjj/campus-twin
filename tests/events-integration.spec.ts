import { test, expect, type Page } from '@playwright/test';

async function fixture(page: Page) {
  await page.route('**/__events-store-fixture', route => route.fulfill({ contentType: 'text/html', body: '<!doctype html><html><body>events store fixture</body></html>' }));
  await page.goto('/__events-store-fixture');
  await page.clock.install({ time: 1700000000000 });
  await page.clock.pauseAt(1700000000000);
  await page.evaluate(async () => {
    const transformed = await (await fetch('/src/data/mockSource.ts')).text();
    const storeUrl = transformed.match(/from ["']([^"']*\/src\/data\/store\.ts[^"']*)["']/)?.[1] ?? '/src/data/store.ts';
    const { store } = await import(/* @vite-ignore */ storeUrl);
    const { MockTwinSource } = await import('/src/data/mockSource.ts');
    const register = (id: string, type = 'light') => store.register({ id, type, name: id, buildingId: 'A', buildingName: 'A座', floorIdx: 0, meta: {} });
    (window as any).__eventStore = { store, register, MockTwinSource };
  });
}

test('store直接写入和远端事件共用跃迁记录，重复状态不新增且unknown不表示恢复', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const { store, register } = (window as any).__eventStore;
    register('light');
    if (!store.events) return { available: false };
    store.setState('light', { status: 'warning' });
    const id = store.events.active[0]?.id;
    store.setState('light', { on: false });
    store.applyEvent({ kind: 'state', id: 'light', state: { status: 'alarm' } });
    store.setState('light', { status: 'unknown' });
    const active = store.events.active.map((row: any) => ({ ...row }));
    store.setState('light', { status: 'online' });
    return { available: true, id, active, history: store.events.history };
  });
  expect(result.available).toBe(true);
  expect(result.active).toHaveLength(1);
  expect(result.active![0]).toMatchObject({ id: result.id, assetId: 'light', highestSeverity: 'alarm', active: true });
  expect(result.history).toHaveLength(1);
  expect(result.history![0]).toMatchObject({ id: result.id, active: false });
});

test('演练批量状态聚合为独立记录，不刷成每设备真实告警且不误结束远端报警', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const { store, register, MockTwinSource } = (window as any).__eventStore;
    register('exit-1', 'exitSign'); register('exit-2', 'exitSign'); register('alarm-1', 'alarmPoint');
    const source = new MockTwinSource(); store.bindSource(source); source.start();
    if (!store.events) { source.stop(); return { available: false }; }
    store.applyEvent({ kind: 'alarm', on: true });
    source.injectAlarm(true);
    const during = store.events.active.map((row: any) => ({ ...row }));
    source.injectAlarm(false);
    const after = store.events.active.map((row: any) => ({ ...row }));
    const history = store.events.history;
    const alarms = { active: store.alarmActive, drill: store.drillActive, source: store.sourceAlarmActive };
    source.stop();
    return { available: true, during, after, history, alarms };
  });
  expect(result.available).toBe(true);
  expect(result.during!.filter((row: any) => row.kind === 'incident')).toHaveLength(0);
  expect(result.during!.filter((row: any) => row.kind === 'drill')).toHaveLength(1);
  expect(result.during!.filter((row: any) => row.kind === 'source-alarm')).toHaveLength(1);
  expect(result.after!.filter((row: any) => row.kind === 'drill')).toHaveLength(0);
  expect(result.after!.filter((row: any) => row.kind === 'source-alarm')).toHaveLength(1);
  expect(result.alarms).toEqual({ active: true, drill: false, source: true });
  expect(result.history!.some((row: any) => row.kind === 'drill' && !row.active)).toBe(true);
});

test('烟感自检单独标注，完成后保留自检前已有异常，本会话已读不改状态', async ({ page }) => {
  await fixture(page);
  const before = await page.evaluate(() => {
    const { store, register, MockTwinSource } = (window as any).__eventStore;
    register('smoke', 'smokeDetector');
    const source = new MockTwinSource(); store.bindSource(source); source.start();
    (window as any).__eventStore.source = source;
    if (!store.events) return { available: false };
    store.setState('smoke', { status: 'warning' });
    source.command({ type: 'smoke.test', id: 'smoke' });
    return { available: true, active: store.events.active };
  });
  expect(before.available).toBe(true);
  expect(before.active!.filter((row: any) => row.kind === 'test')).toHaveLength(1);
  expect(before.active!.filter((row: any) => row.kind === 'incident')).toHaveLength(1);
  expect(before.active!.find((row: any) => row.kind === 'incident')?.highestSeverity).toBe('warning');
  await page.clock.runFor(5001);
  const after = await page.evaluate(() => {
    const { store, source } = (window as any).__eventStore;
    const incident = store.events.active.find((row: any) => row.kind === 'incident');
    store.events.markRead(incident.id);
    source.stop();
    return { state: store.getState('smoke'), active: store.events.active, history: store.events.history };
  });
  expect(after.state.status).toBe('warning');
  expect(after.active.filter((row: any) => row.kind === 'test')).toHaveLength(0);
  expect(after.active.find((row: any) => row.kind === 'incident')).toMatchObject({ read: true, highestSeverity: 'warning' });
  expect(after.history.some((row: any) => row.kind === 'test' && !row.active)).toBe(true);
});

test('事件订阅在完整状态提交后通知，回调切源不会留下旧同步元数据', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const { store, register, MockTwinSource } = (window as any).__eventStore;
    register('light');
    const first = new MockTwinSource(); store.bindSource(first); first.start();
    let snapshot: any;
    store.events.onChange((event: any) => {
      if (event.kind !== 'incident') return;
      snapshot = store.getFreshness('light');
      store.bindSource({ label: 'new source', kind: 'rest', command() {}, injectAlarm() {}, start() {}, stop() {}, onEvent() {} });
    });
    store.setState('light', { status: 'alarm' });
    return { snapshot, state: store.getState('light') ?? null, freshness: store.getFreshness('light') };
  });
  expect(result.snapshot.synced).toBe(true);
  expect(result.state).toBeNull();
  expect(result.freshness).toEqual({ synced: false, stale: false });
});

for (const status of ['alarm', 'online'] as const) {
  test(`显式${status}状态被同步metrics补丁继承时仍发布原状态证据`, async ({ page }) => {
    await fixture(page);
    const result = await page.evaluate(status => {
      const { store, register } = (window as any).__eventStore;
      register('light');
      if (status === 'online') store.setState('light', { status: 'warning' });
      let nested = false;
      const off = store.on('light', () => {
        if (nested) return;
        nested = true;
        store.setState('light', { metrics: { nested: 1 } });
      });
      store.setState('light', { status });
      off();
      return { state: store.getState('light'), active: store.events.active, history: store.events.history };
    }, status);
    expect(result.state).toMatchObject({ status, metrics: { nested: 1 } });
    expect(result.active).toHaveLength(status === 'alarm' ? 1 : 0);
    expect(result.history).toHaveLength(status === 'online' ? 1 : 0);
    if (status === 'alarm') expect(result.active[0]).toMatchObject({ assetId: 'light', severity: 'alarm' });
    else expect(result.history[0]).toMatchObject({ assetId: 'light', active: false });
  });
}

for (const status of ['alarm', 'online'] as const) {
  test(`同步显式${status}写入优先于外层模拟状态证据`, async ({ page }) => {
    await fixture(page);
    const result = await page.evaluate(status => {
      const { store, register } = (window as any).__eventStore;
      register('smoke', 'smokeDetector');
      let nested = false;
      const off = store.on('smoke', () => {
        if (nested) return;
        nested = true;
        store.setState('smoke', { status });
      });
      store.setState('smoke', { status: 'alarm' }, 'mock-test');
      off();
      return { state: store.getState('smoke'), active: store.events.active, history: store.events.history };
    }, status);
    expect(result.state.status).toBe(status);
    expect(result.active).toHaveLength(status === 'alarm' ? 1 : 0);
    expect(result.active.every((row: any) => row.kind === 'incident')).toBe(true);
    expect(result.history).toHaveLength(0);
  });
}

test('同步切源且状态修订号未变化时不发布旧源状态证据', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const { store, register, MockTwinSource } = (window as any).__eventStore;
    register('light');
    store.bindSource(new MockTwinSource());
    let nested = false;
    const off = store.on('light', () => {
      if (nested) return;
      nested = true;
      store.bindSource(new MockTwinSource());
    });
    store.setState('light', { status: 'alarm' });
    off();
    return {
      revision: store.getStatusRevision('light'), state: store.getState('light') ?? null,
      freshness: store.getFreshness('light'), active: store.events.active, history: store.events.history
    };
  });
  expect(result.revision).toBe(1);
  expect(result.state).toBeNull();
  expect(result.freshness).toEqual({ synced: false, stale: false });
  expect(result.active).toHaveLength(0);
  expect(result.history).toHaveLength(0);
});

test('活动事件发布时全局演练标志已提交', async ({ page }) => {
  await fixture(page);
  const snapshots = await page.evaluate(() => {
    const { store } = (window as any).__eventStore;
    const snapshots: any[] = [];
    store.events.onChange((row: any) => {
      if (row.kind === 'drill') snapshots.push({ active: row.active, drill: store.drillActive, alarm: store.alarmActive });
    });
    store.applyEvent({ kind: 'alarm', on: true, context: 'mock-drill' });
    store.applyEvent({ kind: 'alarm', on: false, context: 'mock-drill' });
    return snapshots;
  });
  expect(snapshots).toEqual([
    { active: true, drill: true, alarm: true },
    { active: false, drill: false, alarm: false }
  ]);
});

test('部分遥测继承在线不能解除独立异常，只有显式正常状态可以恢复', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const { store, register } = (window as any).__eventStore;
    register('light');
    store.setState('light', { status: 'warning' });
    store.setState('light', { status: 'online' }, 'mock-drill');
    store.setState('light', { on: true });
    const active = store.events.active;
    store.setState('light', { status: 'online' });
    return { active, after: store.events.active };
  });
  expect(result.active).toHaveLength(1);
  expect(result.after).toHaveLength(0);
});

test('演练结束恢复模拟前的独立异常而不是伪造全部在线', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const { store, register, MockTwinSource } = (window as any).__eventStore;
    register('exit', 'exitSign');
    const source = new MockTwinSource(); store.bindSource(source); source.start();
    store.setState('exit', { status: 'warning' });
    source.injectAlarm(true);
    source.injectAlarm(false);
    source.stop();
    return { state: store.getState('exit'), incidents: store.events.active.filter((row: any) => row.kind === 'incident') };
  });
  expect(result.state.status).toBe('warning');
  expect(result.incidents).toHaveLength(1);
  expect(result.incidents[0].highestSeverity).toBe('warning');
});

test('store日志走单一会话历史且历史满额不淘汰活动记录', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const { store, register } = (window as any).__eventStore;
    register('light');
    if (!store.events) return { available: false };
    store.setState('light', { status: 'alarm' });
    for (let i = 0; i < 260; i++) store.applyEvent({ kind: 'log', text: `log-${i}` });
    return { available: true, active: store.events.active, history: store.events.history };
  });
  expect(result.available).toBe(true);
  expect(result.active).toHaveLength(1);
  expect(result.history).toHaveLength(200);
  expect(result.history!.filter((row: any) => row.title === 'log-259')).toHaveLength(1);
});
