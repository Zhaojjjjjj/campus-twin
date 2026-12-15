import { test, expect } from '@playwright/test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { comparePerformance, measurePerformance, percentile, performanceCli } from '../scripts/scene-performance.mjs';

test('性能样本统计要求有效数字且门禁区分通过、失败与不可比', () => {
  expect(percentile([10, 20, 30, 40, 50], 0.5)).toBe(30);
  expect(percentile([10, 20, 30, 40, 50], 0.95)).toBe(50);
  expect(() => percentile([], 0.5)).toThrow();
  expect(() => percentile([1, Number.NaN], 0.5)).toThrow();
  expect(() => comparePerformance({ environment: {}, metrics: {} }, { environment: {}, metrics: {} }, -1)).toThrow();
  const baseline = { environment: { browser: 'same', mode: 'production' }, metrics: { floorMs: { p50: 8, p95: 16 } } };
  expect(comparePerformance(baseline, baseline).status).toBe('report-only');
  expect(comparePerformance(baseline, baseline, 0.2).status).toBe('passed');
  expect(
    comparePerformance(baseline, { ...baseline, metrics: { floorMs: { p50: 11, p95: 16 } } }, 0.2).status,
  ).toBe('failed');
  expect(
    comparePerformance(baseline, { ...baseline, environment: { browser: 'other', mode: 'production' } }, 0.2)
      .status,
  ).toBe('incomparable');
  // A missing optional heap metric is not invented or required.
  expect(comparePerformance({ ...baseline, metrics: {} }, { ...baseline, metrics: {} }, 0).status).toBe('passed');
});

test('性能门禁缺少基线时只报告，失败时写临时报告并设置退出码', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'twin-performance-gate-'));
  const previousExitCode = process.exitCode;
  try {
    const environment = { browser: 'Chrome test', platform: 'darwin', mode: 'production', samples: 3 };
    const report = {
      environment,
      build: 'test-build',
      metrics: { firstFrameMs: { p50: 20, p95: 30 }, floorMs: { p50: 10, p95: 20 } },
    };
    const baselinePath = join(dir, 'baseline.json');
    await writeFile(
      baselinePath,
      JSON.stringify({ environment, build: 'old', metrics: { floorMs: { p50: 8, p95: 16 } } }),
    );
    const measure = async () => report;
    const reportOnly = await performanceCli(['--output=' + join(dir, 'report-only.json')], { measure });
    expect(reportOnly.comparison.status).toBe('report-only');
    expect(process.exitCode).toBeUndefined();
    const passed = await performanceCli(
      ['--baseline=' + baselinePath, '--regression=0.5', '--output=' + join(dir, 'passed.json')],
      { measure },
    );
    expect(passed.comparison.status).toBe('passed');
    expect(process.exitCode).toBeUndefined();
    const failed = await performanceCli(
      ['--baseline=' + baselinePath, '--regression=0.1', '--output=' + join(dir, 'failed.json')],
      { measure },
    );
    expect(failed.comparison.status).toBe('failed');
    expect(process.exitCode).toBe(1);
    expect(JSON.parse(await readFile(join(dir, 'failed.json'), 'utf8')).comparison.status).toBe('failed');
    process.exitCode = previousExitCode;
    const incomparable = await performanceCli(
      ['--baseline=' + baselinePath, '--regression=0.5', '--output=' + join(dir, 'incomparable.json')],
      { measure: async () => ({ ...report, environment: { ...environment, browser: 'Other' } }) },
    );
    expect(incomparable.comparison.status).toBe('incomparable');
    expect(process.exitCode).toBe(1);
    await expect(measurePerformance({ samples: 2 })).rejects.toThrow('样本数');
  } finally {
    process.exitCode = previousExitCode;
    await rm(dir, { recursive: true, force: true });
  }
});
