import { defineConfig } from '@playwright/test';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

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
    channel: 'chrome',
    viewport: { width: 1440, height: 960 },
    reducedMotion: 'reduce',
    screenshot: 'only-on-failure',
    launchOptions: {
      args: process.env.TWIN_SOFTWARE_RENDERER === '1'
        ? ['--enable-webgl', '--use-angle=swiftshader', '--enable-unsafe-swiftshader']
        : ['--enable-webgl']
    }
  },
  webServer: {
    command: 'npm run dev -- --host 127.0.0.1 --port 5185 --strictPort',
    url: 'http://127.0.0.1:5185',
    reuseExistingServer: true
  }
});
