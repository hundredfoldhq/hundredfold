import { execFile, execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, type Browser, type Page } from '@playwright/test'

/**
 * The throwaway gateway the apps specs drive. `HUNDREDFOLD_VERIFY_HOME` is its instance directory and
 * `HUNDREDFOLD_VERIFY_CLI` its `hundredfold.js`, which mints a pairing code when the gateway asks for sign-in and runs
 * app functions from outside the page.
 */
export const DESKTOP = { width: 1440, height: 900 }
export const PHONE = { width: 390, height: 844 }

const artifacts = process.env.HUNDREDFOLD_VERIFY_ARTIFACTS

export function instanceHome(): string {
  const home = process.env.HUNDREDFOLD_VERIFY_HOME
  if (!home) throw new Error('HUNDREDFOLD_VERIFY_HOME is required')
  return home
}

export const shot = async (page: Page, name: string) => {
  if (artifacts) await page.screenshot({ path: path.join(artifacts, `${name}.png`), animations: 'disabled' })
}

/** One `hundredfold` command against this instance, with nothing of the caller's own environment. */
export function cli(...args: string[]): string {
  return execFileSync(process.execPath, [cliBin(), ...args], { env: cliEnv(), encoding: 'utf8' })
}

function cliBin(): string {
  const bin = process.env.HUNDREDFOLD_VERIFY_CLI
  if (!bin) throw new Error('HUNDREDFOLD_VERIFY_CLI is required')
  return bin
}

/** What a `hundredfold` command against this instance is given; `sessionId` makes it one that session ran. */
function cliEnv(sessionId?: string): NodeJS.ProcessEnv {
  const home = instanceHome()
  return { PATH: process.env.PATH, HOME: path.dirname(home), HUNDREDFOLD_HOME: home, ...(sessionId ? { HUNDREDFOLD_SESSION_ID: sessionId } : {}) }
}

/** A command run as a session would run it, or without blocking the test: its output and how it ended. */
export function run(args: string[], options: { sessionId?: string } = {}): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    execFile(process.execPath, [cliBin(), ...args], { env: cliEnv(options.sessionId), encoding: 'utf8' }, (error, stdout, stderr) => {
      resolve({ code: error ? Number(error.code ?? 1) : 0, output: `${stdout}${stderr}` })
    })
  })
}

/** `hundredfold-sandbox.sh stop` or `start` on this instance, for what has to survive a restart. */
export function sandbox(command: 'stop' | 'start'): void {
  const home = process.env.HUNDREDFOLD_VERIFY_HOST_HOME
  if (!home) throw new Error('HUNDREDFOLD_VERIFY_HOST_HOME is required')
  execFileSync(path.resolve('scripts/hundredfold-sandbox.sh'), [command, 'apps'], { env: { ...process.env, HOME: home }, stdio: 'ignore' })
}

/** A request to the gateway from a signed-in page, as the dashboard makes it. */
export const api = <T = unknown>(page: Page, url: string, body?: unknown) => page.evaluate(async ([to, payload]) => {
  const response = await fetch(to as string, payload === null ? undefined : { method: 'POST', headers: { 'content-type': 'application/json' }, body: payload as string })
  return { status: response.status, body: await response.json().catch(() => null) }
}, [url, body === undefined ? null : JSON.stringify(body)]) as Promise<{ status: number; body: T }>

function pairingCode(): string {
  const out = cli('pair')
  const code = /Code:\s*(\S+)/.exec(out)?.[1]
  if (!code) throw new Error(`no pairing code in: ${out}`)
  return code
}

export const signInNeeded = async (page: Page): Promise<boolean> =>
  ((await (await page.request.get('/api/auth/state')).json()) as { authRequired: boolean }).authRequired

/** Pairs the page's browser with the gateway, when it asks for sign-in. */
export async function signIn(page: Page): Promise<void> {
  if (!(await signInNeeded(page))) return
  const paired = await page.request.post('/api/auth/pair', { data: { code: pairingCode() } })
  if (!paired.ok()) throw new Error(`pairing answered ${paired.status()}`)
}

/** A page of its own context at `route`, signed in if the gateway asks. */
export async function open(browser: Browser, size: typeof DESKTOP, route: string): Promise<Page> {
  const context = await browser.newContext({ baseURL: process.env.HUNDREDFOLD_VERIFY_URL, viewport: size, screen: size, hasTouch: size === PHONE, serviceWorkers: 'block' })
  await context.addInitScript(() => localStorage.setItem('hundredfold-onboarded', 'true'))
  const page = await context.newPage()
  await signIn(page)
  await page.goto(route)
  return page
}

