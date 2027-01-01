import { defineConfig, normalizePath, transformWithEsbuild, type Plugin, type PluginOption, type ProxyOptions } from 'vite'
import react from '@vitejs/plugin-react-swc'
import { vanillaExtractPlugin } from '@vanilla-extract/vite-plugin'
import { VitePWA } from 'vite-plugin-pwa'
import fs from 'node:fs'
import path from 'node:path'
import { CODENAME } from '../hundredfold/src/shared/codename-constant'
import { blankAffineLogos, shippedCodeCheck } from '../hundredfold/scripts/shipped-code-check.mjs'
import { swapFunctions } from '../hundredfold/scripts/swap-functions.mjs'
import { appFramePage } from './vite.app-frame-dev'
import { notesEditorDevDeps } from './vite.notes-editor-dev'
import { notesEditorStyles } from './vite.notes-editor-styles'

/**
 * What it takes to compile the notes editor (`@blocksuite/*`), which is published as TypeScript source with its
 * styles in `.css.ts` files. Its styles are held inside the editor on the way through. Its classes are written for class fields that are assigned after a constructor's
 * parameter properties, so its files, and only its files, are compiled that way; its decorators are lowered here
 * too, since Rollup cannot read them.
 */
export function notesEditorSources(): PluginOption[] {
  const editorSource = /\/node_modules\/@blocksuite\/(?!.*\.css\.ts$).*\.ts$/
  const lower: Plugin = {
    name: 'hundredfold-notes-editor-sources',
    enforce: 'pre',
    transform(code, id) {
      // The dev server's ids carry a version after a `?`.
      if (!editorSource.test(id.split('?')[0])) return
      return transformWithEsbuild(code, id, { target: 'es2022', tsconfigRaw: { compilerOptions: { useDefineForClassFields: false } } })
    },
  }
  // The document store brings three single-function lodash packages, which look for Node's `global`. The bundler
  // answers that with a helper it shares out of the app's React file, which the app would then download for the
  // editor's sake. `globalThis` needs none.
  const lodashGlobal: Plugin = {
    name: 'hundredfold-notes-editor-lodash-global',
    enforce: 'pre',
    transform(code, id) {
      if (!/\/node_modules\/lodash\.[a-z]+\/index\.js$/.test(id)) return
      return { code: code.replace("typeof global == 'object' && global && global.Object === Object && global", 'globalThis'), map: null }
    },
  }
  // Ahead of `lower`, so that it reads the file as published.
  const swaps = swapFunctions(path.resolve(__dirname, 'src/lib/notes-editor-patches'))
  // The highlighter's main entry would put a file in the build for every language and theme it has.
  const highlighter: Plugin = {
    name: 'hundredfold-notes-editor-highlighter',
    enforce: 'pre',
    resolveId: (source) => (source === 'shiki' ? path.resolve(__dirname, 'src/lib/notes-editor/shiki.ts') : null),
  }
  return [swaps, blankAffineLogos(), notesEditorStyles(), lower, lodashGlobal, highlighter, vanillaExtractPlugin()]
}

/**
 * The notes editor's place in the app's build.
 *
 * No screen imports it yet, so it is emitted here: it is compiled, sized and licence-checked with everything else.
 * Rollup is told it loads after the app, which keeps what both use in the app's own files.
 *
 * The service worker downloads `assets/index-*` at start, and many of the editor's own files would be called
 * that. So a file of that name the editor uses is named `editor-index-*`, unless the app itself imports it outright
 * at start.
 */
function notesEditorChunk(): Plugin {
  // As Vite spells module ids: with forward slashes, on Windows too.
  const page = normalizePath(path.resolve(__dirname, 'index.html'))
  const entry = normalizePath(path.resolve(__dirname, 'src/lib/notes-editor/index.ts'))
  let editor = new Set<string>()
  let start = new Set<string>()
  return {
    name: 'hundredfold-notes-editor-chunk',
    apply: 'build',
    buildStart() {
      this.emitFile({ type: 'chunk', id: entry, name: 'notes-editor', implicitlyLoadedAfterOneOf: [page], preserveSignature: 'exports-only' })
    },
    renderStart() {
      const reach = (from: string, lazyToo: boolean): Set<string> => {
        const seen = new Set<string>()
        const queue = [from]
        for (let id = queue.pop(); id !== undefined; id = queue.pop()) {
          if (seen.has(id)) continue
          seen.add(id)
          const info = this.getModuleInfo(id)
          if (info) queue.push(...info.importedIds, ...(lazyToo ? info.dynamicallyImportedIds : []))
        }
        return seen
      }
      editor = reach(entry, true)
      start = reach(page, false)
    },
    outputOptions(options) {
      const editors = (ids: string[]) => ids.some((id) => editor.has(id)) && !ids.some((id) => start.has(id))
      return {
        ...options,
        chunkFileNames: (chunk) => (chunk.name === 'index' && editors(chunk.moduleIds) ? 'assets/editor-[name]-[hash].js' : 'assets/[name]-[hash].js'),
      }
    },
  }
}

