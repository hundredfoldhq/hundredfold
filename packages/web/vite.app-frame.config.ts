import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react-swc'
import { appAliases } from './vite.config'

/**
 * The page of the frame a custom app runs in (src/apps/frame/runtime): in an installed app always, and in a browser inside a
 * note. It goes beside the web UI, which is built first, so the service worker's list of files to fetch at start has none of it.
 * The script is a classic one, because the frame's origin is opaque and a module script would fail its CORS check.
 */
const PAGE = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width,initial-scale=1" />
    <title>Hundredfold app</title>
    <style>html,body,#root{height:100%;margin:0;background:transparent!important;overscroll-behavior:auto!important}#root{display:flex;flex-direction:column;overflow:auto}[data-fills-box]{flex-grow:1!important}[data-fills-box=whole]{border-radius:0!important}</style>
  </head>
  <body>
    <div id="root"></div>
    <script src="/app-frame.js"></script>
  </body>
</html>
`

function framePage(): Plugin {
  return {
    name: 'hundredfold-app-frame-page',
    generateBundle() {
      this.emitFile({ type: 'asset', fileName: 'app-frame.html', source: PAGE })
    },
  }
}

export default defineConfig({
  plugins: [react(), framePage()],
  resolve: { alias: appAliases },
  define: { 'process.env.NODE_ENV': '"production"' },
  publicDir: false,
  build: {
    outDir: 'out',
    emptyOutDir: false,
    sourcemap: false,
    lib: { entry: 'src/apps/frame/runtime/main.tsx', formats: ['iife'], name: 'HundredfoldAppFrame', fileName: () => 'app-frame.js' },
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
})
