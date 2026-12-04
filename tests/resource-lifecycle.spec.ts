import { test, expect, type Page } from '@playwright/test';
import type * as Three from 'three';
import type { Engine } from '../src/core/engine';
import type { PropHandle } from '../src/world/props';

type CancellableProp = PropHandle & { cancelDemo?(): void };
type DisposalCounts = { geometries: number; materials: number; textures: number };
type FrameControl = {
  pending: Map<number, FrameRequestCallback>;
  cancelled: number[];
  advance(ms: number): void;
  flush(): void;
  frame(): Promise<void>;
  restore(): void;
};

declare global {
  interface Window {
    __resources: {
      THREE: typeof Three;
      props: typeof import('../src/world/props');
      buildFloor: typeof import('../src/world/floor').buildFloor;
      createEngine: typeof import('../src/core/engine').createEngine;
      initPicking: typeof import('../src/core/interact').initPicking;
      campus: typeof import('../src/config/campus').CAMPUS;
      frames(): FrameControl;
      observe(roots: Three.Object3D[]): DisposalCounts;
      sprays(handle: PropHandle): Three.Points<Three.BufferGeometry, Three.PointsMaterial>[];
    };
  }
}

async function fixture(page: Page) {
  await page.route('**/__resource-lifecycle-fixture', route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><html><body style="margin:0"><div style="width:320px;height:240px"><canvas style="width:320px;height:240px"></canvas></div></body></html>'
  }));
  await page.goto('/__resource-lifecycle-fixture');
  await page.evaluate(async () => {
    // Use the authored modules' Vite Three instance for real geometry, rendering and raycasting.
    const THREE = await import('/node_modules/.vite/deps/three.js');
    const props = await import('/src/world/props.ts');
    const { buildFloor } = await import('/src/world/floor.ts');
    const { createEngine } = await import('/src/core/engine.ts');
    const { initPicking } = await import('/src/core/interact.ts');
    const { CAMPUS } = await import('/src/config/campus.ts');
    window.__resources = {
      THREE, props, buildFloor, createEngine, initPicking, campus: CAMPUS,
      // Only browser scheduling/time is controlled; production animations and resources remain real.
      frames() {
        const nativeRequest = window.requestAnimationFrame.bind(window);
        const nativeCancel = window.cancelAnimationFrame.bind(window);
        const nowDescriptor = Object.getOwnPropertyDescriptor(performance, 'now');
        const pending = new Map<number, FrameRequestCallback>();
        const cancelled: number[] = [];
        let now = 1000, nextId = 1;
        window.requestAnimationFrame = callback => { const id = nextId++; pending.set(id, callback); return id; };
        window.cancelAnimationFrame = id => { cancelled.push(id); pending.delete(id); };
        Object.defineProperty(performance, 'now', { configurable: true, value: () => now });
        return {
          pending, cancelled,
          advance(ms) { now += ms; },
          flush() {
            for (const [id, callback] of [...pending]) {
              if (pending.delete(id)) callback(now);
            }
          },
          frame: () => new Promise<void>(resolve => nativeRequest(() => resolve())),
          restore() {
            window.requestAnimationFrame = nativeRequest;
            window.cancelAnimationFrame = nativeCancel;
            if (nowDescriptor) Object.defineProperty(performance, 'now', nowDescriptor);
            else Reflect.deleteProperty(performance, 'now');
          }
        };
      },
      observe(roots) {
        const counts: DisposalCounts = { geometries: 0, materials: 0, textures: 0 };
        const seen = new Set<Three.BufferGeometry | Three.Material | Three.Texture>();
        const watch = (resource: Three.BufferGeometry | Three.Material | Three.Texture, key: keyof DisposalCounts) => {
          if (seen.has(resource)) return;
          seen.add(resource);
          resource.addEventListener('dispose', () => { counts[key]++; });
        };
        for (const root of roots) root.traverse(object => {
          const mesh = object as Three.Mesh;
          if (mesh.geometry) watch(mesh.geometry, 'geometries');
          const materials = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : [];
          for (const material of materials) {
            watch(material, 'materials');
            for (const value of Object.values(material)) if (value instanceof THREE.Texture) watch(value, 'textures');
          }
        });
        return counts;
      },
      sprays: handle => handle.object.children.filter(object => object instanceof THREE.Points) as Three.Points<Three.BufferGeometry, Three.PointsMaterial>[]
    };
  });
}

