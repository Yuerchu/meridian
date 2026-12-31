import { defineConfig, mergeConfig } from 'vitest/config'
import viteConfig from './vite.config.ts'

export default mergeConfig(
  viteConfig,
  defineConfig({
    test: {
      globals: true,
      environment: 'jsdom',
      setupFiles: ['./src/test/setup.ts'],
      include: ['src/**/*.test.{ts,tsx}'],
      css: false,
      // Limit concurrent jsdom environments on shared development machines.
      // CI runs on dedicated 4-vCPU runners where 50% capped concurrency to 2
      // workers; 75% uses 3 workers while keeping headroom for the main thread
      // so heavy userEvent tests do not hit 5s timeouts.
      // Button's eager animation mounting is fixed upstream (#566); its separate
      // mount regression test guards that mechanism without timing assertions.
      maxWorkers: process.env.CI ? '75%' : '50%',
    },
  }),
)
