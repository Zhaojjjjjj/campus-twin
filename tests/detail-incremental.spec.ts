import { test, expect, type Page } from '@playwright/test';
import type { AssetInfo, AssetState, CommandReceipt } from '../src/data/types';
import type { DetailButton, renderDetail } from '../src/ui/detail';

declare global {
  interface Window {
    __incrementalDetail: {
      el: HTMLElement;
      info: AssetInfo;
      state: AssetState | undefined;
      buttons: DetailButton[];
      render: typeof renderDetail;
      calls: string[];
    };
    __finishDetailCommand: (receipt: { status: 'sent' | 'http-ok' | 'failed'; reason?: string }) => void;
    __failDetailCommand: (reason: Error) => void;
  }
}

async function fixture(page: Page, reducedMotion: 'reduce' | 'no-preference' = 'reduce') {
  await page.emulateMedia({ reducedMotion });
  await page.route('**/__detail-incremental-fixture', route => route.fulfill({
    contentType: 'text/html',
    body: '<!doctype html><html lang="zh-CN"><head><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/src/styles.css"></head><body><div id="inspector" style="height:540px;width:360px"></div></body></html>'
  }));
  await page.goto('/__detail-incremental-fixture');
  await page.evaluate(async () => {
    const { renderDetail } = await import('/src/ui/detail.ts');
    const el = document.querySelector<HTMLElement>('#inspector')!;
    const info: AssetInfo = {
      id: 'fixture-light', name: '测试照明', type: 'light', buildingId: 'A', buildingName: 'A座', floorIdx: 2,
      meta: { 型号: 'Light-1', ...Object.fromEntries(Array.from({ length: 18 }, (_, i) => [`档案${i}`, `参数${i}`])) }
    };
    const state: AssetState = { status: 'online', on: true, metrics: { 温度: 23, 湿度: 50 }, ts: 1700000000 };
    const calls: string[] = [];
    const buttons: DetailButton[] = [{ label: '关灯', kind: 'primary', run: () => { calls.push('initial'); } }];
    window.__incrementalDetail = { el, info, state, buttons, render: renderDetail, calls };
    renderDetail(el, info, state, buttons, () => { calls.push('close'); }, '模拟数据');
  });
  // Flush the existing renderer's legacy two-frame scroll restoration before each assertion.
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
}

for (const { viewport, expanded } of [
  { viewport: { width: 1440, height: 960 }, expanded: true },
  { viewport: { width: 390, height: 844 }, expanded: false },
  { viewport: { width: 812, height: 375 }, expanded: false }
]) {
  test(`摘要默认偏好与可访问展开目标 ${viewport.width}×${viewport.height}`, async ({ page }) => {
    await page.setViewportSize(viewport);
    await fixture(page);
    const toggle = page.locator('.d-context .d-summary-toggle');
    await expect(toggle).toHaveCount(1);
    await expect(toggle).toHaveAttribute('aria-expanded', String(expanded));
    await expect(toggle).toHaveText(expanded ? '收起完整信息' : '展开完整信息');
    const result = await page.evaluate(() => {
      const f = window.__incrementalDetail;
      const button = f.el.querySelector<HTMLButtonElement>('.d-summary-toggle')!;
      const scroll = f.el.querySelector<HTMLElement>('.d-scroll')!;
      const second = document.createElement('div');
      document.body.append(second);
      f.render(second, f.info, f.state, f.buttons, () => {}, '模拟数据');
      const secondScroll = second.querySelector<HTMLElement>('.d-scroll')!;
      return {
        summary: f.el.classList.contains('is-summary'),
        expanded: f.el.dataset.detailExpanded,
        target: Boolean(scroll.id) && button.getAttribute('aria-controls') === scroll.id && document.getElementById(scroll.id) === scroll,
        unique: Boolean(secondScroll.id) && scroll.id !== secondScroll.id,
        topLevel: [...f.el.children].map(child => child.className),
        canvas: document.querySelectorAll('canvas').length
      };
    });
    expect(result).toEqual({
      summary: !expanded, expanded: String(expanded), target: true, unique: true,
      topLevel: ['d-head', 'd-context', 'd-scroll', 'd-action-section'], canvas: 0
    });
  });
}

test('摘要切换和同设备遥测复用节点、档案与偏好，只安装一次委托', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page);
  await expect(page.locator('.d-summary-toggle')).toHaveCount(1);
  const result = await page.evaluate(() => {
    const f = window.__incrementalDetail;
    const selectors = ['.d-summary-toggle', '.d-primary-state', '.d-head', '.d-close', '.d-context', '.d-scroll', '.d-meta-details', '.d-meta-summary', '.d-action-section', '[data-act]'];
    const nodes = selectors.map(selector => f.el.querySelector(selector));
    const toggle = f.el.querySelector<HTMLButtonElement>('.d-summary-toggle')!;
    const meta = f.el.querySelector<HTMLDetailsElement>('.d-meta-details')!;
    const before = { url: location.href, history: history.length };
    const draw = () => f.render(f.el, f.info, { ...f.state!, on: false }, f.buttons, () => { f.calls.push('close'); }, '模拟数据', undefined, {
      returnLabel: '返回结果', onReturn: () => { f.calls.push('return'); }, onShare: () => { f.calls.push('share'); }
    });
    toggle.click();
    meta.open = true;
    for (let i = 0; i < 5; i++) draw();
    const expanded = toggle.getAttribute('aria-expanded');
    // The WeakMap, not a legacy data attribute, owns the current preference.
    f.el.dataset.detailExpanded = 'false';
    draw();
    const authoritative = toggle.getAttribute('aria-expanded') === 'true' && f.el.dataset.detailExpanded === 'true';
    toggle.click();
    for (let i = 0; i < 5; i++) draw();
    const collapsed = toggle.getAttribute('aria-expanded');
    return {
      identity: selectors.map((selector, index) => nodes[index] !== null && nodes[index] === f.el.querySelector(selector)),
      expanded, authoritative, collapsed, summary: f.el.classList.contains('is-summary'), archiveOpen: meta.open,
      primary: f.el.querySelector('.d-primary-state')!.textContent,
      calls: f.calls, unchangedNavigation: location.href === before.url && history.length === before.history
    };
  });
  expect(result).toEqual({
    identity: Array(10).fill(true), expanded: 'true', authoritative: true, collapsed: 'false', summary: true,
    archiveOpen: true, primary: '照明状态：已关闭', calls: [], unchangedNavigation: true
  });
});