test('重复喷射只替换本实例的当前效果，取消幂等且不释放常驻或共享资源', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const f = window.__resources, frames = f.frames();
    const first: CancellableProp = f.props.makeFireExtinguisher(new f.THREE.Vector3());
    const second: CancellableProp = f.props.makeFireExtinguisher(new f.THREE.Vector3(1, 0, 0));
    const resident = f.observe([first.object, second.object]);
    try {
      first.demo!(); second.demo!();
      const old = f.sprays(first)[0], other = f.sprays(second)[0];
      const oldDisposed = f.observe([old]), otherDisposed = f.observe([other]);
      const oldFrame = [...frames.pending.keys()][0];
      first.demo!();
      const replacement = f.sprays(first).at(-1)!;
      const replacementDisposed = f.observe([replacement]);
      const repeated = {
        first: f.sprays(first).length, second: f.sprays(second).length,
        oldDisposed: { ...oldDisposed }, otherDisposed: { ...otherDisposed },
        oldFrameCancelled: frames.cancelled.includes(oldFrame), pending: frames.pending.size
      };
      first.cancelDemo?.(); first.cancelDemo?.();
      const cancelled = { first: f.sprays(first).length, second: f.sprays(second).length, pending: frames.pending.size, replacementDisposed: { ...replacementDisposed }, otherDisposed: { ...otherDisposed } };
      second.cancelDemo?.(); second.cancelDemo?.();
      return { hasCancel: typeof first.cancelDemo, repeated, cancelled, final: { pending: frames.pending.size, second: f.sprays(second).length, otherDisposed }, resident };
    } finally { first.cancelDemo?.(); second.cancelDemo?.(); frames.restore(); }
  });
  expect(result.repeated).toEqual({ first: 1, second: 1, oldDisposed: { geometries: 1, materials: 1, textures: 0 }, otherDisposed: { geometries: 0, materials: 0, textures: 0 }, oldFrameCancelled: true, pending: 2 });
  expect(result.hasCancel).toBe('function');
  expect(result.cancelled).toEqual({ first: 0, second: 1, pending: 1, replacementDisposed: { geometries: 1, materials: 1, textures: 0 }, otherDisposed: { geometries: 0, materials: 0, textures: 0 } });
  expect(result.final).toEqual({ pending: 0, second: 0, otherDisposed: { geometries: 1, materials: 1, textures: 0 } });
  expect(result.resident).toEqual({ geometries: 0, materials: 0, textures: 0 });
});

test('取消后的旧RAF回调既不修改已释放顶点，也不能结束新喷射', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const f = window.__resources, frames = f.frames();
    const handle: CancellableProp = f.props.makeFireExtinguisher(new f.THREE.Vector3());
    try {
      handle.demo!();
      const old = f.sprays(handle)[0], disposed = f.observe([old]);
      const stale = [...frames.pending.values()][0];
      handle.cancelDemo?.(); handle.cancelDemo?.();
      const positions = old.geometry.getAttribute('position') as Three.BufferAttribute;
      const version = positions.version, values = Array.from(positions.array);
      handle.demo!();
      const current = f.sprays(handle).at(-1)!;
      const currentDisposed = f.observe([current]);
      const pending = [...frames.pending.keys()];
      frames.advance(16); stale(1016);
      frames.advance(2000); stale(3016);
      return {
        oldUnchanged: positions.version === version && Array.from(positions.array).every((value, index) => value === values[index]),
        pendingUnchanged: JSON.stringify([...frames.pending.keys()]) === JSON.stringify(pending),
        currentAttached: current.parent === handle.object, currentCount: f.sprays(handle).length,
        disposed: { ...disposed }, currentDisposed: { ...currentDisposed }
      };
    } finally { handle.cancelDemo?.(); frames.restore(); }
  });
  expect(result).toEqual({ oldUnchanged: true, pendingUnchanged: true, currentAttached: true, currentCount: 1, disposed: { geometries: 1, materials: 1, textures: 0 }, currentDisposed: { geometries: 0, materials: 0, textures: 0 } });
});

