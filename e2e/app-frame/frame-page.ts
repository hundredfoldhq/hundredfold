/**
 * Builds a stand-in dashboard and the frame's own page, and serves them at an address no server has, with the content policies
 * they have in an installed app, or in a browser. Nothing else is running: no gateway and no shell.
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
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
function policies(origin: string): { dashboard?: string; frame: string } {
  if (inBrowser()) return { frame: appFramePolicy(new URL(origin).host) }
  const shell = path.resolve('packages/shell/src-tauri')
  const conf = JSON.parse(fs.readFileSync(path.join(shell, 'tauri.conf.json'), 'utf8')) as { app: { security: { csp: string } } }
  const macro = /concat!\(([\s\S]*?)\n\s*\)/.exec(fs.readFileSync(path.join(shell, 'src/app_frame.rs'), 'utf8'))?.[1]
  if (!macro) throw new Error('the frame policy is not where this test reads it')
  const frame = [...macro.matchAll(/"([^"]*)"|\$shell/g)].map((part) => part[1] ?? origin).join('')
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
  /** The apps are not waited for. */
  wait?: boolean
}

interface Served {
  /** Where the dashboard is open. */
  at?: string
  /** How long the script of the frames takes to come, which may change. */
  script?: { takes: number }
  /** By a server, and not by the browser's own tools: WebKit then has two frames share a load, as it does with a gateway. */
  really?: boolean
}

type Answer = { contentType: string; headers: Record<string, string>; body: string | Buffer }

/** What is at each address of the stand-in, if anything is. */
function answers(apps: TestApp[], without: Without, origin: string, slow?: { takes: number }): (at: string) => Promise<Answer | null> {
  const policy = policies(origin)
  const withPolicy = (value?: string): Record<string, string> => (value ? { 'content-security-policy': value } : {})
  const built = (name: string, contentType: string, value?: string): Answer => ({ contentType, headers: withPolicy(value), body: fs.readFileSync(path.join(BUILT, name)) })
  return async (at) => {
    if (at === '/') return { contentType: 'text/html', headers: withPolicy(policy.dashboard), body: html(apps) }
    if (at === '/dashboard.js') return built('dashboard.js', 'text/javascript')
    if (at === '/app-frame.html') return built('app-frame.html', 'text/html', without.policy ? undefined : policy.frame)
    if (at !== '/app-frame.js' || without.script) return null
    if (slow) await new Promise((resolve) => setTimeout(resolve, slow.takes))
    return built('app-frame.js', 'text/javascript')
  }
}

async function serve(page: Page, answer: (origin: string) => ReturnType<typeof answers>): Promise<string> {
  const server = http.createServer(async (request, response) => {
    const got = await answering(new URL(request.url!, origin).pathname)
    if (!got) return void response.writeHead(404).end()
    response.writeHead(200, { 'content-type': got.contentType, 'cache-control': 'no-cache', ...got.headers }).end(got.body)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  const answering = answer(origin)
  page.once('close', () => {
    server.closeAllConnections()
    server.close()
  })
  return origin
}

/** Without a server: nothing is there but this. */
async function pretend(page: Page, origin: string, answer: ReturnType<typeof answers>): Promise<void> {
  await page.route((url) => url.origin === origin, async (route) => {
    const got = await answer(new URL(route.request().url()).pathname)
    return got ? route.fulfill(got) : route.abort()
  })
}

/** Has the stand-in at an address, and returns that. */
async function standIn(page: Page, apps: TestApp[], without: Without, { at = ORIGIN, script, really }: Served): Promise<string> {
  if (really) return serve(page, (origin) => answers(apps, without, origin, script))
  await pretend(page, at, answers(apps, without, at, script))
  return at
}

export async function openFramePage(page: Page, apps: TestApp[], without: Without = {}, served: Served = {}): Promise<void> {
  // Only in the dashboard's own window, as the shell has it.
  if (!inBrowser()) await page.addInitScript("if (window === top) window.__HUNDREDFOLD_NATIVE__ = { platform: 'linux', appFrames: true }")
  const origin = await standIn(page, apps, without, served)
  await page.goto(`${origin}/`, { waitUntil: without.wait ? 'commit' : 'load' })
  if (without.wait) await page.waitForFunction(() => 'framePage' in window)
  if (without.script || without.wait) return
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
