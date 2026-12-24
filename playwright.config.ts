import { defineConfig, devices } from '@playwright/test';

const port = process.env.PLAYWRIGHT_PORT ?? '5000';
const baseURL = process.env.PLAYWRIGHT_BASE_URL ?? `http://localhost:${port}`;

export default defineConfig({
  testDir: './e2e',
  timeout: 30000,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  reporter: process.env.CI ? [['html'], ['github']] : [['list']],
  use: {
    baseURL,
    trace: 'on-first-retry',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: {
    command: 'npm run build && npm run start',
    url: baseURL,
    reuseExistingServer: !process.env.CI,
    timeout: 120000,
    env: {
      NODE_ENV: 'production',
      PORT: port,
      VITE_MULTIPLAYER: 'true',
      // Enable themed games for the theme-rounds E2E (STE-167). Additive: rooms
      // created without a theme still take the unchanged flow.
      VITE_THEME_ROUNDS: 'true',
      // Enable pub mode for the host and join E2E (STE-338). Additive: hosting
      // still starts on the turn-based game.
      VITE_PUB_MODE: 'true',
    },
  },
});
