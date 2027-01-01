import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Same "@/..." alias as tsconfig.json, so tests can cover modules that use it.
export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('.', import.meta.url)) } },
});