test('摘要同步外层详情布局标记，切换和遥测不重挂载卡片', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page);
  const result = await page.evaluate(() => {
    const f = window.__incrementalDetail;
    const host = document.createElement('div');
    host.className = 'detail';
    document.body.append(host);
    host.append(f.el);
    const toggle = f.el.querySelector<HTMLButtonElement>('.d-summary-toggle')!;
    const draw = () => f.render(f.el, f.info, f.state, f.buttons, () => {}, '模拟数据');
    const modes = () => ({ card: f.el.classList.contains('is-summary'), host: host.classList.contains('is-summary') });
    draw();
    const initial = modes();
    toggle.click();
    const expanded = modes();
    draw();
    const telemetry = modes();
    toggle.click();
    return { initial, expanded, telemetry, collapsed: modes(), sameCard: host.firstElementChild === f.el, sameToggle: toggle === f.el.querySelector('.d-summary-toggle') };
  });
  expect(result).toEqual({ initial: { card: true, host: true }, expanded: { card: false, host: false }, telemetry: { card: false, host: false }, collapsed: { card: true, host: true }, sameCard: true, sameToggle: true });
});

test('桌面已展开详情缩到手机不会自动收起', async ({ page }) => {
  await fixture(page);
  await expect(page.locator('.d-summary-toggle')).toHaveAttribute('aria-expanded', 'true');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => {
    const f = window.__incrementalDetail;
    f.render(f.el, f.info, f.state, f.buttons, () => {}, '模拟数据');
  });
  await expect(page.locator('.d-summary-toggle')).toHaveAttribute('aria-expanded', 'true');
  await expect(page.locator('#inspector')).not.toHaveClass(/is-summary/);
});

test('换设备才重置摘要偏好与阅读状态，旧恢复帧不可带入新设备', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page);
  await expect(page.locator('.d-summary-toggle')).toHaveCount(1);
  const result = await page.evaluate(async () => {
    const f = window.__incrementalDetail;
    const toggle = f.el.querySelector<HTMLButtonElement>('.d-summary-toggle')!;
    toggle.click();
    const meta = f.el.querySelector<HTMLDetailsElement>('.d-meta-details')!;
    meta.open = true;
    const scroll = f.el.querySelector<HTMLElement>('.d-scroll')!;
    scroll.scrollTop = 112;
    f.el.querySelector<HTMLButtonElement>('[data-act]')!.click();
    toggle.click();
    toggle.click(); // Queue restoration, then immediately replace the selected asset.
    f.info = { ...f.info, id: 'fixture-next-mobile', name: '另一台照明' };
    f.render(f.el, f.info, f.state, f.buttons, () => {}, '模拟数据');
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const nextToggle = f.el.querySelector<HTMLButtonElement>('.d-summary-toggle')!;
    return {
      replaced: toggle !== nextToggle,
      expanded: nextToggle.getAttribute('aria-expanded'), summary: f.el.classList.contains('is-summary'),
      archiveOpen: f.el.querySelector<HTMLDetailsElement>('.d-meta-details')!.open,
      logicalScroll: f.el.dataset.scrollTop, scroll: f.el.querySelector<HTMLElement>('.d-scroll')!.scrollTop,
      feedbackHidden: f.el.querySelector<HTMLElement>('.d-action-feedback')!.hidden,
      feedback: f.el.querySelector('.d-action-feedback')!.textContent,
      pendingRestore: f.el.dataset.restoreScrollTop ?? null
    };
  });
  expect(result).toEqual({ replaced: true, expanded: 'false', summary: true, archiveOpen: false, logicalScroll: '0', scroll: 0, feedbackHidden: true, feedback: '', pendingRestore: null });
});

test('收起时保存逻辑阅读位置，隐藏滚动和遥测零位不能覆盖它', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page);
  await expect(page.locator('.d-summary-toggle')).toHaveCount(1);
  const result = await page.evaluate(async () => {
    const f = window.__incrementalDetail;
    const toggle = f.el.querySelector<HTMLButtonElement>('.d-summary-toggle')!;
    const scroll = f.el.querySelector<HTMLElement>('.d-scroll')!;
    const meta = f.el.querySelector<HTMLDetailsElement>('.d-meta-details')!;
    toggle.click();
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    meta.open = true;
    scroll.scrollTop = 118;
    scroll.dispatchEvent(new Event('scroll'));
    const before = scroll.scrollTop;
    toggle.click();
    // Simulate the parent's eventual CSS without depending on its integration timing.
    scroll.style.display = 'none';
    const hiddenNativeScroll = scroll.scrollTop;
    scroll.dispatchEvent(new Event('scroll'));
    for (let i = 0; i < 5; i++) f.render(f.el, f.info, { ...f.state!, metrics: { 温度: 24 + i } }, f.buttons, () => {}, '模拟数据');
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const collapsedLogical = f.el.dataset.scrollTop;
    scroll.style.removeProperty('display');
    toggle.click();
    const immediate = scroll.scrollTop;
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    return {
      before, hiddenNativeScroll, collapsedLogical, immediate, restored: scroll.scrollTop,
      logical: f.el.dataset.scrollTop, open: meta.open, sameScroll: scroll === f.el.querySelector('.d-scroll')
    };
  });
  expect(result).toEqual({ before: 118, hiddenNativeScroll: 0, collapsedLogical: '118', immediate: 118, restored: 118, logical: '118', open: true, sameScroll: true });
});

test('展开恢复未完成就再次收起，旧帧不能提交隐藏零位', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page);
  await expect(page.locator('.d-summary-toggle')).toHaveCount(1);
  const result = await page.evaluate(async () => {
    const f = window.__incrementalDetail;
    const toggle = f.el.querySelector<HTMLButtonElement>('.d-summary-toggle')!;
    const scroll = f.el.querySelector<HTMLElement>('.d-scroll')!;
    toggle.click();
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    f.el.querySelector<HTMLDetailsElement>('.d-meta-details')!.open = true;
    scroll.scrollTop = 104;
    toggle.click();
    toggle.click();
    toggle.click();
    scroll.style.display = 'none';
    f.render(f.el, f.info, f.state, f.buttons, () => {}, '模拟数据');
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    const collapsed = f.el.dataset.scrollTop;
    scroll.style.removeProperty('display');
    toggle.click();
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    return { collapsed, restored: scroll.scrollTop, logical: f.el.dataset.scrollTop, pendingRestore: f.el.dataset.restoreScrollTop ?? null };
  });
  expect(result).toEqual({ collapsed: '104', restored: 104, logical: '104', pendingRestore: null });
});