export const configText = () => fs.readFileSync(path.join(instanceHome(), 'config.yaml'), 'utf8')
export const writeConfig = (text: string) => fs.writeFileSync(path.join(instanceHome(), 'config.yaml'), text)
const appFile = (id: string, file: string) => path.join(instanceHome(), 'apps', id, file)
export const writeAppFile = (id: string, file: string, text: string) => fs.writeFileSync(appFile(id, file), text)
export const editApp = (id: string, file: string, from: string, to: string) => writeAppFile(id, file, fs.readFileSync(appFile(id, file), 'utf8').replace(from, to))

/** Turns an app on from the page, as its switch does, and gives the status the gateway answered. */
export const enable = (page: Page, id: string) => page.evaluate(async (app) => {
  const response = await fetch(`/api/apps/${app}/enabled`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ enabled: true }) })
  return response.status
}, id)

const argvDir = () => path.join(process.env.HUNDREDFOLD_VERIFY_HOST_HOME!, 'argv')

/** What the stand-in engine was launched with for the turn carrying `marker`. */
function engineRun(marker: string): string[] | undefined {
  for (const file of fs.readdirSync(argvDir())) {
    const args = fs.readFileSync(path.join(argvDir(), file), 'utf8').split('\0')
    if (args.some((arg) => arg.includes(marker))) return args
  }
}

interface McpServer { command: string; args: string[]; env: Record<string, string> }

/** The tool list an MCP server answers over stdio, as the engine would read it. */
function toolsOf(server: McpServer): Promise<unknown[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(server.command, server.args, { env: { PATH: process.env.PATH, ...server.env }, stdio: ['pipe', 'pipe', 'ignore'] })
    let out = ''
    const timer = setTimeout(() => { child.kill(); reject(new Error('no tool list')) }, 20_000)
    const send = (message: object) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`)
    child.stdout.on('data', (chunk) => {
      out += String(chunk)
      for (const line of out.split('\n').slice(0, -1)) {
        const reply = JSON.parse(line) as { id?: number; result?: { tools: unknown[] } }
        if (reply.id !== 2) continue
        clearTimeout(timer)
        child.kill()
        resolve(reply.result!.tools)
      }
    })
    send({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'apps-e2e', version: '1' } } })
    send({ method: 'notifications/initialized' })
    send({ id: 2, method: 'tools/list', params: {} })
  })
}

/** Everything a new agent session is given: the added system prompt, the tools, the manual and the skills it loads. */
export async function agentContext(page: Page, marker: string): Promise<Record<string, string>> {
  const created = await api<{ id: string }>(page, '/api/sessions', { prompt: marker })
  if (created.status >= 300) throw new Error(`session answered ${created.status}`)
  let args: string[] | undefined
  await expect.poll(() => (args = engineRun(marker)), { timeout: 20_000 }).toBeTruthy()
  const after = (flag: string) => args![args!.indexOf(flag) + 1]!
  const servers = (JSON.parse(fs.readFileSync(after('--mcp-config'), 'utf8')) as { mcpServers: Record<string, McpServer> }).mcpServers
  const tools: string[] = []
  for (const [name, server] of Object.entries(servers)) tools.push(`${name}: ${JSON.stringify(await toolsOf(server))}`)
  const home = instanceHome()
  const read = (file: string) => (fs.existsSync(path.join(home, file)) ? fs.readFileSync(path.join(home, file), 'utf8') : '')
  const list = (dir: string) => (fs.existsSync(path.join(home, dir)) ? fs.readdirSync(path.join(home, dir)).sort().join(' ') : '')
  // What names this one session or this one moment differs between any two sessions.
  const neutral = (text: string) => text.replaceAll(marker, 'MARKER').replaceAll(created.body.id, 'SESSION').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, 'TIME').replace(/web:\d+/g, 'web:TIME')
  return {
    prompt: neutral(after('--append-system-prompt')),
    tools: neutral(tools.join('\n')),
    manual: read('CLAUDE.md') + read('AGENTS.md'),
    skills: `${list('skills')} | ${list('.claude/skills')} | ${list('.agents/skills')}`,
  }
}
