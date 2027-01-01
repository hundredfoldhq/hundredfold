/**
 * The page a custom app's frame shows, under `pnpm dev`. The dev server serves modules, which a page with no origin cannot
 * load, so the page is built as it is for a release: at the first ask, and again after a change to the source.
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'
import type { Plugin } from 'vite'
import { APP_FRAME_FILE, appFramePolicy, asksForAppFrame } from '../hundredfold/src/shared/app-frame-policy'

const SCRIPT = 'app-frame.js'

/** In a process of its own: what this one is for, which is development, would go into the page. */
export async function buildPage(root: string): Promise<Map<string, string>> {
  const out = await fs.mkdtemp(path.join(os.tmpdir(), 'hundredfold-app-frame-dev-'))
  try {
    const vite = path.join(root, 'node_modules/vite/bin/vite.js')
    await promisify(execFile)(process.execPath, [vite, 'build', '-c', 'vite.app-frame.config.ts', '--outDir', out, '--logLevel', 'warn'], { cwd: root, env: { ...process.env, NODE_ENV: 'production' } })
    const read = async (name: string) => [name, await fs.readFile(path.join(out, name), 'utf8')] as const
    return new Map(await Promise.all([APP_FRAME_FILE, SCRIPT].map(read)))
  } finally {
    await fs.rm(out, { recursive: true, force: true })
  }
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
        const asked = (req.url ?? '').split('?')[0]!
        const name = asksForAppFrame(asked) ? APP_FRAME_FILE : SCRIPT
        if (name === SCRIPT && asked !== `/${SCRIPT}`) return next()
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
