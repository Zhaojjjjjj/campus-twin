import { test, expect, type Page } from '@playwright/test';

// Playwright owns a fresh headless page/context; no user browser or CDP connection.
async function fixture(page: Page) {
  await page.route('**/__data-boundaries-fixture', route => route.fulfill({
    contentType: 'text/html', body: '<!doctype html><html lang="zh-CN"><body>data boundaries fixture</body></html>'
  }));
  await page.goto('/__data-boundaries-fixture');
  await page.clock.install({ time: 1700000000000 });
  await page.clock.pauseAt(1700000000000);
  await page.evaluate(async () => {
    // Use the actual transformed dependency URL, including Vite HMR's timestamp,
    // so a concurrently edited store is not imported as a second singleton.
    const transformed = await (await fetch('/src/data/remoteSource.ts')).text();
    const storeUrl = transformed.match(/from ["']([^"']*\/src\/data\/store\.ts[^"']*)["']/)?.[1] ?? '/src/data/store.ts';
    const { store } = await import(/* @vite-ignore */ storeUrl);
    const { RestTwinSource } = await import('/src/data/remoteSource.ts');
    const { MockTwinSource } = await import('/src/data/mockSource.ts');
    const register = (type: string, id = type) => {
      store.register({ id, type: type as any, name: id, buildingId: 'A', buildingName: 'A座', floorIdx: 0,
        meta: type === 'elevator' ? { floors: 3, floorH: 3.8 } : {} });
    };
    Math.random = () => 0.5;
    (window as any).__boundaries = { store, RestTwinSource, MockTwinSource, register };
  });
}

async function startElevator(page: Page) {
  await fixture(page);
  await page.evaluate(() => {
    const d = (window as any).__boundaries;
    d.register('elevator');
    d.source = new d.MockTwinSource();
    d.store.bindSource(d.source);
    d.source.start();
  });
}

async function telemetry(page: Page) {
  return page.evaluate(() => ({ ...(window as any).__boundaries.store.elevatorTel.get('elevator') }));
}

test('mock recall at the current position does not strand the elevator moving', async ({ page }) => {
  await startElevator(page);
  await page.evaluate(() => {
    const d = (window as any).__boundaries;
    d.source.command({ type: 'elevator.call', id: 'elevator', floor: 3 });
    // Recall before the first movement tick: the new target equals the current y.
    d.source.injectAlarm(true);
  });
  await page.clock.runFor(1000);
  const recalled = await telemetry(page);
  expect(recalled.y).toBeCloseTo(0.3, 6);
  expect(recalled.targetFloor).toBe(1);
  expect(recalled.status).not.toBe('moving');
  await page.clock.runFor(7000);
  expect((await telemetry(page)).status).toBe('idle');
  await page.evaluate(() => (window as any).__boundaries.source.stop());
});

test('mock recall closes open doors before moving away from the floor', async ({ page }) => {
  await startElevator(page);
  await page.evaluate(() => (window as any).__boundaries.source.command({ type: 'elevator.call', id: 'elevator', floor: 2 }));
  await page.clock.runFor(3000);
  const before = await telemetry(page);
  expect(before).toMatchObject({ floor: 2, status: 'doors', door: 1 });
  await page.evaluate(() => (window as any).__boundaries.source.injectAlarm(true));
  const samples = [];
  for (let i = 0; i < 6; i++) {
    await page.clock.runFor(1000);
    samples.push(await telemetry(page));
  }
  let previousY = before.y;
  for (const sample of samples) {
    if (sample.status === 'moving' || Math.abs(sample.y - previousY) > 0.0001) expect(sample.door).toBe(0);
    previousY = sample.y;
  }
  expect(samples.some(sample => sample.y < before.y)).toBe(true);
  expect(samples.at(-1)?.y).toBeCloseTo(0.3, 6);
  expect(samples.at(-1)?.targetFloor).toBe(1);
  await page.evaluate(() => (window as any).__boundaries.source.stop());
});

test('mock manual calls cannot override the 1F recall until the drill ends', async ({ page }) => {
  await startElevator(page);
  const receipt = await page.evaluate(() => {
    const d = (window as any).__boundaries;
    d.source.injectAlarm(true);
    return d.source.command({ type: 'elevator.call', id: 'elevator', floor: 3 });
  });
  expect(receipt).toMatchObject({ status: 'failed' });
  expect(receipt.reason).toContain('演练');
  await page.clock.runFor(2000);
  expect(await telemetry(page)).toMatchObject({ y: 0.3, floor: 1, targetFloor: 1, status: 'idle', door: 0 });
  const resumed = await page.evaluate(() => {
    const d = (window as any).__boundaries;
    d.source.injectAlarm(false);
    return d.source.command({ type: 'elevator.call', id: 'elevator', floor: 3 });
  });
  expect(resumed).toEqual({ status: 'simulated' });
  await page.clock.runFor(1000);
  expect(await telemetry(page)).toMatchObject({ targetFloor: 3, status: 'moving', door: 0 });
  await page.evaluate(() => (window as any).__boundaries.source.stop());
});

test('REST mixed snapshots keep valid records and report malformed records as degraded', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const d = (window as any).__boundaries;
    d.register('light'); d.register('door'); d.register('light', 'bad'); d.register('door', 'wrongType');
    d.logs = []; d.requests = 0;
    const snapshots = [
      { states: {
        bad: { on: 'private-payload' },
        light: { status: 'online', on: false, ts: 42 },
        '': { status: 'alarm' },
        door: { status: 'online', open: true },
        wrongType: { on: true },
        missing: { status: 'alarm' }
      } },
      { states: { light: { status: 'online', on: true, ts: 43 } } }
    ];
    window.fetch = (async () => { d.requests++; return new Response(JSON.stringify(snapshots.shift())); }) as any;
    d.source = new d.RestTwinSource('/fixture', 1000);
    d.store.bindSource(d.source);
    d.store.onLog((text: string) => d.logs.push(text));
    d.source.start();
  });
  await expect.poll(() => page.evaluate(() => (window as any).__boundaries.source.health.status)).toBe('degraded');
  const mixed = await page.evaluate(() => {
    const d = (window as any).__boundaries;
    return { light: d.store.getState('light') ?? null, door: d.store.getState('door') ?? null,
      bad: d.store.getState('bad') ?? null, wrongType: d.store.getState('wrongType') ?? null,
      missing: d.store.getState('missing') ?? null, logs: d.logs };
  });
  expect(mixed.light).toEqual({ status: 'online', on: false, ts: 42 });
  expect(mixed.door).toEqual({ status: 'online', open: true });
  expect(mixed.bad).toBeNull();
  expect(mixed.wrongType).toBeNull();
  expect(mixed.missing).toBeNull();
  expect(mixed.logs.length).toBeGreaterThan(0);
  expect(mixed.logs.length).toBeLessThanOrEqual(2);
  expect(mixed.logs.every((text: string) => text.length <= 240 && !text.includes('private-payload'))).toBe(true);
  await page.clock.runFor(1000);
  await expect.poll(() => page.evaluate(() => (window as any).__boundaries.source.health.status)).toBe('connected');
  const recovered = await page.evaluate(() => {
    const d = (window as any).__boundaries;
    const result = { requests: d.requests, light: d.store.getState('light'), door: d.store.getState('door') };
    d.source.stop(); return result;
  });
  expect(recovered.requests).toBe(2);
  expect(recovered.light).toEqual({ status: 'online', on: true, ts: 43 });
  expect(recovered.door).toEqual(mixed.door);
});

