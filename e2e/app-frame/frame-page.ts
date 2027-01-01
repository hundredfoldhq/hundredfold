/**
 * Builds a stand-in dashboard and the frame's own page, and serves them at an address no server has, with the content policies
 * they have in an installed app, or in a browser. Nothing else is running: no gateway and no shell.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type FrameLocator, type Page } from '@playwright/test'
import { appFramePolicy } from '../../packages/hundredfold/src/shared/app-frame-policy'
import '../../packages/web/src/apps/frame/testing/frame-page'

export const ORIGIN = 'http://tauri.localhost'
const WEB = path.resolve('packages/web')
/** Set by the setup, in the process the workers start from. */
const BUILT = (process.env.HUNDREDFOLD_APP_FRAME_BUILD ??= fs.mkdtempSync(path.join(os.tmpdir(), 'hundredfold-app-frame-')))

/** Playwright's global setup: one build for every browser. Returns what takes it away. */
export default function buildFramePage(): () => void {
  for (const config of ['vite.app-frame.config.ts', 'vite.app-frame-test.config.ts']) {
    execFileSync(process.execPath, [path.join(WEB, 'node_modules/vite/bin/vite.js'), 'build', '-c', config, '--outDir', BUILT, '--logLevel', 'warn'], { cwd: WEB, stdio: 'inherit' })
  }
  return () => fs.rmSync(BUILT, { recursive: true, force: true })
}

/** Whether the app runs as in a browser, where its page stands in a holder, and not as in an installed app. */
const inBrowser = () => test.info().project.metadata.inBrowser === true

/** The policies as their sources have them, so that a change there is tried here. A browser's dashboard has none. */
function policies(): { dashboard?: string; frame: string } {
  if (inBrowser()) return { frame: appFramePolicy(new URL(ORIGIN).host) }
  const shell = path.resolve('packages/shell/src-tauri')
  const conf = JSON.parse(fs.readFileSync(path.join(shell, 'tauri.conf.json'), 'utf8')) as { app: { security: { csp: string } } }
  const macro = /concat!\(([\s\S]*?)\n\s*\)/.exec(fs.readFileSync(path.join(shell, 'src/app_frame.rs'), 'utf8'))?.[1]
  if (!macro) throw new Error('the frame policy is not where this test reads it')
  const frame = [...macro.matchAll(/"([^"]*)"|\$shell/g)].map((part) => part[1] ?? ORIGIN).join('')
  return { dashboard: conf.app.security.csp, frame }
}

/** One app, as the code of its `index.tsx` would be bundled. */
export interface TestApp {
  name: string
  source: string
  /** Whether it stands in a note. */
  note?: boolean
}

const escaped = (source: string) => source.replaceAll('</', '<\\/')

function html(apps: TestApp[]): string {
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Dashboard</title>
<style>body{margin:0}textarea{display:block;box-sizing:border-box;width:400px;height:80px}[data-app]{display:flex;width:400px;height:200px}</style>
<textarea aria-label="Message"></textarea>
${apps.map(({ name, source, note }) => `<div data-app="${name}"${note ? ' data-note' : ''}></div><script type="text/plain" id="source-${name}">${escaped(source)}</script>`).join('\n')}
<script src="/dashboard.js"></script>`
}

/** What the page of the frames goes without, to try what is left. */
interface Without {
  policy?: boolean
  script?: boolean
}

export async function openFramePage(page: Page, apps: TestApp[], without: Without = {}): Promise<void> {
  const policy = policies()
  // Only in the dashboard's own window, as the shell has it.
  if (!inBrowser()) await page.addInitScript("if (window === top) window.__HUNDREDFOLD_NATIVE__ = { platform: 'linux', appFrames: true }")
  const built = (name: string) => fs.readFileSync(path.join(BUILT, name))
  await page.route(`${ORIGIN}/**`, (route) => {
    const at = new URL(route.request().url()).pathname
    const script = at.endsWith('.js')
    if (without.script && at === '/app-frame.js') return route.abort()
    return route.fulfill({
      contentType: script ? 'text/javascript' : 'text/html',
      headers: at === '/app-frame.html' ? (without.policy ? {} : { 'content-security-policy': policy.frame }) : policy.dashboard ? { 'content-security-policy': policy.dashboard } : {},
      body: at === '/' ? html(apps) : built(path.basename(at)),
    })
  })
  await page.goto(`${ORIGIN}/`)
  if (without.script) return
  for (const { name } of apps) await expect.poll(() => said(page)).toContain(`${name} loaded`)
  // A press while an app is still starting can be reported late, and the keyboard is then given a moment after it.
  await page.waitForTimeout(300)
}

/** The app's own page. */
export function appPage(page: Page, name: string): FrameLocator {
  const inDashboard = page.frameLocator(`iframe[data-app-frame="${name}"]`)
  return inBrowser() ? inDashboard.frameLocator('iframe') : inDashboard
}

export const said = (page: Page): Promise<string[]> => page.evaluate(() => window.framePage.said)
export const tell = (page: Page, name: string, message: unknown): Promise<void> => page.evaluate(([to, what]) => window.framePage.tell(to as string, what), [name, message])
