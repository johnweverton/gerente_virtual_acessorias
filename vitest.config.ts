import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const srcDir = fileURLToPath(new URL('./src/', import.meta.url));

export default defineConfig({
  resolve: {
    // Espelha o subpath import "#src/*" (condição "source") do package.json.
    alias: [{ find: /^#src\/(.*)$/, replacement: `${srcDir}$1` }],
  },
  test: {
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/setup/block-network.ts'],
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      reporter: ['text', 'text-summary'],
    },
  },
});