test('遥测不抢焦点，主动收起只回收即将隐藏的阅读焦点', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page);
  await expect(page.locator('.d-summary-toggle')).toHaveCount(1);
  const result = await page.evaluate(() => {
    const f = window.__incrementalDetail;
    const toggle = f.el.querySelector<HTMLButtonElement>('.d-summary-toggle')!;
    const archive = f.el.querySelector<HTMLElement>('.d-meta-summary')!;
    const action = f.el.querySelector<HTMLButtonElement>('[data-act]')!;
    toggle.click();
    archive.focus({ preventScroll: true });
    f.render(f.el, f.info, { ...f.state!, on: false }, f.buttons, () => {}, '模拟数据');
    const telemetryKeptFocus = document.activeElement === archive;
    toggle.click();
    const collapsed = { focused: document.activeElement === toggle, expanded: toggle.getAttribute('aria-expanded') };
    toggle.click();
    action.focus({ preventScroll: true });
    toggle.click();
    const actionKeptFocus = document.activeElement === action;
    f.render(f.el, f.info, f.state, f.buttons, () => {}, '模拟数据');
    const collapsedTelemetryKeptFocus = document.activeElement === action;
    toggle.click();
    return { telemetryKeptFocus, collapsed, actionKeptFocus, collapsedTelemetryKeptFocus, expanded: toggle.getAttribute('aria-expanded') };
  });
  expect(result).toEqual({ telemetryKeptFocus: true, collapsed: { focused: true, expanded: 'false' }, actionKeptFocus: true, collapsedTelemetryKeptFocus: true, expanded: 'true' });
});

test('摘要保留来源、只读原因与异步等待错误，切换不破坏最新操作或导航回调', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page);
  await expect(page.locator('.d-summary-toggle')).toHaveCount(1);
  const pending = await page.evaluate(() => {
    const f = window.__incrementalDetail;
    const toggle = f.el.querySelector<HTMLButtonElement>('.d-summary-toggle')!;
    const action = f.el.querySelector<HTMLButtonElement>('[data-act]')!;
    for (let i = 0; i < 5; i++) f.render(f.el, f.info, f.state, [{ label: '关灯', kind: 'primary', run: () => new Promise<CommandReceipt>(resolve => {
      f.calls.push(`send:${i}`); window.__finishDetailCommand = resolve;
    }) }], () => { f.calls.push(`close:${i}`); }, 'REST 测试', { source: { kind: 'rest', status: 'connected' } }, {
      returnLabel: '返回结果', onReturn: () => { f.calls.push(`return:${i}`); }, onShare: () => { f.calls.push(`share:${i}`); }
    });
    action.click();
    toggle.click(); toggle.click();
    const scroll = f.el.querySelector<HTMLElement>('.d-scroll')!;
    return {
      expanded: toggle.getAttribute('aria-expanded'), busy: action.getAttribute('aria-busy'), disabled: action.disabled,
      sameAction: action === f.el.querySelector('[data-act]'), calls: f.calls,
      feedback: f.el.querySelector('.d-action-feedback')!.textContent,
      outside: ['.d-source', '.d-health', '.d-action-note', '.d-action-section', '.d-action-feedback', '[data-act]', '.d-navigation'].every(selector => !scroll.contains(f.el.querySelector(selector)))
    };
  });
  expect(pending).toEqual({ expanded: 'false', busy: 'true', disabled: true, sameAction: true, calls: ['send:4'], feedback: '正在发送：关灯', outside: true });
  await expect(page.locator('.d-action-feedback')).toBeVisible();
  await page.evaluate(() => window.__finishDetailCommand({ status: 'failed', reason: '<连接中断>' }));
  await expect(page.locator('.d-action-feedback')).toHaveText('操作未完成：<连接中断>');
  const failed = await page.evaluate(() => {
    const f = window.__incrementalDetail;
    const toggle = f.el.querySelector<HTMLButtonElement>('.d-summary-toggle')!;
    const feedback = f.el.querySelector<HTMLElement>('.d-action-feedback')!;
    f.render(f.el, f.info, { status: 'offline' }, f.buttons, () => {}, 'REST 测试', {
      source: { kind: 'rest', status: 'degraded', error: '服务不可用' }, stale: true, capabilities: { readOnly: true, reason: '只读网关' }
    });
    toggle.click(); toggle.click();
    return { expanded: toggle.getAttribute('aria-expanded'), sameFeedback: feedback === f.el.querySelector('.d-action-feedback'),
      feedback: feedback.textContent, role: feedback.getAttribute('role'), live: feedback.getAttribute('aria-live'),
      note: f.el.querySelector('.d-action-note')!.textContent, health: f.el.querySelector('.d-health')!.textContent,
      disabled: f.el.querySelector<HTMLButtonElement>('[data-act]')!.disabled };
  });
  expect(failed).toEqual({ expanded: 'false', sameFeedback: true, feedback: '操作未完成：<连接中断>', role: 'alert', live: 'assertive', note: '只读网关', health: '来源异常 · 服务不可用 · 状态已过期 · 只读网关', disabled: true });
  await expect(page.locator('.d-health')).toBeVisible();
  await expect(page.locator('.d-action-note')).toBeVisible();
  await expect(page.locator('.d-action-feedback')).toBeVisible();
  const calls = await page.evaluate(() => {
    const f = window.__incrementalDetail;
    f.render(f.el, f.info, f.state, [{ label: '关灯', kind: 'primary', run: () => { f.calls.push('run:latest'); } }], () => { f.calls.push('close:latest'); }, 'REST 测试', undefined, {
      returnLabel: '返回结果', onReturn: () => { f.calls.push('return:latest'); }, onShare: () => { f.calls.push('share:latest'); }
    });
    for (const selector of ['[data-act]', '.d-return', '.d-share', '.d-close']) f.el.querySelector<HTMLButtonElement>(selector)!.click();
    return f.calls;
  });
  expect(calls).toEqual(['send:4', 'run:latest', 'return:latest', 'share:latest', 'close:latest']);
});

