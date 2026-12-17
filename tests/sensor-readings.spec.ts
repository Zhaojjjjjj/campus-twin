import { test, expect, type Page } from '@playwright/test';
import type { TwinSource } from '../src/data/types';
import { SensorReadings, SENSOR_SAMPLE_MAX_AGE_MS } from '../src/data/sensor-readings';

const EPOCH = 1_800_000_000_000;

test('timestamped samples order independently per metric and age from sample time', () => {
  const readings = new SensorReadings();
  const initial = readings.merge(undefined, { 温度: 26, 湿度: 50 }, EPOCH / 1000, EPOCH)!;
  const humidity = readings.merge(initial, { 湿度: 55 }, EPOCH / 1000 + 20, EPOCH + 20_000)!;
  expect(humidity).toEqual({ 温度: 26, 湿度: 55 });
  expect(readings.merge(humidity, { 温度: 21 }, EPOCH / 1000 - 1, EPOCH + 50_000)).toBeUndefined();
  expect(readings.merge(humidity, { 温度: 22 }, EPOCH / 1000, EPOCH + 50_000)).toBeUndefined();
  expect(readings.merge(humidity, { 温度: 23 }, undefined, EPOCH + 50_000)).toBeUndefined();
  expect(readings.freshness(EPOCH + SENSOR_SAMPLE_MAX_AGE_MS).get('温度')?.status).toBe('stale');
  expect(readings.freshness(EPOCH + SENSOR_SAMPLE_MAX_AGE_MS).get('湿度')?.status).toBe('fresh');
});

test('unversioned readings are unverified and future packets cannot block recovery', () => {
  const readings = new SensorReadings();
  const initial = readings.merge(undefined, { CO2: 480 }, undefined, EPOCH)!;
  expect(readings.freshness(EPOCH).get('CO2')?.status).toBe('unverified');
  expect(readings.freshness(EPOCH + SENSOR_SAMPLE_MAX_AGE_MS).get('CO2')?.status).toBe('stale');
  expect(readings.merge(initial, { CO2: 540 }, EPOCH / 1000 + 600, EPOCH)).toBeUndefined();
  const next = readings.merge(initial, { CO2: 510 }, EPOCH / 1000 - 1, EPOCH)!;
  expect(next.CO2).toBe(510);
  expect(readings.freshness(EPOCH).get('CO2')?.status).toBe('fresh');
});

async function ready(page: Page) {
  await page.route('**/@vite/client', route => route.fulfill({ contentType: 'text/javascript', body: '' }));
  await page.goto('/');
  await page.waitForFunction(() => Boolean(window.__twin?.store));
}

test('sensor inspector keeps a stale reading visible and marks only that metric', async ({ page }) => {
  await ready(page);
  await page.clock.install({ time: EPOCH });
  await page.evaluate(() => {
    const { store, showAssetDetail } = window.__twin;
    const remote: TwinSource = {
      label: 'WebSocket 测试', kind: 'ws', health: { kind: 'ws', status: 'connected' },
      start() {}, stop() {}, command() {}, injectAlarm() {}, onEvent() {}
    };
    store.bindSource(remote);
    store.setState('A-F3-SE-1', { status: 'online', ts: 1_800_000_000, metrics: { 温度: 27, 湿度: 51 } });
    showAssetDetail('A-F3-SE-1');
  });
  const temperature = page.locator('.d-metric-row', { hasText: '温度' });
  const humidity = page.locator('.d-metric-row', { hasText: '湿度' });
  await expect(temperature).toContainText('27°C');
  await expect(temperature).not.toContainText('已过期');
  await page.clock.fastForward(40_000);
  await page.evaluate(() => {
    const { store } = window.__twin;
    store.setState('A-F3-SE-1', { status: 'online', ts: 1_800_000_040, metrics: { 湿度: 60 } });
    store.setState('A-F3-SE-1', { ts: 1_799_999_999, metrics: { 温度: 19 } });
  });
  await page.clock.fastForward(21_000);
  await expect(page.locator('.d-status-text')).toHaveText('在线');
  await expect(temperature).toContainText('27°C');
  await expect(temperature).toContainText('已过期');
  await expect(humidity).toContainText('60%');
  await expect(humidity).not.toContainText('已过期');
  await page.evaluate(() => {
    const { store } = window.__twin;
    store.setState('A-F3-SE-1', { status: 'online' });
    store.setState('A-F3-SE-1', { metrics: { CO2: 510 } });
  });
  await expect(temperature).toContainText('已过期');
  await expect(page.locator('.d-metric-row', { hasText: 'CO2' })).toContainText('采样时间未知');
  await page.evaluate(() => {
    const { store } = window.__twin;
    store.setState('A-F3-SE-1', { ts: 1_800_000_061, metrics: { 温度: 25 } });
  });
  await expect(temperature).toContainText('25°C');
  await expect(temperature).not.toContainText('已过期');
});
