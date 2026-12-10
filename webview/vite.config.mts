import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

const here = fileURLToPath(new URL('.', import.meta.url));
const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// One JS file and one CSS file with fixed names: the extension host references them directly in a CSP-locked page.
export default defineConfig({
  root: here,
  plugins: [react()],
  base: './',
  build: {
    outDir: r('../dist/webview'),
    emptyOutDir: true,
    target: 'es2022',
    modulePreload: false,
    cssCodeSplit: false,
    sourcemap: false,
    chunkSizeWarningLimit: 1500,
    rollupOptions: {
      input: r('./src/main.tsx'),
      output: {
        entryFileNames: 'index.js',
        assetFileNames: (a) => (a.names?.some((n) => n.endsWith('.css')) ? 'index.css' : 'assets/[name][extname]'),
        codeSplitting: false,
      },
    },
  },
  define: { 'process.env.NODE_ENV': JSON.stringify('production') },
});
