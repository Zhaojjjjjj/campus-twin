import { expect, test } from '@playwright/test';

test('隐藏标签页时暂停渲染，恢复可见时重新启动', async ({ page }) => {
  test.setTimeout(90000);
  await page.goto('/');
  await page.waitForFunction(() => Boolean((window as any).__twin?.engine?.renderer));
  await page.evaluate(() => {
    const engine = (window as any).__twin.engine;
    const renderer = engine.renderer;
    const setAnimationLoop = renderer.setAnimationLoop.bind(renderer);
    const calls: boolean[] = [];
    const times: number[] = [];
    renderer.setAnimationLoop = (callback: (() => void) | null) => {
      calls.push(callback !== null);
      setAnimationLoop(callback);
    };
    engine.onTick((_dt: number, time: number) => times.push(time));
    let hidden = false;
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden });
    (window as any).__setDocumentHidden = (next: boolean) => {
      hidden = next;
      document.dispatchEvent(new Event('visibilitychange'));
    };
    (window as any).__animationLoopCalls = calls;
    (window as any).__animationTimes = times;
  });

  await expect.poll(() => page.evaluate(() => (window as any).__animationTimes.length)).toBeGreaterThan(0);
  await page.evaluate(() => (window as any).__setDocumentHidden(true));
  await expect.poll(() => page.evaluate(() => (window as any).__animationLoopCalls)).toEqual([false]);
  await page.waitForTimeout(150);
  const pausedTickCount = await page.evaluate(() => (window as any).__animationTimes.length);
  await page.waitForTimeout(150);
  expect(await page.evaluate(() => (window as any).__animationTimes.length)).toBe(pausedTickCount);

  await page.evaluate(() => (window as any).__setDocumentHidden(false));
  await expect.poll(() => page.evaluate(() => (window as any).__animationLoopCalls)).toEqual([false, true]);
  await expect.poll(() => page.evaluate(() => (window as any).__animationTimes.length)).toBeGreaterThan(pausedTickCount);
});
