import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@lan-memory/protocol': path.join(rootDir, 'packages/protocol/src/index.ts'),
      '@lan-memory/core-kernel': path.join(rootDir, 'packages/core-kernel/src/index.ts'),
      '@lan-memory/master': path.join(rootDir, 'packages/master/src/index.ts'),
      '@lan-memory/worker-daemon': path.join(rootDir, 'packages/worker-daemon/src/index.ts'),
      '@lan-memory/plugin-dsh': path.join(rootDir, 'packages/plugin-dsh/src/index.ts'),
      '@lan-memory/plugin-antigravity': path.join(rootDir, 'packages/plugin-antigravity/src/index.ts'),
      '@lan-memory/plugin-sleep-distiller': path.join(rootDir, 'packages/plugin-sleep-distiller/src/index.ts'),
      cordis: path.join(rootDir, 'packages/core-kernel/node_modules/cordis/lib/index.js'),
    },
  },
  test: {
    environment: 'node',
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/helpers/vitest-env-setup.ts'],
    testTimeout: 30000,
    hookTimeout: 15000,
  },
});