test('snapshot validation rejects invalid envelopes but isolates each malformed record', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(async () => {
    const { validateSnapshot } = await import('/src/data/validation.ts');
    const reasons: string[] = [];
    const mixed = validateSnapshot({ states: {
      bad: { status: 'unknown' }, good: { status: 'online', on: true }, empty: {}, nan: { metrics: { value: NaN } }
    } }, (reason: string) => reasons.push(reason));
    const invalid = [null, [], {}, { states: [] }, { states: null }, { states: 1 },
      { states: Object.fromEntries(Array.from({ length: 20001 }, (_, i) => [String(i), { status: 'online' }])) }]
      .map(input => validateSnapshot(input).ok);
    return { mixed, reasons, invalid, empty: validateSnapshot({ states: {} }) };
  });
  expect(result.mixed).toEqual({ ok: true, value: [{ kind: 'state', id: 'good', state: { status: 'online', on: true } }] });
  expect(result.reasons).toHaveLength(3);
  expect(result.invalid).toEqual(Array(7).fill(false));
  expect(result.empty).toEqual({ ok: true, value: [] });
});

test('REST reads UTF-8 snapshot chunks without calling response.json', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const d = (window as any).__boundaries;
    d.register('sensor'); d.jsonCalls = 0;
    const text = JSON.stringify({ states: { sensor: { status: 'online', metrics: { 温度: 23.5, 单位: '摄氏度' } } } });
    const bytes = new TextEncoder().encode(text);
    let offset = 0;
    const response = new Response(new ReadableStream({
      pull(controller) {
        if (offset === bytes.length) controller.close();
        else controller.enqueue(bytes.subarray(offset, ++offset));
      }
    }));
    response.json = async () => { d.jsonCalls++; return JSON.parse(text); };
    window.fetch = (async () => response) as any;
    d.source = new d.RestTwinSource('/fixture');
    d.store.bindSource(d.source); d.source.start();
  });
  await expect.poll(() => page.evaluate(() => (window as any).__boundaries.source.health.status)).toBe('connected');
  const result = await page.evaluate(() => {
    const d = (window as any).__boundaries;
    d.source.stop(); return { jsonCalls: d.jsonCalls, state: d.store.getState('sensor') };
  });
  expect(result.jsonCalls).toBe(0);
  expect(result.state).toEqual({ status: 'online', metrics: { 温度: 23.5, 单位: '摄氏度' } });
});