test('摘要核心状态直接复用实时字段，灯门工位与电梯变化不保留旧值', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await fixture(page);
  await expect(page.locator('.d-context .d-primary-state')).toHaveCount(1);
  const result = await page.evaluate(() => {
    const f = window.__incrementalDetail;
    const primary = f.el.querySelector<HTMLElement>('.d-primary-state')!;
    const scenarios: [AssetInfo['type'], AssetState | undefined][] = [
      ['light', { status: 'online', on: true }], ['light', { status: 'online', on: false }],
      ['door', { status: 'online', open: true }], ['desk', { status: 'online', occupied: true }],
      ['desk', { status: 'online', occupied: false }],
      ['elevator', { status: 'online', metrics: { 楼层: 3, 状态: '上行', 载荷: 20 } }],
      ['elevator', { status: 'online', metrics: { 楼层: 4, 状态: '待客', 载荷: 0 } }],
      ['sensor', { status: 'online', metrics: { 温度: 26, 湿度: 40 } }], ['light', undefined]
    ];
    const texts = scenarios.map(([type, state]) => {
      f.render(f.el, { ...f.info, type }, state, f.buttons, () => {}, '模拟数据');
      return primary.textContent;
    });
    return { texts, samePrimary: primary === f.el.querySelector('.d-primary-state'), hidden: primary.hidden,
      noteOutside: !f.el.querySelector('.d-scroll')!.contains(f.el.querySelector('.d-state-note')),
      noteHidden: f.el.querySelector<HTMLElement>('.d-state-note')!.hidden };
  });
  expect(result).toEqual({ texts: ['照明状态：已开启', '照明状态：已关闭', '门体状态：已打开', '使用状态：使用中', '使用状态：空闲', '楼层：3F · 状态：上行', '楼层：4F · 状态：待客', '温度：26°C', ''], samePrimary: true, hidden: true, noteOutside: true, noteHidden: false });
  await expect(page.locator('.d-state-note')).toBeVisible();
});

test('同设备遥测保留骨架与字段节点，且不构造被丢弃的新按钮', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const f = window.__incrementalDetail;
    const selectors = ['.d-head', '.d-close', '.d-context', '.d-status', '.d-updated', '.d-updated time', '.d-scroll', '.d-meta-details', '.d-meta-summary', '.d-meta-details dl', '.d-action-section', '.d-actions .btn', '.state-row dd', '.d-metric-row dd'];
    const nodes = selectors.map(selector => f.el.querySelector(selector));
    const oldButtons = new Set(f.el.querySelectorAll('button'));
    const observer = new MutationObserver(() => {});
    observer.observe(f.el, { childList: true, subtree: true });
    f.el.querySelector<HTMLDetailsElement>('.d-meta-details')!.open = true;
    const summary = f.el.querySelector<HTMLElement>('.d-meta-summary')!;
    summary.focus({ preventScroll: true });
    const scroll = f.el.querySelector<HTMLElement>('.d-scroll')!;
    scroll.scrollTop = 86;
    const scrollTop = scroll.scrollTop;
    for (let i = 0; i < 5; i++) {
      f.render(f.el, f.info, { ...f.state!, metrics: { 温度: 24 + i, 湿度: 50 }, ts: 1700000001 + i }, f.buttons, () => {}, '模拟数据');
    }
    const fresh = new Set<Element>();
    for (const record of observer.takeRecords()) {
      for (const node of record.addedNodes) {
        if (!(node instanceof Element)) continue;
        for (const button of [node, ...node.querySelectorAll('button')]) {
          if (button.matches('button') && !oldButtons.has(button as HTMLButtonElement)) fresh.add(button);
        }
      }
    }
    observer.disconnect();
    return {
      identity: Object.fromEntries(selectors.map((selector, index) => [selector, nodes[index] === f.el.querySelector(selector)])),
      freshButtons: fresh.size,
      focused: document.activeElement === summary,
      open: f.el.querySelector<HTMLDetailsElement>('.d-meta-details')!.open,
      scrollPreserved: f.el.querySelector<HTMLElement>('.d-scroll')!.scrollTop === scrollTop,
      temperature: f.el.querySelector('.d-metric-row dd')!.textContent
    };
  });
  expect(result.identity).toEqual(Object.fromEntries(Object.keys(result.identity).map(selector => [selector, true])));
  expect(result.freshButtons).toBe(0);
  expect(result.focused).toBe(true);
  expect(result.open).toBe(true);
  expect(result.scrollPreserved).toBe(true);
  expect(result.temperature).toBe('28°C');
});

test('首次渲染后立即阅读与遥测不会被默认零位恢复帧覆盖', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(async () => {
    const f = window.__incrementalDetail;
    const el = document.createElement('div');
    el.style.cssText = 'height:540px;width:360px';
    document.body.append(el);
    f.render(el, f.info, f.state, f.buttons, () => {}, '模拟数据');
    el.querySelector<HTMLDetailsElement>('.d-meta-details')!.open = true;
    const scroll = el.querySelector<HTMLElement>('.d-scroll')!;
    scroll.scrollTop = 95;
    const before = scroll.scrollTop;
    f.render(el, f.info, { ...f.state!, metrics: { 温度: 25, 湿度: 50 } }, f.buttons, () => {}, '模拟数据');
    const immediate = scroll.scrollTop;
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    return { before, immediate, after: scroll.scrollTop };
  });
  expect(result.before).toBeGreaterThan(0);
  expect(result.immediate).toBe(result.before);
  expect(result.after).toBe(result.before);
});

test('同签名操作与关闭只委托一次，使用最新回调而不是初始闭包', async ({ page }) => {
  await fixture(page);
  const calls = await page.evaluate(() => {
    const f = window.__incrementalDetail;
    for (let i = 0; i < 5; i++) {
      f.render(f.el, f.info, f.state, [{ label: '关灯', kind: 'primary', run: () => { f.calls.push(`run:${i}`); } }], () => { f.calls.push(`close:${i}`); }, '模拟数据');
    }
    f.el.querySelector<HTMLButtonElement>('[data-act="0"]')!.click();
    f.el.querySelector<HTMLButtonElement>('.d-close')!.click();
    return f.calls;
  });
  expect(calls).toEqual(['run:4', 'close:4']);
});

