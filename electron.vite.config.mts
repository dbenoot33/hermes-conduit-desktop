import { resolve } from 'node:path'
import { defineConfig } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { version } from './package.json'

export default defineConfig({
  main: {
    build: {
      externalizeDeps: true
    }
  },
  preload: {
    build: {
      externalizeDeps: true,
      // Each preload whole in its own file: a sandboxed page's preload can require nothing but electron, so a
      // chunk two of them share (passkeyPage.ts) would fail to load.
      isolatedEntries: true,
      // The wake listener's window gets a preload of its own (src/main/wake.ts), and so do the pages
      // that may sign in to Google (src/main/sharedBrowser.ts, src/main/browserSignIn.ts), and the
      // workbench's Browser tabs where a passkey can't open (src/main/index.ts, desktop#1143).
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/preload/index.ts'),
          wake: resolve(__dirname, 'src/preload/wake.ts'),
          googleSignIn: resolve(__dirname, 'src/preload/googleSignIn.ts'),
          benchPage: resolve(__dirname, 'src/preload/benchPage.ts'),
          // the Studio window's own: the Stage frames an agent's scene page beside it (src/main/studio/index.ts)
          studio: resolve(__dirname, 'src/preload/studio.ts')
        }
      }
    }
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    resolve: {
      // `@`: Hermes Desktop's UI components, whose own imports start at `@/` (src/vendor/hermes-ui/UPSTREAM.md).
      alias: { '@shared': resolve(__dirname, 'src/shared'), '@': resolve(__dirname, 'src/vendor/hermes-ui') }
    },
    plugins: [react()],
    // package.json's version, for what the renderer tells the plugin it is.
    define: { __APP_VERSION__: JSON.stringify(version), __PLUGIN_VERSION__: JSON.stringify(process.env.CONDUIT_PLUGIN_VERSION ?? '') },
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/renderer/index.html'),
          wake: resolve(__dirname, 'src/renderer/wake.html'),
          studio: resolve(__dirname, 'src/renderer/studio.html')
        }
      }
    }
  }
})
