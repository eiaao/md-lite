import { defineConfig } from 'vite';
import { svelte } from '@sveltejs/vite-plugin-svelte';
import { readdirSync, readFileSync } from 'node:fs';

/** What PDF.js reads as it needs it (src/lib/pdf.js); the dev server takes it from node_modules. */
const pdfData = {
  name: 'pdf-data',
  apply: 'build',
  generateBundle() {
    const root = new URL('./node_modules/pdfjs-dist/', import.meta.url);
    for (const folder of ['cmaps', 'standard_fonts', 'wasm']) {
      for (const name of readdirSync(new URL(folder, root))) {
        // Scripting is left out, and WebAssembly is not allowed.
        if (/quickjs|\.wasm$/i.test(name)) continue;
        this.emitFile({ type: 'asset', fileName: `pdfjs/${folder}/${name}`, source: readFileSync(new URL(`${folder}/${name}`, root)) });
      }
    }
  },
};

export default defineConfig({
  plugins: [svelte(), pdfData],
  clearScreen: false,
  // The changelog is in the folder above. Rust's build output is large: watching it holds up the first page.
  server: { port: 5173, strictPort: true, fs: { allow: ['..'] }, watch: { ignored: ['**/src-tauri/**'] } },
  envPrefix: ['VITE_', 'TAURI_ENV_'],
  build: {
    target: 'es2022',
    outDir: 'dist',
    emptyOutDir: true,
    chunkSizeWarningLimit: 3000,
    reportCompressedSize: false,
  },
  resolve: process.env.VITEST ? { conditions: ['browser'] } : undefined,
  test: {
    environment: 'jsdom',
    include: ['tests/unit/**/*.test.js'],
    setupFiles: ['tests/unit/setup.js'],
  },
});
