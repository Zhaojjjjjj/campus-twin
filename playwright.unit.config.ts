import { defineConfig } from '@playwright/test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Pure TypeScript/Node tests: no web server and no browser launch. */
export default defineConfig({
  testDir: './tests',
  timeout: 120000,
  expect: { timeout: 5000 },
  fullyParallel: true,
  workers: '50%',
  reporter: 'list',
  outputDir: join(process.env.PI_SCRATCH_DIR ?? tmpdir(), 'campus-twin-unit-results'),
  testMatch: [
    '**/geometry.spec.ts',
    '**/furniture-products.spec.ts',
    '**/interior-plan.spec.ts',
    '**/interior-furniture.spec.ts',
    '**/*.unit.spec.ts'
  ]
});
