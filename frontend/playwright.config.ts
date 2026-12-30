import { defineConfig } from '@playwright/test'
export default defineConfig({
  testDir: 'e2e',
  use: {
    serviceWorkers: 'block',
    viewport: { width: 390, height: 844 },
  },
  webServer: {
    command: 'FORCE_COLOR=0 node_modules/.bin/vite --host 127.0.0.1 --mode e2e --port 0 --strictPort',
    wait: { stdout: /Local:\s+(?<sekai_url>http:\/\/127\.0\.0\.1:\d+\/)/ },
  },
})