/**
 * The service worker's warm-up script, written with the codename in its cache name. It cannot live in
 * `public/` as a static file: that copies it verbatim, and the cache it fills has to be named like the one
 * the navigation rule in `runtimeCaching` reads.
 */
function shellWarmScript(): Plugin {
  return {
    name: 'hundredfold-shell-warm-script',
    apply: 'build',
    generateBundle() {
      const template = fs.readFileSync(path.resolve(__dirname, 'sw-shell-warm.template.js'), 'utf8')
      this.emitFile({ type: 'asset', fileName: 'sw-shell-warm.js', source: template.replaceAll('__CODENAME__', CODENAME) })
    },
  }
}

/**
 * pdf.js's data files, served from the app's own origin: the character maps (CJK text in a font a PDF does not carry),
 * the 14 standard fonts and the image decoders (JPEG 2000, JBIG2). The library asks for one
 * only when a file needs it, so none is in the entry, a chunk or the service worker's precache; they are emitted as
 * plain assets under a path that carries pdf.js's version, which the gateway serves as immutable (see
 * `lib/pdf/load-pdf.ts`, which builds the same path from the library's own version). The scripting engine
 * (quickjs) is left out: scripts in a PDF never run. So are the colour profiles (`iccs/`) and the wasm that applies
 * them (`qcms_bg.wasm`): with `useWorkerFetch` off the library turns ICC handling off and never asks for them.
 */