test('1600ms自然结束与随后重复取消共用一次清理，结束回调不可复活效果', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const f = window.__resources, frames = f.frames();
    const handle: CancellableProp = f.props.makeFireExtinguisher(new f.THREE.Vector3());
    try {
      handle.demo!();
      const spray = f.sprays(handle)[0], disposed = f.observe([spray]);
      const callback = [...frames.pending.values()][0];
      frames.advance(1599); frames.flush();
      const beforeEnd = { count: f.sprays(handle).length, disposed: { ...disposed } };
      frames.advance(2); frames.flush();
      const positions = spray.geometry.getAttribute('position') as Three.BufferAttribute;
      const version = positions.version;
      callback(2601); handle.cancelDemo?.(); handle.cancelDemo?.();
      return { beforeEnd, afterEnd: { count: f.sprays(handle).length, pending: frames.pending.size, disposed, staleInert: positions.version === version } };
    } finally { handle.cancelDemo?.(); frames.restore(); }
  });
  expect(result.beforeEnd).toEqual({ count: 1, disposed: { geometries: 0, materials: 0, textures: 0 } });
  expect(result.afterEnd).toEqual({ count: 0, pending: 0, disposed: { geometries: 1, materials: 1, textures: 0 }, staleInert: true });
});

test('楼层停用取消所有自有喷射，包括已停用楼层的新演示，不影响另一楼层与缓存', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const f = window.__resources, frames = f.frames();
    const floor = f.buildFloor(f.campus.buildings[0], 2), other = f.buildFloor(f.campus.buildings[0], 3);
    const handles = floor.assets.filter(asset => asset.info.type === 'fireExtinguisher').map(asset => asset.handle as CancellableProp);
    const otherHandle = other.assets.find(asset => asset.info.type === 'fireExtinguisher')!.handle as CancellableProp;
    const resident = f.observe([floor.group, other.group]);
    try {
      floor.setActive(true); other.setActive(true);
      handles.forEach(handle => handle.demo!()); otherHandle.demo!();
      const disposed = f.observe(handles.flatMap(handle => f.sprays(handle)));
      const otherDisposed = f.observe(f.sprays(otherHandle));
      floor.setActive(false); floor.setActive(false);
      const inactive = { own: handles.reduce((sum, handle) => sum + f.sprays(handle).length, 0), other: f.sprays(otherHandle).length, pending: frames.pending.size, disposed: { ...disposed }, otherDisposed: { ...otherDisposed } };
      handles[0].demo!();
      const restartedDisposed = f.observe(f.sprays(handles[0]));
      floor.setActive(false);
      const stillInactive = { own: handles.reduce((sum, handle) => sum + f.sprays(handle).length, 0), pending: frames.pending.size, disposed: { ...restartedDisposed } };
      floor.setActive(true);
      return { count: handles.length, inactive, stillInactive, resident, reactivatedSprays: handles.reduce((sum, handle) => sum + f.sprays(handle).length, 0), lighting: floor.interior.visible };
    } finally { handles.forEach(handle => handle.cancelDemo?.()); otherHandle.cancelDemo?.(); frames.restore(); }
  });
  expect(result.count).toBeGreaterThan(1);
  expect(result.inactive).toEqual({ own: 0, other: 1, pending: 1, disposed: { geometries: result.count, materials: result.count, textures: 0 }, otherDisposed: { geometries: 0, materials: 0, textures: 0 } });
  expect(result.stillInactive).toEqual({ own: 0, pending: 1, disposed: { geometries: 1, materials: 1, textures: 0 } });
  expect(result.resident).toEqual({ geometries: 0, materials: 0, textures: 0 });
  expect(result.reactivatedSprays).toBe(0);
  expect(result.lighting).toBe(true);
});

