import os from 'node:os';
import path from 'node:path';
import { defineConfig, devices } from '@playwright/test';

const port = Number(process.env.E2E_PORT || '3100');
const externalBaseURL = process.env.E2E_BASE_URL?.trim();
const baseURL = externalBaseURL || `http://127.0.0.1:${port}`;
const reuseExistingServer = Boolean(externalBaseURL);

// Persist a single run ID across main runner and worker processes without
// touching disk during `--list` discovery.
const runId =
  process.env.E2E_RUN_ID ||
  (process.env.E2E_RUN_ID = `run-${process.pid}-${Date.now()}`);

const isolatedDataDir =
  process.env.E2E_DATA_DIR ||
  path.join(os.tmpdir(), `daedanwi-e2e-${runId}`);

const dbPath =
  process.env.E2E_DB_PATH || path.join(isolatedDataDir, 'e2e.sqlite');

const uploadDir =
  process.env.E2E_UPLOAD_DIR || path.join(isolatedDataDir, 'uploads');

// Expose resolved isolated paths to optional teardown/debug helpers via env.
process.env.E2E_DATA_DIR = isolatedDataDir;
process.env.E2E_DB_PATH = dbPath;
process.env.E2E_UPLOAD_DIR = uploadDir;

export default defineConfig({
  testDir: './e2e',
  testIgnore: ['**/test-results/**', '**/helpers/**'],
  outputDir: './e2e/test-results/artifacts',
  globalTeardown: './e2e/globalTeardown.ts',

  // SQLite single-writer determinism across specs; concurrency/race bursts
  // run explicitly via Promise.all inside individual API specs.
  fullyParallel: false,
  workers: 1,

  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 1 : 0,
  timeout: 60_000,
  expect: {
    timeout: 10_000,
  },

  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: './e2e/test-results/html-report' }],
  ],

  use: {
    baseURL,
    locale: 'ko-KR',
    timezoneId: 'Asia/Seoul',
    extraHTTPHeaders: {
      'Accept-Language': 'ko-KR,ko;q=0.9',
    },
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    video: 'off',
  },

  // Mutually exclusive filename suffixes guarantee EVERY spec runs exactly once
  // under `pnpm exec playwright test` (zero duplicate execution or inflated counts).
  projects: [
    {
      name: 'api',
      testMatch: /.*\.api\.spec\.ts$/,
      use: {
        baseURL,
      },
    },
    {
      name: 'desktop',
      testMatch: /.*\.desktop\.spec\.ts$/,
      use: {
        ...devices['Desktop Chrome'],
        browserName: 'chromium',
        viewport: { width: 1280, height: 800 },
        locale: 'ko-KR',
        timezoneId: 'Asia/Seoul',
      },
    },
    {
      name: 'mobile',
      testMatch: /.*\.mobile\.spec\.ts$/,
      use: {
        browserName: 'chromium',
        viewport: { width: 390, height: 844 },
        isMobile: true,
        hasTouch: true,
        deviceScaleFactor: 2,
        locale: 'ko-KR',
        timezoneId: 'Asia/Seoul',
      },
    },
  ],

  webServer: {
    command: 'mkdir -p "$UPLOAD_DIR" && node server/dist/index.js',
    url: `${baseURL}/api/health`,
    reuseExistingServer,
    timeout: 60_000,
    stdout: 'pipe',
    stderr: 'pipe',
    env: {
      ...process.env,
      NODE_ENV: 'test',
      PORT: String(port),
      DB_PATH: dbPath,
      UPLOAD_DIR: uploadDir,
      MAINTENANCE_KEY:
        process.env.E2E_MAINTENANCE_KEY || 'e2e-maintenance-key',
      JWT_SECRET:
        process.env.E2E_JWT_SECRET ||
        'e2e-jwt-secret-key-at-least-32-bytes-long',
      ENCRYPTION_KEY:
        process.env.E2E_ENCRYPTION_KEY ||
        '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    },
  },
});
