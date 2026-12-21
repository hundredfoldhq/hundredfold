import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import type { Browser, Page } from '@playwright/test'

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
  const bin = process.env.HUNDREDFOLD_VERIFY_CLI
  if (!bin) throw new Error('HUNDREDFOLD_VERIFY_CLI is required')
  const home = instanceHome()
  return execFileSync(process.execPath, [bin, ...args], { env: { PATH: process.env.PATH, HOME: path.dirname(home), HUNDREDFOLD_HOME: home }, encoding: 'utf8' })
}

function pairingCode(): string {
  const out = cli('pair')
  const code = /Code:\s*(\S+)/.exec(out)?.[1]
  if (!code) throw new Error(`no pairing code in: ${out}`)
  return code
}

export const signInNeeded = async (page: Page): Promise<boolean> =>
  ((await (await page.request.get('/api/auth/state')).json()) as { authRequired: boolean }).authRequired

/** A page of its own context at `route`, signed in if the gateway asks. */
export async function open(browser: Browser, size: typeof DESKTOP, route: string): Promise<Page> {
  const context = await browser.newContext({ baseURL: process.env.HUNDREDFOLD_VERIFY_URL, viewport: size, screen: size, hasTouch: size === PHONE, serviceWorkers: 'block' })
  await context.addInitScript(() => localStorage.setItem('hundredfold-onboarded', 'true'))
  const page = await context.newPage()
  if (await signInNeeded(page)) {
    const paired = await page.request.post('/api/auth/pair', { data: { code: pairingCode() } })
    if (!paired.ok()) throw new Error(`pairing answered ${paired.status()}`)
  }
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