test('真实渲染后的双实例喷射自然结束回到WebGL资源基线，重复周期保持平台', async ({ page }, testInfo) => {
  await fixture(page);
  const result = await page.evaluate(async () => {
    const f = window.__resources, THREE = f.THREE, frames = f.frames();
    const renderer = new THREE.WebGLRenderer({ canvas: document.querySelector('canvas')! });
    renderer.setSize(320, 240, false);
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(38, 4 / 3, .1, 30);
    camera.position.set(1, 1.4, 5); camera.lookAt(0, .4, 0);
    scene.add(new THREE.HemisphereLight(0xffffff, 0x555555, 2));
    const handles: CancellableProp[] = [-.5, .5].map(x => f.props.makeFireExtinguisher(new THREE.Vector3(x, 0, 0)));
    scene.add(...handles.map(handle => handle.object));
    const resident = f.observe(handles.map(handle => handle.object));
    const snapshot = () => ({ geometries: renderer.info.memory.geometries, textures: renderer.info.memory.textures });
    const render = async () => { renderer.render(scene, camera); await frames.frame(); };
    const cycles: { active: ReturnType<typeof snapshot>; ended: ReturnType<typeof snapshot>; rendered: number[]; renderPoints: number; remaining: number; pending: number; disposed: DisposalCounts }[] = [];
    try {
      await render(); await render();
      const baseline = snapshot();
      for (let cycle = 0; cycle < 5; cycle++) {
        handles.forEach(handle => handle.demo!());
        const sprays = handles.flatMap(handle => f.sprays(handle));
        const rendered = sprays.map(() => 0), disposed = f.observe(sprays);
        sprays.forEach((spray, index) => { spray.onAfterRender = () => { rendered[index]++; }; });
        await render();
        const active = snapshot(), renderPoints = renderer.info.render.points;
        frames.advance(1601); frames.flush();
        await render();
        handles.forEach(handle => { handle.cancelDemo?.(); handle.cancelDemo?.(); });
        cycles.push({ active, ended: snapshot(), rendered, renderPoints, remaining: handles.reduce((sum, handle) => sum + f.sprays(handle).length, 0), pending: frames.pending.size, disposed: { ...disposed } });
      }
      return { baseline, cycles, resident };
    } finally { handles.forEach(handle => handle.cancelDemo?.()); renderer.dispose(); frames.restore(); }
  });
  await testInfo.attach('rendered-resource-platform.json', { body: JSON.stringify(result, null, 2), contentType: 'application/json' });
  console.log('resource platform', JSON.stringify(result));
  expect(result.baseline.geometries).toBeGreaterThan(0);
  for (const cycle of result.cycles) {
    expect(cycle.rendered).toEqual([1, 1]);
    expect(cycle.renderPoints).toBeGreaterThan(0);
    expect(cycle.active).toEqual({ geometries: result.baseline.geometries + 2, textures: result.baseline.textures });
    expect(cycle.ended).toEqual(result.baseline);
    expect(cycle.remaining).toBe(0);
    expect(cycle.pending).toBe(0);
    expect(cycle.disposed).toEqual({ geometries: 2, materials: 2, textures: 0 });
  }
  expect(result.resident).toEqual({ geometries: 0, materials: 0, textures: 0 });
});