test('灯门标签、类型与顺序变化时更新操作内容，不替换操作区', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const f = window.__incrementalDetail;
    const section = f.el.querySelector('.d-action-section');
    const close = f.el.querySelector('.d-close');
    const draw = (buttons: DetailButton[]) => f.render(f.el, f.info, f.state, buttons, () => {}, '模拟数据');
    draw([
      { label: '打开', kind: 'primary', run: () => { f.calls.push('open'); } },
      { label: '巡航', kind: 'warn', run: () => { f.calls.push('old-sweep'); } }
    ]);
    draw([
      { label: '巡航', kind: 'primary', run: () => { f.calls.push('sweep'); } },
      { label: '关闭', kind: 'warn', run: () => { f.calls.push('close-door'); } }
    ]);
    const buttons = [...f.el.querySelectorAll<HTMLButtonElement>('[data-act]')];
    buttons.forEach(button => button.click());
    const order = buttons.map(button => [button.textContent, button.dataset.act, button.className]);
    draw([]);
    const noActions = !f.el.querySelector('.d-action-section') || f.el.querySelector<HTMLElement>('.d-action-section')!.hidden;
    draw([{ label: '打开', run: () => { f.calls.push('readded'); } }]);
    f.el.querySelector<HTMLButtonElement>('[data-act="0"]')!.click();
    return { sameSection: section === f.el.querySelector('.d-action-section'), sameClose: close === f.el.querySelector('.d-close'), order, noActions, calls: f.calls };
  });
  expect(result.sameSection).toBe(true);
  expect(result.sameClose).toBe(true);
  expect(result.order).toEqual([['巡航', '0', 'btn primary'], ['关闭', '1', 'btn warn']]);
  expect(result.noActions).toBe(true);
  expect(result.calls).toEqual(['sweep', 'close-door', 'readded']);
});

test('状态与指标按字段增删，不保留消失的旧值且复用仍存在的行', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const f = window.__incrementalDetail;
    f.render(f.el, f.info, { status: 'online', on: true, open: false, occupied: true, metrics: { 温度: 23, 湿度: 50 } }, [], () => {});
    const find = (selector: string, label: string) => [...f.el.querySelectorAll(selector)].find(row => row.querySelector('dt')?.textContent === label);
    const humidity = find('.d-metric-row', '湿度');
    const open = find('.state-row:not(.d-metric-row)', '开合状态');
    f.render(f.el, f.info, { status: 'warning', open: true, metrics: { 湿度: 62, CO2: 510 } }, [], () => {});
    const changed = {
      sameHumidity: humidity === find('.d-metric-row', '湿度'), sameOpen: open === find('.state-row:not(.d-metric-row)', '开合状态'),
      metrics: [...f.el.querySelectorAll('.d-metric-row')].map(row => row.textContent),
      states: [...f.el.querySelectorAll('.state-row:not(.d-metric-row)')].map(row => row.textContent)
    };
    f.render(f.el, f.info, undefined, [], () => {});
    return { ...changed, remainingRows: f.el.querySelectorAll('.state-row').length, note: f.el.querySelector('.d-state-note')?.textContent, status: f.el.querySelector('.d-status')?.textContent };
  });
  expect(result).toEqual({ sameHumidity: true, sameOpen: true, metrics: ['湿度62%', 'CO2510ppm'], states: ['开合状态已打开'], remainingRows: 0, note: '尚未收到设备状态，档案信息仍可查看。', status: '状态待同步' });
});

test('同步命令触发离线后finally遵从最新disabled与ARIA状态', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const f = window.__incrementalDetail;
    const buttons: DetailButton[] = [{ label: '关灯', kind: 'primary', run() {
      f.state = { status: 'offline', on: false };
      f.render(f.el, f.info, f.state, buttons, () => {}, '模拟数据');
    } }];
    f.render(f.el, f.info, f.state, buttons, () => {}, '模拟数据');
    f.el.querySelector<HTMLButtonElement>('[data-act]')!.click();
    const button = f.el.querySelector<HTMLButtonElement>('[data-act]')!;
    return { disabled: button.disabled, ariaDisabled: button.getAttribute('aria-disabled'), busy: button.getAttribute('aria-busy'), note: f.el.querySelector('.d-action-note')!.textContent, feedback: f.el.querySelector('.d-action-feedback')!.textContent, role: f.el.querySelector('.d-action-feedback')!.getAttribute('role') };
  });
  expect(result).toEqual({ disabled: true, ariaDisabled: 'true', busy: null, note: '设备离线，操作已停用', feedback: '已调用：关灯', role: 'status' });
});

test('同容器换设备清理反馈、档案展开及滚动，旧帧不能复活阅读位置', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(async () => {
    const f = window.__incrementalDetail;
    f.el.querySelector<HTMLDetailsElement>('.d-meta-details')!.open = true;
    f.el.querySelector<HTMLElement>('.d-scroll')!.scrollTop = 100;
    f.el.dataset.metaOpen = 'true';
    f.el.dataset.scrollTop = '100';
    f.el.dataset.restoreScrollTop = '100';
    f.el.querySelector<HTMLButtonElement>('[data-act]')!.click();
    f.render(f.el, f.info, f.state, f.buttons, () => {}, '模拟数据');
    const previousClose = f.el.querySelector('.d-close');
    f.info = { ...f.info, id: 'fixture-next', name: '另一台照明' };
    f.render(f.el, f.info, f.state, f.buttons, () => {}, '模拟数据');
    await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
    return { replaced: previousClose !== f.el.querySelector('.d-close'), open: f.el.querySelector<HTMLDetailsElement>('.d-meta-details')!.open, scroll: f.el.querySelector<HTMLElement>('.d-scroll')!.scrollTop, feedbackHidden: f.el.querySelector<HTMLElement>('.d-action-feedback')!.hidden, feedback: f.el.querySelector('.d-action-feedback')!.textContent, legacyOpen: f.el.dataset.metaOpen, legacyScroll: f.el.dataset.scrollTop, legacyFeedback: f.el.dataset.detailFeedback ?? '' };
  });
  expect(result).toEqual({ replaced: true, open: false, scroll: 0, feedbackHidden: true, feedback: '', legacyOpen: 'false', legacyScroll: '0', legacyFeedback: '' });
});

