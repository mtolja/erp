import { fileURLToPath } from 'node:url';
import swc from 'unplugin-swc';
import { defineConfig } from 'vitest/config';

// SWC is needed because esbuild does not emit decorator metadata, which NestJS DI relies on.
export default defineConfig({
  plugins: [swc.vite({ module: { type: 'es6' } })],
  // Test against domain sources, so a stale dist/ can never hide a change.
  resolve: { alias: { '@erp/domain': fileURLToPath(new URL('../../packages/domain/src/index.ts', import.meta.url)) } },
  test: {
    projects: [
      { extends: true, test: { name: 'unit', include: ['src/**/*.test.ts'] } },
      {
        extends: true,
        test: {
          name: 'integration',
          include: ['test/**/*.test.ts'],
          fileParallelism: false,
          env: { LOG_LEVEL: 'fatal' },
          testTimeout: 30_000,
          hookTimeout: 60_000,
        },
      },
    ],
  },
});