test('REST rejects snapshot streams over the 2 MiB byte budget and cancels unread bytes', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const d = (window as any).__boundaries;
    d.register('light'); d.canceled = 0; d.bytesPulled = 0;
    // Fewer than 2 Mi characters, but more than 2 MiB of UTF-8 bytes.
    const text = JSON.stringify({ states: { light: { status: 'alarm' } }, padding: '中'.repeat(800000) });
    const bytes = new TextEncoder().encode(text);
    d.totalBytes = bytes.length;
    const response = new Response(new ReadableStream({
      pull(controller) {
        if (d.bytesPulled === bytes.length) { controller.close(); return; }
        const end = Math.min(bytes.length, d.bytesPulled + 65536);
        controller.enqueue(bytes.subarray(d.bytesPulled, end));
        d.bytesPulled = end;
      },
      cancel() { d.canceled++; }
    }), { headers: { 'Content-Length': '12' } }); // A forged length must not bypass the actual byte count.
    window.fetch = (async (_url: string, init: RequestInit) => { d.signal = init.signal; return response; }) as any;
    d.source = new d.RestTwinSource('/fixture');
    d.store.bindSource(d.source); d.source.start();
  });
  await expect.poll(() => page.evaluate(() => (window as any).__boundaries.source.health.status)).toBe('degraded');
  const result = await page.evaluate(() => {
    const d = (window as any).__boundaries;
    const result = { state: d.store.getState('light') ?? null, health: d.source.health, canceled: d.canceled,
      bytesPulled: d.bytesPulled, totalBytes: d.totalBytes, aborted: d.signal.aborted };
    d.source.stop(); return result;
  });
  expect(result.state).toBeNull();
  expect(result.health.error).toContain('2 MiB');
  expect(result.canceled).toBe(1);
  expect(result.bytesPulled).toBeLessThan(result.totalBytes);
  expect(result.aborted).toBe(true);
});

