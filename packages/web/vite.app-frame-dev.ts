/**
 * The page a custom app's frame shows, under `pnpm dev`. The dev server serves modules, which a page with no origin cannot
 * load, so the page is built as it is for a release: at the first ask, and again after a change to the source.
 */
import path from 'node:path'
import { build, type Plugin, type Rollup } from 'vite'
import { APP_FRAME_FILE, appFramePolicy } from '../hundredfold/src/shared/app-frame-policy'

const SCRIPT = 'app-frame.js'

async function buildPage(root: string): Promise<Map<string, string | Uint8Array>> {
  const built = await build({ root, configFile: path.join(root, 'vite.app-frame.config.ts'), logLevel: 'warn', build: { write: false } })
  const outputs = (Array.isArray(built) ? built : [built]) as Rollup.RollupOutput[]
  return new Map(outputs.flatMap(({ output }) => output).map((file) => [file.fileName, file.type === 'chunk' ? file.code : file.source]))
}

export function appFramePage(root: string): Plugin {
  let page: ReturnType<typeof buildPage> | undefined
  return {
    name: 'hundredfold-app-frame-dev',
    apply: 'serve',
    configureServer(server) {
      server.watcher.on('all', () => {
        page = undefined
      })
      server.middlewares.use((req, res, next) => {
        const name = (req.url ?? '').split('?')[0]!.slice(1)
        if (name !== APP_FRAME_FILE && name !== SCRIPT) return next()
        page ??= buildPage(root)
        page.then((files) => {
          res.setHeader('Cache-Control', 'no-cache')
          res.setHeader('Content-Type', name === SCRIPT ? 'text/javascript' : 'text/html')
          if (name === APP_FRAME_FILE) res.setHeader('Content-Security-Policy', appFramePolicy(req.headers.host ?? ''))
          res.end(files.get(name))
        }, next)
      })
    },
  }
}
