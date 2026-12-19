import { test, expect } from '@playwright/test';
import { resolveDataSource } from '../src/config/data-source';
import type { DataSrcCfg } from '../src/config/campus';

test('resolveDataSource returns base unchanged when no query or env overrides exist', () => {
  const base: DataSrcCfg = { mode: 'mock' };
  expect(resolveDataSource(base, '', {})).toBe(base);
  expect(resolveDataSource(base, '?foo=bar', {})).toBe(base);
});

test('resolveDataSource applies URL query over env and validates protocols and pollMs', () => {
  const base: DataSrcCfg = { mode: 'mock' };
  const fromEnv = resolveDataSource(base, '', {
    VITE_DATA_SOURCE_MODE: 'rest',
    VITE_DATA_SOURCE_REST_URL: 'https://api.example.com/twin',
    VITE_DATA_SOURCE_REST_POLL_MS: '5000'
  });
  expect(fromEnv).toEqual({
    mode: 'rest',
    restUrl: 'https://api.example.com/twin',
    restPollMs: 5000
  });

  const fromQuery = resolveDataSource(base, '?source=ws&wsUrl=wss%3A%2F%2Ftwin.example.com%2Fstream', {
    VITE_DATA_SOURCE_MODE: 'rest',
    VITE_DATA_SOURCE_REST_URL: 'https://api.example.com/twin'
  });
  expect(fromQuery).toEqual({
    mode: 'ws',
    wsUrl: 'wss://twin.example.com/stream',
    restUrl: 'https://api.example.com/twin'
  });

  // Relative REST paths are accepted; protocol-relative or script URLs are rejected
  expect(resolveDataSource(base, '?source=rest&restUrl=%2Fapi%2Ftwin&restPollMs=1500')).toEqual({
    mode: 'rest',
    restUrl: '/api/twin',
    restPollMs: 1500
  });
  expect(resolveDataSource(base, '?source=ws&wsUrl=javascript%3Aalert(1)')).toEqual({
    mode: 'ws'
  });
  expect(resolveDataSource(base, '?source=rest&restUrl=//evil.example.com&restPollMs=-10')).toEqual({
    mode: 'rest'
  });
});
