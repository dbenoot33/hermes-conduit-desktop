/**
 * The website demo (src/renderer/demo): the renderer built as a plain web
 * page over a pretend Hermes, for hermesconduit.app/demo/. `pnpm build:demo`
 * writes it to out/demo.
 */
import { resolve } from 'node:path'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { version } from './package.json'

export default defineConfig({
  root: resolve(__dirname, 'src/renderer/demo'),
  base: './',
  resolve: { alias: { '@shared': resolve(__dirname, 'src/shared'), '@': resolve(__dirname, 'src/vendor/hermes-ui') } },
  plugins: [react()],
  define: { __APP_VERSION__: JSON.stringify(version), __PLUGIN_VERSION__: JSON.stringify('') },
  build: {
    outDir: resolve(__dirname, 'out/demo'),
    emptyOutDir: true,
    chunkSizeWarningLimit: 8000
  }
})
