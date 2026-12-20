import { defineConfig } from '@playwright/test';

export default defineConfig({
  testMatch: 'browser.spec.ts',
  use: {
    baseURL: 'http://127.0.0.1:4189',
    launchOptions: { executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium' },
  },
  webServer: {
    command: 'npm run build && npm run serve',
    url: 'http://127.0.0.1:4189/healthz',
    env: { SUNO_PORT: '4189', SUNO_LIVE_ENABLED: '0', SUNO_AWS_MODES: '' },
  },
});
