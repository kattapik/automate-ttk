import { defineConfig } from 'vite';
import tailwindcss from '@tailwindcss/vite';
const target = 'http://127.0.0.1:3456';
export default defineConfig({
  plugins: [tailwindcss()],
  build: { outDir: 'dist/client' },
  server: { host: '127.0.0.1', proxy: { '/api': target, '/book': target, '/check-avail': target } },
});
