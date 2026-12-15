import { fileURLToPath } from 'node:url'

import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
    },
  },
  test: {
    environment: 'jsdom',
    include: ['src/**/*.test.ts', 'src/**/*.test.tsx'],
    setupFiles: ['src/test-setup.ts'],
    restoreMocks: true,
    testTimeout: 15000,
    // jsdom startup dominates the suite runtime with process-per-file pools;
    // vmThreads keeps per-file isolation while reusing worker threads, which
    // cuts most of the repeated environment cost.
    pool: 'vmThreads',
    // The legacy channel-management suite lazily transforms a large module.
    // With one worker per CPU it can starve under the full-suite fan-out and
    // time out nondeterministically; two workers keep it reliable without
    // materially changing total runtime.
    maxWorkers: 2,
  },
})
