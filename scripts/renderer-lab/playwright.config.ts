import { defineConfig } from '@playwright/test'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const port = Number(process.env['LAB_PORT'] ?? 4196)
export default defineConfig({
  testDir: '.',
  testMatch: '*.spec.ts',
  workers: 1,
  retries: 0,
  timeout: 20 * 60_000,
  outputDir: join(tmpdir(), 'pianissimo-renderer-lab', 'playwright'),
  use: {
    baseURL: 'http://localhost:' + port,
    headless: true,
    viewport: { width: 1180, height: 820 },
    deviceScaleFactor: 1,
    colorScheme: 'light',
    locale: 'en-US',
    serviceWorkers: 'block',
  },
  projects: [
    {
      name: 'chromium',
      use: { browserName: 'chromium', channel: 'chromium', launchOptions: { args: ['--mute-audio'] } },
    },
    { name: 'webkit', use: { browserName: 'webkit' } },
  ],
  webServer: {
    cwd: fileURLToPath(new URL('../..', import.meta.url)),
    command:
      'node_modules/.bin/vite build -c scripts/renderer-lab/vite.config.mjs && node_modules/.bin/vite preview -c scripts/renderer-lab/vite.config.mjs --port ' +
      port +
      ' --strictPort',
    url: 'http://localhost:' + port,
    reuseExistingServer: process.env['LAB_REUSE_SERVER'] === '1',
    timeout: 180000,
  },
})
