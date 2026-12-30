import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  envDir: false,
  cacheDir: process.env.LOCAL_API ? 'node_modules/.vite-dev' : 'node_modules/.vite',
  plugins: [vue()],
  server: {
    proxy: process.env.LOCAL_API
      ? {
          '/api': process.env.LOCAL_API,
          '/healthz': process.env.LOCAL_API,
        }
      : undefined,
  },
})