test('相同tick回调的两次注册拥有独立幂等退订，不影响其他订阅', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const f = window.__resources, frames = f.frames(), engine = f.createEngine(document.querySelector('canvas')!);
    let shared = 0, other = 0;
    try {
      const callback = () => { shared++; };
      const first = engine.onTick(callback) as unknown as (() => void) | undefined;
      const second = engine.onTick(callback) as unknown as (() => void) | undefined;
      engine.onTick(() => { other++; });
      frames.advance(16); frames.flush();
      const initial = { shared, other };
      first?.(); first?.();
      frames.advance(16); frames.flush();
      const firstRemoved = { shared, other };
      second?.(); second?.();
      frames.advance(16); frames.flush();
      return { returns: [typeof first, typeof second], independent: first !== second, initial, firstRemoved, bothRemoved: { shared, other } };
    } finally { engine.renderer.setAnimationLoop(null); engine.controls.dispose(); engine.renderer.dispose(); frames.restore(); }
  });
  expect(result.returns).toEqual(['function', 'function']);
  expect(result.independent).toBe(true);
  expect(result.initial).toEqual({ shared: 2, other: 1 });
  expect(result.firstRemoved).toEqual({ shared: 3, other: 2 });
  expect(result.bothRemoved).toEqual({ shared: 3, other: 3 });
});

test('tick内自退订和移除后续订阅不跳过其他回调，新订阅留待下一帧', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const f = window.__resources, frames = f.frames(), engine = f.createEngine(document.querySelector('canvas')!);
    const calls: string[] = [];
    let removeFirst: (() => void) | undefined, removeSecond: (() => void) | undefined;
    try {
      removeFirst = engine.onTick(() => {
        calls.push('first'); removeFirst?.(); removeSecond?.();
        engine.onTick(() => { calls.push('late'); });
      }) as unknown as (() => void) | undefined;
      removeSecond = engine.onTick(() => { calls.push('removed'); }) as unknown as (() => void) | undefined;
      engine.onTick(() => { calls.push('stable'); });
      frames.advance(16); frames.flush();
      const firstFrame = calls.splice(0);
      frames.advance(16); frames.flush();
      return { firstFrame, secondFrame: calls };
    } finally { engine.renderer.setAnimationLoop(null); engine.controls.dispose(); engine.renderer.dispose(); frames.restore(); }
  });
  expect(result).toEqual({ firstFrame: ['first', 'stable'], secondFrame: ['stable', 'late'] });
});