function pdfjsData(): Plugin {
  const root = path.resolve(__dirname, 'node_modules/pdfjs-dist')
  const { version } = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')) as { version: string }
  const prefix = `assets/pdfjs-${version}/`
  const skip = /^(wasm\/quickjs|wasm\/qcms)/
  const files = (): string[] =>
    ['cmaps', 'standard_fonts', 'wasm']
      .flatMap((dir) => fs.readdirSync(path.join(root, dir)).map((name) => `${dir}/${name}`))
      .filter((file) => !skip.test(file))
  return {
    name: 'hundredfold-pdfjs-data',
    generateBundle() {
      for (const file of files()) {
        this.emitFile({ type: 'asset', fileName: prefix + file, source: fs.readFileSync(path.join(root, file)) })
      }
    },
    configureServer(server) {
      server.middlewares.use(`/${prefix}`, (req, res, next) => {
        const file = decodeURIComponent((req.url ?? '').split('?')[0]).replace(/^\//, '')
        if (!files().includes(file)) return next()
        res.setHeader('Content-Type', file.endsWith('.js') ? 'text/javascript' : file.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream')
        res.end(fs.readFileSync(path.join(root, file)))
      })
    },
  }
}

/**
 * The UI face is only discoverable once the stylesheet has downloaded and
 * parsed, which puts the one font every screen draws a full round trip behind
 * the HTML. Only the latin variable file is preloaded: latin-ext and the mono
 * weights are conditional on what a page actually renders, and preloading a
 * font that never gets drawn is a wasted request.
 */
function preloadUiFont(): Plugin {
  const uiFont = /^assets\/inter-latin-var-[^/]+\.woff2$/
  return {
    name: 'hundredfold-preload-ui-font',
    apply: 'build',
    transformIndexHtml: {
      order: 'post',
      handler(html, ctx) {
        const emitted = Object.keys(ctx.bundle ?? {}).find((name) => uiFont.test(name))
        if (!emitted) {
          throw new Error(
            'hundredfold-preload-ui-font: no inter-latin-var woff2 in the bundle. ' +
              'If the file was renamed, update the pattern; if the face was dropped, drop this plugin.',
          )
        }
        return {
          html,
          tags: [
            {
              tag: 'link',
              // Fonts are fetched in CORS mode even same-origin; without
              // crossorigin the preload misses and the browser fetches twice.
              attrs: { rel: 'preload', as: 'font', type: 'font/woff2', crossorigin: '', href: `/${emitted}` },
              injectTo: 'head-prepend',
            },
          ],
        }
      },
    },
  }
}

/**
 * changeOrigin rewrites Host to the gateway, which leaves the gateway nothing to
 * match a socket's Origin against, so it refused every one.
 * Pass on the host the browser dialled, as a reverse proxy does. The browser
 * sets Host, so a page on another origin cannot choose it.
 */
const forwardDialledHostOnUpgrade: NonNullable<ProxyOptions['configure']> = (proxy) => {
  proxy.on('proxyReqWs', (proxyReq, req) => {
    if (!proxyReq.getHeader('x-forwarded-host') && req.headers.host) {
      proxyReq.setHeader('x-forwarded-host', req.headers.host)
    }
  })
}

/** What the dashboard's source imports by name, shared with the build of the installed app's frame. */
export const appAliases: Record<string, string> = {
  '@': path.resolve(__dirname, 'src'),
  // The app SDK is a specifier, not a package: a real package would need its own build and React peer, and a
  // second React copy is what an app's page must never get.
  '@hundredfold/app': path.resolve(__dirname, 'src/apps/sdk/app.ts'),
  // This one resolves at build time: the module is runtime code the bundle
  // really carries. It is a pure leaf with an empty import list, which is
  // what keeps that safe with no polyfills.
  '@hundredfold/fallback-map-wire': path.resolve(__dirname, '../hundredfold/src/shared/fallback-map-wire.ts'),
  // Another pure leaf: the chain editor refuses a chain in the config loader's words.
  '@hundredfold/fallback-chain-wire': path.resolve(__dirname, '../hundredfold/src/shared/fallback-chain-wire.ts'),
  // And another: where the page of an app's frame can be framed, by the rule its policy is made by.
  '@hundredfold/app-frame-policy': path.resolve(__dirname, '../hundredfold/src/shared/app-frame-policy.ts'),
  // A pure leaf again: what the token analytics screen asks for and is answered.
  '@hundredfold/usage-analytics-wire': path.resolve(__dirname, '../hundredfold/src/shared/usage-analytics-wire.ts'),
  // The same leaf treatment as the line above, and for the same reason: the
  // editor has to judge a model id by the rule the config loader judges it
  // by, and a second copy of that rule is a second answer waiting to drift.
  '@hundredfold/model-id': path.resolve(__dirname, '../hundredfold/src/shared/model-id.ts'),
  '@hundredfold/calendar-settings': path.resolve(__dirname, '../hundredfold/src/shared/calendar-settings.ts'),
  // The codename is one literal for the whole repo: the gateway's names and the
  // browser's are built from the same line, so they cannot disagree.
  '@hundredfold/codename': path.resolve(__dirname, '../hundredfold/src/shared/codename-constant.ts'),
  '@hundredfold/legacy-names': path.resolve(__dirname, '../hundredfold/src/shared/legacy/names.ts'),
}

export default defineConfig(() => {
  const gatewayPort = process.env.GATEWAY_PORT ?? '7777'
  return {
    plugins: [
      react(),
      shippedCodeCheck(),
      notesEditorSources(),
      notesEditorChunk(),
      preloadUiFont(),
      shellWarmScript(),
      pdfjsData(),
      appFramePage(__dirname),
      VitePWA({
        // Registered from main.tsx instead, so the one call site is greppable.
        injectRegister: null,
        // public/manifest.webmanifest is hand-written and already linked from
        // index.html; a generated second manifest would just contradict it.
        manifest: false,
        workbox: {
          // Named rather than **/*.js on purpose: out/assets holds ~350 files,
          // most of them per-language Prism chunks behind a lazy route. The
          // shell is the entry, the vendor chunks, the entry CSS, the fonts and
          // the icons — precaching the rest would cost megabytes nobody reads.
          globPatterns: [
            'manifest.webmanifest',
            'apple-touch-icon.png',
            'icons/*.png',
            'icons/*.svg',
            'assets/index-*.js',
            'assets/vendor-*.js',
            'assets/index-*.css',
            'assets/*.woff2',
          ],
          // A superseded hashed chunk the user cannot clear is a permanent bug,
          // so old precaches are dropped rather than left to age out.
          cleanupOutdatedCaches: true,
          // vite-plugin-pwa defaults this to 'index.html', which registers a
          // precache-first NavigationRoute ahead of everything below. The
          // navigation rule in runtimeCaching replaces it, and sw-shell-warm.js
          // seeds the cache that rule falls back to.
          navigateFallback: undefined,
          importScripts: ['/sw-shell-warm.js'],
          runtimeCaching: [
            // Todos, sessions and the roster are a live ledger. A cached
            // snapshot rendered without a staleness marker is worse than an
            // honest "gateway unreachable", so /api never enters a cache.
            // Stated explicitly so a future default cannot quietly start
            // caching it.
            {
              urlPattern: ({ url }: { url: URL }) => url.pathname.startsWith('/api/'),
              handler: 'NetworkOnly',
            },
            // The document, and only the document, is fetched fresh. Serving it
            // from the precache instead (workbox's navigateFallback) would mean
            // a deploy needs two reloads to take effect: the first still boots
            // the old index and only then installs the new worker. The chunks,
            // CSS and fonts it references still come from the precache, so this
            // costs one small round trip and keeps the paint instant.
            //
            // The cache key is pinned rather than left per-URL: every client
            // route resolves to the same index, and a per-URL cache would make
            // /todos offline depend on having visited /todos while online.
            {
              // Nor a webhook's address: its reply is whatever an app wrote, and would be kept as the dashboard. Nor what a
              // frame shows, such as the page a custom app runs in.
              urlPattern: ({ request, url }: { request: Request; url: URL }) =>
                request.mode === 'navigate' && request.destination === 'document' && url.pathname !== '/app-frame.html' && !url.pathname.startsWith('/api/') && !url.pathname.startsWith('/hooks/'),
              handler: 'NetworkFirst',
              options: {
                cacheName: `${CODENAME}-app-shell`,
                networkTimeoutSeconds: 3,
                plugins: [{ cacheKeyWillBeUsed: async () => '/index.html' }],
              },
            },
          ],
          skipWaiting: true,
          clientsClaim: true,
        },
      }),
    ],
    resolve: { alias: appAliases },
    optimizeDeps: notesEditorDevDeps(__dirname),
    // A worker is bundled apart from the app, and would get the editor's packages as published.
    worker: { plugins: () => [shippedCodeCheck(), ...notesEditorSources()] },
    build: {
      outDir: 'out',
      emptyOutDir: true,
      sourcemap: false,
      rollupOptions: {
        output: {
          manualChunks(id) {
            const normalized = id.split(path.sep).join('/')
            if (!normalized.includes('/node_modules/')) return
            if (
              normalized.includes('/node_modules/react/') ||
              normalized.includes('/node_modules/react-dom/') ||
              normalized.includes('/node_modules/scheduler/')
            ) {
              return 'vendor-react'
            }
            if (
              normalized.includes('/node_modules/react-router/') ||
              normalized.includes('/node_modules/react-router-dom/')
            ) {
              return 'vendor-router'
            }
            if (
              normalized.includes('/node_modules/@tanstack/react-query/') ||
              normalized.includes('/node_modules/@tanstack/query-core/')
            ) {
              return 'vendor-query'
            }
            // React Aria deliberately gets no bucket. One shared bucket is
            // all-or-nothing: a single primitive in the shell drags every
            // primitive any route uses into the first load. Left alone, Rollup
            // puts each primitive with the route that needs it.
          },
        },
      },
    },
    server: {
      proxy: {
        '/api': {
          target: `http://127.0.0.1:${gatewayPort}`,
          changeOrigin: true,
          // An app's shared-data socket lives under /api. Only its
          // upgrade takes the forwarded host: a plain /api request carrying one
          // would lose the gateway's loopback same-origin trust.
          ws: true,
          configure: forwardDialledHostOnUpgrade,
        },
        '/ws': {
          target: `ws://127.0.0.1:${gatewayPort}`,
          ws: true,
          changeOrigin: true,
          configure: forwardDialledHostOnUpgrade,
        },
      },
    },
  }
})