test('REST accepts a complete snapshot exactly at the 2 MiB byte budget', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const d = (window as any).__boundaries;
    d.register('light');
    const prefix = '{"states":{"light":{"status":"online","on":false}},"padding":"';
    const text = prefix + ' '.repeat(2 * 1024 * 1024 - prefix.length - 2) + '"}';
    const bytes = new TextEncoder().encode(text);
    d.totalBytes = bytes.length;
    let offset = 0;
    window.fetch = (async () => new Response(new ReadableStream({
      pull(controller) {
        if (offset === bytes.length) { controller.close(); return; }
        const end = Math.min(bytes.length, offset + 65536);
        controller.enqueue(bytes.subarray(offset, end)); offset = end;
      }
    }))) as any;
    d.source = new d.RestTwinSource('/fixture');
    d.store.bindSource(d.source); d.source.start();
  });
  await expect.poll(() => page.evaluate(() => (window as any).__boundaries.source.health.status)).toBe('connected');
  const result = await page.evaluate(() => {
    const d = (window as any).__boundaries;
    d.source.stop(); return { totalBytes: d.totalBytes, state: d.store.getState('light') };
  });
  expect(result.totalBytes).toBe(2 * 1024 * 1024);
  expect(result.state).toEqual({ status: 'online', on: false });
});

for (const action of ['stop', 'timeout'] as const) {
  test(`REST ${action} cancels a locked snapshot stream even when fetch ignores AbortSignal`, async ({ page }) => {
    await fixture(page);
    await page.evaluate(() => {
      const d = (window as any).__boundaries;
      d.register('light'); d.canceled = 0; d.requests = 0;
      const response = new Response(new ReadableStream({
        start(controller) { controller.enqueue(new TextEncoder().encode('{"states":')); },
        cancel() { d.canceled++; }
      }));
      d.response = response;
      window.fetch = (async (_url: string, init: RequestInit) => {
        d.requests++;
        if (d.requests > 1) return new Response('{"states":{"light":{"status":"online"}}}');
        d.signal = init.signal; return response;
      }) as any;
      d.source = new d.RestTwinSource('/fixture', 1000, 1000);
      d.store.bindSource(d.source); d.source.start();
    });
    await expect.poll(() => page.evaluate(() => (window as any).__boundaries.response.body.locked)).toBe(true);
    if (action === 'stop') await page.evaluate(() => (window as any).__boundaries.source.stop());
    else await page.clock.runFor(1001);
    await expect.poll(() => page.evaluate(() => (window as any).__boundaries.canceled)).toBe(1);
    const canceled = await page.evaluate(() => {
      const d = (window as any).__boundaries;
      return { health: d.source.health, aborted: d.signal.aborted, state: d.store.getState('light') ?? null };
    });
    expect(canceled.aborted).toBe(true);
    expect(canceled.state).toBeNull();
    expect(canceled.health.status).toBe(action === 'stop' ? 'stopped' : 'degraded');
    if (action === 'stop') {
      await page.clock.runFor(5000);
      expect(await page.evaluate(() => (window as any).__boundaries.requests)).toBe(1);
    } else {
      expect(canceled.health.error).toContain('超时');
      await page.clock.runFor(1000);
      await expect.poll(() => page.evaluate(() => (window as any).__boundaries.source.health.status)).toBe('connected');
      expect(await page.evaluate(() => (window as any).__boundaries.requests)).toBe(2);
      expect(await page.evaluate(() => (window as any).__boundaries.store.getState('light'))).toEqual({ status: 'online' });
      await page.evaluate(() => (window as any).__boundaries.source.stop());
    }
  });
}

type RecoveryOperation = 'drill' | 'self-test';

