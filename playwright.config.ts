import { defineConfig } from '@playwright/test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const softwareRendering = process.env.TWIN_SOFTWARE_RENDERER === '1';

export default defineConfig({
  testDir: './tests',
  timeout: 25000,
  expect: { timeout: 3500 },
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  outputDir: join(process.env.PI_SCRATCH_DIR ?? tmpdir(), 'campus-twin-test-results'),
  use: {
    baseURL: 'http://127.0.0.1:5185',
    ...(process.env.CI ? {} : { channel: 'chrome' }),
    viewport: { width: 1440, height: 960 },
    reducedMotion: 'reduce',
    screenshot: 'only-on-failure',
    launchOptions: {
      args: softwareRendering
        ? ['--enable-webgl', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
        : ['--enable-webgl']
    }
  },
  projects: [
    {
      name: 'campus',
      testIgnore: [
        '**/tidewalk-*.spec.ts',
        '**/geometry.spec.ts',
        '**/furniture-products.spec.ts',
        '**/interior-plan.spec.ts',
        '**/interior-furniture.spec.ts',
        '**/*.unit.spec.ts'
      ]
    },
    { name: 'tidewalk', testMatch: '**/tidewalk-*.spec.ts' }
  ],
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 5185 --strictPort',
    url: 'http://127.0.0.1:5185',
    reuseExistingServer: true
  }
});