test('档案内容变化仍保留details与summary，并安全增删名称和元数据', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const f = window.__incrementalDetail;
    const details = f.el.querySelector<HTMLDetailsElement>('.d-meta-details')!;
    const summary = f.el.querySelector('.d-meta-summary');
    const scroll = f.el.querySelector('.d-scroll');
    details.open = true;
    const name = '<img src=x onerror="window.detailInjection=true">' + '超长照明设备名称'.repeat(5);
    f.info = { ...f.info, name, roomName: '<script>unsafe</script>', meta: { 型号: '<img src=x onerror="window.detailInjection=true">', 编号: f.info.id, floorH: 4, floors: 8 } };
    f.render(f.el, f.info, f.state, f.buttons, () => {}, '模拟数据');
    const changed = { sameDetails: details === f.el.querySelector('.d-meta-details'), sameSummary: summary === f.el.querySelector('.d-meta-summary'), sameScroll: scroll === f.el.querySelector('.d-scroll'), open: details.open, rows: [...f.el.querySelectorAll('.d-meta-details .kv')].map(row => row.textContent), hint: f.el.querySelector('.d-meta-hint')!.textContent, name: f.el.querySelector('h2')!.textContent, unsafeNodes: f.el.querySelectorAll('img,script').length };
    f.info = { ...f.info, name: '短名称', meta: {} };
    f.render(f.el, f.info, f.state, f.buttons, () => {}, '模拟数据');
    const empty = !f.el.querySelector('.d-meta-details') || f.el.querySelector<HTMLElement>('.d-meta-details')!.hidden;
    f.info.meta = { 新字段: '新值' };
    f.render(f.el, f.info, f.state, f.buttons, () => {}, '模拟数据');
    return { ...changed, expectedName: name, empty, restoredDetails: details === f.el.querySelector('.d-meta-details'), restoredRows: [...f.el.querySelectorAll('.d-meta-details .kv')].map(row => row.textContent) };
  });
  expect(result.sameDetails).toBe(true);
  expect(result.sameSummary).toBe(true);
  expect(result.sameScroll).toBe(true);
  expect(result.open).toBe(true);
  expect(result.rows).toEqual([`设备名称${result.expectedName}`, '型号<img src=x onerror="window.detailInjection=true">']);
  expect(result.hint).toBe('2 项');
  expect(result.name).toBe(result.expectedName);
  expect(result.unsafeNodes).toBe(0);
  expect(result.empty).toBe(true);
  expect(result.restoredDetails).toBe(true);
  expect(result.restoredRows).toEqual(['新字段新值']);
});

test('错误反馈在遥测后保留，下一次成功和来源变化统一更新反馈及禁用状态', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const f = window.__incrementalDetail;
    const buttons: DetailButton[] = [{ label: '关灯', kind: 'primary', run() { throw new Error('<连接中断>'); } }];
    f.render(f.el, f.info, f.state, buttons, () => {}, '模拟数据');
    const button = f.el.querySelector<HTMLButtonElement>('[data-act]')!;
    button.focus({ preventScroll: true });
    button.click();
    f.render(f.el, f.info, f.state, buttons, () => {}, '未连接');
    const feedback = f.el.querySelector<HTMLElement>('.d-action-feedback')!;
    const failed = { text: feedback.textContent, role: feedback.getAttribute('role'), live: feedback.getAttribute('aria-live'), error: feedback.classList.contains('is-error'), focused: document.activeElement === button, disabled: button.disabled, ariaDisabled: button.getAttribute('aria-disabled'), note: f.el.querySelector('.d-action-note')!.textContent };
    f.render(f.el, f.info, f.state, [{ label: '关灯', kind: 'primary', run() {} }], () => {}, '模拟数据');
    f.el.querySelector<HTMLButtonElement>('[data-act]')!.click();
    return { failed, sameFeedback: feedback === f.el.querySelector('.d-action-feedback'), success: { text: feedback.textContent, role: feedback.getAttribute('role'), live: feedback.getAttribute('aria-live'), error: feedback.classList.contains('is-error'), disabled: button.disabled, ariaDisabled: button.getAttribute('aria-disabled') } };
  });
  expect(result.failed).toEqual({ text: '操作未完成：<连接中断>', role: 'alert', live: 'assertive', error: true, focused: true, disabled: true, ariaDisabled: 'true', note: '数据源未连接' });
  expect(result.sameFeedback).toBe(true);
  expect(result.success).toEqual({ text: '已调用：关灯', role: 'status', live: 'polite', error: false, disabled: false, ariaDisabled: null });
});

test('异步操作等待期间禁用同设备全部操作，HTTP响应不冒充设备执行成功', async ({ page }) => {
  await fixture(page);
  const pending = await page.evaluate(() => {
    const f = window.__incrementalDetail;
    f.buttons = [
      { label: '关灯', run: () => new Promise<CommandReceipt>((resolve, reject) => {
        f.calls.push('send'); window.__finishDetailCommand = resolve; window.__failDetailCommand = reject;
      }) },
      { label: '巡航', run: () => { f.calls.push('duplicate'); } }
    ];
    f.render(f.el, f.info, f.state, f.buttons, () => {}, 'REST 测试');
    const buttons = [...f.el.querySelectorAll<HTMLButtonElement>('[data-act]')];
    buttons[0].click(); buttons[0].click(); buttons[1].click();
    return { disabled: buttons.map(button => button.disabled), busy: buttons[0].getAttribute('aria-busy'), calls: f.calls, feedback: f.el.querySelector('.d-action-feedback')!.textContent };
  });
  expect(pending).toEqual({ disabled: [true, true], busy: 'true', calls: ['send'], feedback: '正在发送：关灯' });
  await page.evaluate(() => window.__finishDetailCommand({ status: 'http-ok' }));
  await expect(page.locator('.d-action-feedback')).toHaveText('服务端已响应：关灯；设备执行结果以回传状态为准。');
  await expect(page.locator('[data-act="0"]')).toBeEnabled();
});