async function prepareRecovery(page: Page, operation: RecoveryOperation) {
  await fixture(page);
  await page.evaluate(operation => {
    const d = (window as any).__boundaries;
    d.register(operation === 'drill' ? 'exitSign' : 'smokeDetector', 'target');
    d.source = new d.MockTwinSource();
    d.store.bindSource(d.source); d.source.start();
    d.beginRecovery = () => operation === 'drill'
      ? d.source.injectAlarm(true)
      : d.source.command({ type: 'smoke.test', id: 'target' });
  }, operation);
}

async function finishRecovery(page: Page, operation: RecoveryOperation) {
  if (operation === 'drill') await page.evaluate(() => (window as any).__boundaries.source.injectAlarm(false));
  else await page.clock.runFor(5001);
}

for (const operation of ['drill', 'self-test'] as const) {
  test(`mock ${operation} recovery ownership yields to an independent same-value alarm`, async ({ page }) => {
    await prepareRecovery(page, operation);
    const incidentId = await page.evaluate(() => {
      const d = (window as any).__boundaries;
      d.beginRecovery();
      d.store.setState('target', { status: 'alarm' });
      return d.store.events.active.find((event: any) => event.kind === 'incident' && event.assetId === 'target')?.id;
    });
    expect(incidentId).toBeTruthy();
    await finishRecovery(page, operation);
    const after = await page.evaluate(() => {
      const d = (window as any).__boundaries;
      d.source.stop();
      return { status: d.store.getState('target').status, incidents: d.store.events.active.filter((event: any) => event.kind === 'incident') };
    });
    expect(after.status).toBe('alarm');
    expect(after.incidents).toEqual([expect.objectContaining({ id: incidentId, assetId: 'target', active: true })]);
  });

  test(`mock ${operation} recovery ownership ignores metrics-only writes`, async ({ page }) => {
    await prepareRecovery(page, operation);
    await page.evaluate(() => {
      const d = (window as any).__boundaries;
      d.beginRecovery();
      d.store.setState('target', { metrics: { sample: 23 } });
    });
    await finishRecovery(page, operation);
    const after = await page.evaluate(() => {
      const d = (window as any).__boundaries;
      d.source.stop();
      return { state: d.store.getState('target'), active: d.store.events.active };
    });
    expect(after.state).toMatchObject({ status: 'online', metrics: { sample: 23 } });
    expect(after.active).toEqual([]);
  });

  test(`mock ${operation} recovery ownership is not reacquired after an independent alarm`, async ({ page }) => {
    await prepareRecovery(page, operation);
    await page.evaluate(() => {
      const d = (window as any).__boundaries;
      d.beginRecovery();
      d.store.setState('target', { status: 'alarm' });
      d.beginRecovery();
    });
    await finishRecovery(page, operation);
    const after = await page.evaluate(() => {
      const d = (window as any).__boundaries;
      d.source.stop();
      return { status: d.store.getState('target').status, incidents: d.store.events.active.filter((event: any) => event.kind === 'incident') };
    });
    expect(after.status).toBe('alarm');
    expect(after.incidents).toEqual([expect.objectContaining({ assetId: 'target', active: true })]);
  });

  test(`mock ${operation} recovery ownership cannot claim a callback's independent alarm`, async ({ page }) => {
    await prepareRecovery(page, operation);
    await page.evaluate(() => {
      const d = (window as any).__boundaries;
      const off = d.store.on('target', (state: any) => {
        if (state.status !== 'alarm') return;
        off();
        d.store.setState('target', { status: 'alarm' });
      });
      d.beginRecovery();
    });
    await finishRecovery(page, operation);
    const after = await page.evaluate(() => {
      const d = (window as any).__boundaries;
      d.source.stop();
      return { status: d.store.getState('target').status, incidents: d.store.events.active.filter((event: any) => event.kind === 'incident') };
    });
    expect(after.status).toBe('alarm');
    expect(after.incidents).toEqual([expect.objectContaining({ assetId: 'target', active: true })]);
  });
}