test('拾取cleanup仅移除自己的六类DOM监听和tick，保留其他实例与无关监听器', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const f = window.__resources, THREE = f.THREE, canvas = document.querySelector('canvas')!;
    const camera = new THREE.PerspectiveCamera(38, 4 / 3, .1, 20);
    camera.position.set(0, 0, 5); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
    mesh.userData.pick = { kind: 'asset', id: 'picked-asset' }; mesh.updateMatrixWorld();
    const ticks = new Set<(dt: number, t: number) => void>();
    // The fixture substitutes only the Engine host; the production raycaster/listeners remain real.
    const engine = { camera, renderer: { domElement: canvas }, onTick(callback: (dt: number, t: number) => void) { ticks.add(callback); return () => { ticks.delete(callback); }; } } as unknown as Engine;
    const types = ['pointermove', 'pointerdown', 'pointerup', 'dblclick', 'pointercancel', 'pointerleave'] as const;
    const unrelated: Record<string, number> = Object.fromEntries(types.map(type => [type, 0]));
    for (const type of types) canvas.addEventListener(type, () => { unrelated[type]++; });
    const additions: { type: string; listener: EventListenerOrEventListenerObject }[] = [];
    const removals: { type: string; listener: EventListenerOrEventListenerObject }[] = [];
    const add = canvas.addEventListener.bind(canvas), remove = canvas.removeEventListener.bind(canvas);
    canvas.addEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) => { additions.push({ type, listener }); add(type, listener, options); }) as typeof canvas.addEventListener;
    canvas.removeEventListener = ((type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) => { removals.push({ type, listener }); remove(type, listener, options); }) as typeof canvas.removeEventListener;
    const calls = [[], []] as string[][];
    const handlers = (index: number) => ({
      onHover(pick: import('../src/core/interact').Pick) { calls[index].push(`hover:${pick?.data.id ?? 'none'}`); },
      onSelect(pick: import('../src/core/interact').Pick) { calls[index].push(`select:${pick?.data.id ?? 'none'}`); },
      onDoubleClick(pick: import('../src/core/interact').Pick) { calls[index].push(`double:${pick?.data.id ?? 'none'}`); }
    });
    const first = f.initPicking(engine, () => [mesh], handlers(0)) as unknown as (() => void) | undefined;
    const firstTick = [...ticks][0];
    const firstListeners = additions.slice();
    const second = f.initPicking(engine, () => [mesh], handlers(1)) as unknown as (() => void) | undefined;
    const dispatch = (type: string, x = 160, y = 120, button = 0) => canvas.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, button }));
    const tick = () => { for (const callback of [...ticks]) callback(.016, 1); };
    dispatch('pointermove'); tick(); dispatch('pointerdown'); dispatch('pointerup'); dispatch('dblclick');
    const before = calls.map(list => list.slice());
    dispatch('pointermove'); dispatch('pointerdown');
    first?.(); first?.();
    const afterCleanup = calls[0].length;
    firstTick(.016, 1); tick(); dispatch('pointerup'); dispatch('dblclick'); dispatch('pointercancel'); dispatch('pointerleave');
    const partial = { firstInert: calls[0].length === afterCleanup, secondStillActive: calls[1].length > before[1].length, ticks: ticks.size, removed: removals.length, removedOnlyFirst: removals.every(entry => firstListeners.some(own => own.type === entry.type && own.listener === entry.listener)) };
    second?.(); second?.();
    const afterBoth = calls.map(list => list.length), unrelatedBefore = { ...unrelated };
    for (const type of types) dispatch(type);
    tick();
    return { returns: [typeof first, typeof second], before, partial, finalTicks: ticks.size, totalRemoved: removals.length, inert: calls.every((list, index) => list.length === afterBoth[index]), unrelatedDelta: Object.fromEntries(types.map(type => [type, unrelated[type] - unrelatedBefore[type]])) };
  });
  expect(result.returns).toEqual(['function', 'function']);
  expect(result.before).toEqual([['hover:picked-asset', 'select:picked-asset', 'double:picked-asset'], ['hover:picked-asset', 'select:picked-asset', 'double:picked-asset']]);
  expect(result.partial).toEqual({ firstInert: true, secondStillActive: true, ticks: 1, removed: 6, removedOnlyFirst: true });
  expect(result.finalTicks).toBe(0);
  expect(result.totalRemoved).toBe(12);
  expect(result.inert).toBe(true);
  expect(result.unrelatedDelta).toEqual({ pointermove: 1, pointerdown: 1, pointerup: 1, dblclick: 1, pointercancel: 1, pointerleave: 1 });
});

test('拾取原有拖拽阈值、右键和取消手势在可清理订阅下保持不变', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const f = window.__resources, THREE = f.THREE, canvas = document.querySelector('canvas')!;
    const camera = new THREE.PerspectiveCamera(38, 4 / 3, .1, 20);
    camera.position.set(0, 0, 5); camera.lookAt(0, 0, 0); camera.updateMatrixWorld();
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshBasicMaterial());
    mesh.userData.pick = { kind: 'asset', id: 'picked-asset' }; mesh.updateMatrixWorld();
    const engine = { camera, renderer: { domElement: canvas }, onTick() { return () => {}; } } as unknown as Engine;
    const selected: string[] = [];
    const cleanup = f.initPicking(engine, () => [mesh], { onHover() {}, onDoubleClick() {}, onSelect(pick) { selected.push(pick?.data.id ?? 'none'); } }) as unknown as (() => void) | undefined;
    const dispatch = (type: string, x = 160, y = 120, button = 0) => canvas.dispatchEvent(new PointerEvent(type, { clientX: x, clientY: y, button }));
    dispatch('pointerdown'); dispatch('pointerup', 163, 124);
    dispatch('pointerdown'); dispatch('pointerup', 166, 120);
    dispatch('pointerdown', 160, 120, 2); dispatch('pointerup', 160, 120, 2);
    dispatch('pointerdown'); dispatch('pointercancel'); dispatch('pointerup');
    cleanup?.();
    return selected;
  });
  expect(result).toEqual(['picked-asset']);
});