test('异步失败使用错误反馈，等待期间离线不能在结束后误启用', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const f = window.__incrementalDetail;
    f.buttons = [{ label: '关灯', run: () => new Promise<CommandReceipt>(resolve => { window.__finishDetailCommand = resolve; }) }];
    f.render(f.el, f.info, f.state, f.buttons, () => {}, 'REST 测试');
    f.el.querySelector<HTMLButtonElement>('[data-act]')!.click();
    f.state = { status: 'offline' };
    f.render(f.el, f.info, f.state, f.buttons, () => {}, 'REST 测试');
    window.__finishDetailCommand({ status: 'failed', reason: '请求超时，结果未确认' });
  });
  await expect(page.locator('.d-action-feedback')).toHaveText('操作未完成：请求超时，结果未确认');
  await expect(page.locator('.d-action-feedback')).toHaveAttribute('role', 'alert');
  await expect(page.locator('[data-act]')).toBeDisabled();
  await expect(page.locator('[data-act]')).not.toHaveAttribute('aria-busy');
  await expect(page.locator('.d-action-note')).toHaveText('设备离线，操作已停用');
});

test('关闭或换设备使异步回执失效，不污染后来设备或遗留节点', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const f = window.__incrementalDetail;
    f.buttons = [{ label: '关灯', run: () => new Promise<CommandReceipt>(resolve => { window.__finishDetailCommand = resolve; }) }];
    f.render(f.el, f.info, f.state, f.buttons, () => {}, 'REST 测试');
    f.el.querySelector<HTMLButtonElement>('[data-act]')!.click();
    f.info = { ...f.info, id: 'next-light' };
    f.render(f.el, f.info, f.state, [{ label: '开灯', run() {} }], () => {}, 'REST 测试');
    window.__finishDetailCommand({ status: 'failed', reason: '旧设备失败' });
  });
  await expect(page.locator('.d-action-feedback')).toBeHidden();
  await expect(page.locator('[data-act]')).toBeEnabled();
  await page.evaluate(() => {
    const f = window.__incrementalDetail;
    f.render(f.el, f.info, f.state, f.buttons, () => { f.calls.push('close'); }, 'REST 测试');
    f.el.querySelector<HTMLButtonElement>('[data-act]')!.click();
    f.el.querySelector<HTMLButtonElement>('.d-close')!.click();
    window.__finishDetailCommand({ status: 'failed', reason: '关闭后失败' });
  });
  await expect(page.locator('.d-action-feedback')).not.toContainText('关闭后失败');
});

test('旧回执不能解除同容器重新发出的命令等待态', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(async () => {
    const f = window.__incrementalDetail;
    const completions: ((receipt: CommandReceipt) => void)[] = [];
    f.buttons = [{ label: '关灯', run: () => new Promise<CommandReceipt>(resolve => completions.push(resolve)) }];
    const draw = () => f.render(f.el, f.info, f.state, f.buttons, () => {}, 'REST 测试');
    draw();
    f.el.querySelector<HTMLButtonElement>('[data-act]')!.click();
    f.el.querySelector<HTMLButtonElement>('.d-close')!.click();
    draw();
    const button = f.el.querySelector<HTMLButtonElement>('[data-act]')!;
    button.click();
    completions[0]({ status: 'http-ok' });
    await Promise.resolve();
    draw();
    const waiting = { disabled: button.disabled, busy: button.getAttribute('aria-busy'), sends: completions.length };
    completions[1]({ status: 'http-ok' });
    await Promise.resolve();
    return { waiting, settled: button.disabled };
  });
  expect(result.waiting).toEqual({ disabled: true, busy: 'true', sends: 2 });
  expect(result.settled).toBe(false);
});

test('异步拒绝被消费且WS发送回执不会显示已执行', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await fixture(page);
  await page.evaluate(() => {
    const f = window.__incrementalDetail;
    f.render(f.el, f.info, f.state, [{ label: '关灯', run: () => Promise.reject(new Error('<连接中断>')) }], () => {}, 'REST 测试');
    f.el.querySelector<HTMLButtonElement>('[data-act]')!.click();
  });
  await expect(page.locator('.d-action-feedback')).toHaveText('操作未完成：<连接中断>');
  expect(errors).toEqual([]);
  await page.evaluate(() => {
    const f = window.__incrementalDetail;
    f.render(f.el, f.info, f.state, [{ label: '关灯', run: () => ({ status: 'sent' as const }) }], () => {}, 'WebSocket 测试');
    f.el.querySelector<HTMLButtonElement>('[data-act]')!.click();
  });
  await expect(page.locator('.d-action-feedback')).toHaveText('已发送：关灯；设备执行结果以回传状态为准。');
});

test('客户端未知状态停用控制，质量变化保留详情身份与阅读位置', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const f = window.__incrementalDetail;
    const button = f.el.querySelector<HTMLButtonElement>('[data-act]')!;
    f.render(f.el, f.info, { status: 'unknown', on: true, ts: 1700000000 }, f.buttons, () => {}, 'WebSocket 测试');
    const unknown = { disabled: button.disabled, note: f.el.querySelector('.d-action-note')!.textContent };
    const refs = ['.d-close', '.d-updated time', '.d-scroll', '.d-meta-details', '.d-meta-summary'];
    const before = refs.map(selector => f.el.querySelector(selector));
    const meta = f.el.querySelector<HTMLDetailsElement>('.d-meta-details')!;
    const summary = f.el.querySelector<HTMLElement>('.d-meta-summary')!;
    const scroll = f.el.querySelector<HTMLElement>('.d-scroll')!;
    meta.open = true;
    summary.focus({ preventScroll: true });
    scroll.scrollTop = 96;
    const position = scroll.scrollTop;
    f.render(f.el, f.info, f.state, f.buttons, () => {}, 'WebSocket 测试', {
      source: { kind: 'ws', status: 'degraded', error: '连接中断' },
      receivedAtMs: 1700000000000, synced: true, stale: true
    });
    const disconnected = {
      sameButton: button === f.el.querySelector('[data-act]'), disabled: button.disabled,
      note: f.el.querySelector('.d-action-note')!.textContent, health: f.el.querySelector('.d-health')?.textContent,
      stableRefs: refs.map((selector, index) => before[index] === f.el.querySelector(selector)),
      metaOpen: meta.open, focused: document.activeElement === summary, position, afterPosition: scroll.scrollTop
    };
    return { unknown, disconnected };
  });
  expect(result.unknown).toEqual({ disabled: true, note: '等待设备状态同步' });
  expect(result.disconnected).toEqual({
    sameButton: true, disabled: true, note: '来源异常，操作已停用',
    health: '来源异常 · 连接中断 · 状态已过期', stableRefs: [true, true, true, true, true],
    metaOpen: true, focused: true, position: 96, afterPosition: 96
  });
});

