import { defineConfig } from 'vitest/config';
import { svelte } from '@sveltejs/vite-plugin-svelte';

export default defineConfig({
  // Relative asset paths, so the build can be hosted from any folder.
  base: './',
  plugins: [svelte()],
  // Verovio ships its WebAssembly inline, so its (lazy) chunk is large by design.
  build: { target: 'es2022', chunkSizeWarningLimit: 10000 },
  test: { environment: 'jsdom' },
});