for (const viewport of [{ width: 390, height: 568 }, { width: 812, height: 375 }]) {
test(`矮屏健康提示与电梯回执并存时保留参数阅读空间 ${viewport.width}×${viewport.height}`, async ({ page }) => {
  await page.setViewportSize(viewport);
  await fixture(page);
  const bounds = await page.evaluate(() => {
    const f = window.__incrementalDetail;
    const root = document.createElement('div');
    root.id = 'ui'; root.className = 'workbench detail-open'; root.dataset.mode = 'floor';
    const panel = document.createElement('div');
    panel.id = 'detail'; panel.className = 'detail';
    f.el.removeAttribute('style');
    panel.append(f.el); root.append(panel); document.body.append(root);
    f.render(f.el, { ...f.info, type: 'elevator', name: 'A座 · 客梯1' }, {
      status: 'online', metrics: { 楼层: 1, 状态: '待客', 载荷: '0%' }
    }, Array.from({ length: 8 }, (_, index) => ({ label: `${index + 1}F`, run() {} })), () => {}, '模拟数据', {
      source: { kind: 'mock', status: 'connected' }
    });
    f.el.querySelector<HTMLButtonElement>('.d-summary-toggle')!.click();
    f.el.querySelector<HTMLButtonElement>('[data-act="2"]')!.click();
    return {
      body: f.el.querySelector('.d-scroll')!.getBoundingClientRect().height,
      health: f.el.querySelector('.d-health')!.getBoundingClientRect().height,
      bottom: panel.getBoundingClientRect().bottom,
      actions: f.el.querySelector('.d-action-section')!.getBoundingClientRect().bottom
    };
  });
  expect(bounds.body).toBeGreaterThanOrEqual(80);
  expect(bounds.health).toBeGreaterThan(0);
  expect(bounds.actions).toBeLessThanOrEqual(bounds.bottom);
});
}

test('没有设备状态时不拿旧接收时间冒充本次同步', async ({ page }) => {
  await fixture(page);
  await page.evaluate(() => {
    const f = window.__incrementalDetail;
    f.render(f.el, f.info, undefined, f.buttons, () => {}, 'REST 测试', {
      source: { kind: 'rest', status: 'connected' }, receivedAtMs: 1700000000000
    });
  });
  await expect(page.locator('.d-updated')).toHaveText('暂无更新时间');
  await expect(page.locator('.d-updated time')).toHaveCount(0);
  await expect(page.locator('[data-act]')).toBeDisabled();
});

test('详情时间标签只显示一次时间值', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const f = window.__incrementalDetail;
    f.render(f.el, f.info, { ...f.state!, ts: 1700000000 }, f.buttons, () => {}, 'REST 测试', {
      source: { kind: 'rest', status: 'connected' }, receivedAtMs: 1700000001000, synced: true
    });
    const time = f.el.querySelector<HTMLTimeElement>('.d-updated time')!;
    const label = f.el.querySelector('.d-updated-label')!;
    return { label: label.textContent, clock: time.textContent,
      gap: time.getBoundingClientRect().left - label.getBoundingClientRect().right };
  });
  expect(result.label).toBe('更新于');
  expect(result.clock).toBeTruthy();
  expect(result.gap).toBeGreaterThanOrEqual(2);
});

test('时间无效或消失时不留下旧datetime或旧状态值', async ({ page }) => {
  await fixture(page);
  const result = await page.evaluate(() => {
    const f = window.__incrementalDetail;
    const results = [Infinity, -1, NaN, Number.MAX_VALUE, undefined, 0].map(ts => {
      f.render(f.el, f.info, { status: 'online', ts }, f.buttons, () => {}, '模拟数据');
      return { text: f.el.querySelector('.d-updated')!.textContent, datetime: f.el.querySelector('time')?.getAttribute('datetime') ?? null, states: f.el.querySelectorAll('.state-row:not(.d-metric-row)').length };
    });
    return results;
  });
  expect(result).toEqual([Infinity, -1, NaN, Number.MAX_VALUE, undefined, 0].map(ts => ({ text: ts === undefined || ts === 0 ? '暂无更新时间' : '更新时间不可用', datetime: null, states: 0 })));
});

test('电梯同一字段先读取旧值再滚动，实时文本准确且同值无重播或详情入场', async ({ page }) => {
  await fixture(page, 'no-preference');
  const result = await page.evaluate(async () => {
    const f = window.__incrementalDetail;
    f.info = { ...f.info, id: 'fixture-elevator', type: 'elevator' };
    f.render(f.el, f.info, { status: 'online', metrics: { 楼层: 1, 载荷: 0 } }, [{ label: '3F', run() {} }], () => {}, '模拟数据');
    const floor = f.el.querySelector<HTMLElement>('.d-metric-row dd')!;
    f.render(f.el, f.info, { status: 'online', metrics: { 楼层: 3, 载荷: 0 } }, [{ label: '3F', run() {} }], () => {}, '模拟数据');
    const changed = { sameNode: floor === f.el.querySelector('.d-metric-row dd'), text: floor.textContent, previous: floor.querySelector('.counter-previous')?.getAttribute('data-value'), rolling: floor.getAnimations({ subtree: true }).filter(animation => animation.id.startsWith('workbench:counter')).length, entry: f.el.getAnimations().filter(animation => animation.id === 'workbench:detail').length };
    await new Promise(resolve => setTimeout(resolve, 250));
    f.render(f.el, f.info, { status: 'online', metrics: { 楼层: 3, 载荷: 0 } }, [{ label: '3F', run() {} }], () => {}, '模拟数据');
    return { changed, repeated: { text: floor.textContent, animations: floor.getAnimations({ subtree: true }).length, entry: f.el.getAnimations().length } };
  });
  expect(result.changed.sameNode).toBe(true);
  expect(result.changed.text).toBe('3F');
  expect(result.changed.previous).toBe('1');
  expect(result.changed.rolling).toBeGreaterThan(0);
  expect(result.changed.entry).toBe(0);
  expect(result.repeated).toEqual({ text: '3F', animations: 0, entry: 0 });
});
