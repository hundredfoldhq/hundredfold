// A real gateway with more than one person at it, for the specs that need it: it asks who is there, one browser is paired
// as its person's own, and others come by an invitation. Every word is made up.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, type Browser, type Page } from '@playwright/test'
import { gatewayToken } from '../chat-grid-drop/chat-grid-drop.helpers'
import { intoNotes, newOwnNote } from '../notes-tabs/notes-app'
import { noteTools } from './agent-tools'

const THEME = process.env.HUNDREDFOLD_VERIFY_THEME ?? 'dark'
const home = () => process.env.HUNDREDFOLD_VERIFY_HOME!
const config = () => path.join(home(), 'config.yaml')
const as = () => ({ ...process.env, HOME: path.dirname(home()), HUNDREDFOLD_HOME: home(), HUNDREDFOLD_REPO: path.resolve('.') })

/** The sandbox's gateway again, asking for sign-in or not. */
export function restart(signIn: boolean): void {
  fs.writeFileSync(config(), fs.readFileSync(config(), 'utf8').replace(/authRequired: (true|false)/, `authRequired: ${signIn}`))
  for (const command of ['stop', 'start']) {
    execFileSync(path.resolve('scripts/hundredfold-sandbox.sh'), [command, 'notes-page-verification'], { env: as(), stdio: 'pipe' })
  }
}

/** An owner signed in confirms their own account as the operator's, as Settings does. Every other owner then reads nothing of theirs. */
export async function confirmOperator(asThem: Page): Promise<void> {
  const { principal } = (await (await asThem.request.get('/api/auth/state')).json()) as { principal: { user: { id: string } } }
  const confirmed = await asThem.request.patch('/api/calendar/operator-account', { data: { accountId: principal.user.id, confirm: true } })
  expect(confirmed.status(), await confirmed.text()).toBe(200)
}

/** Taken back by the same person, for whatever runs after. */
export async function unconfirmOperator(asThem: Page): Promise<void> {
  const shared = await asThem.request.patch('/api/calendar/operator-account', { data: { accountId: null, share: true } })
  expect(shared.status(), await shared.text()).toBe(200)
}

async function browserFor(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' })
  await context.addInitScript((theme) => {
    localStorage.setItem('hundredfold-onboarded', 'true')
    localStorage.setItem('hundredfold-theme', theme)
  }, THEME)
  return context.newPage()
}

/** The person whose gateway it is, paired as their own browser is. */
export async function owner(browser: Browser): Promise<Page> {
  const page = await browserFor(browser)
  const said = execFileSync(process.execPath, [path.resolve('packages/hundredfold/dist/bin/hundredfold.js'), 'pair'], { env: as(), encoding: 'utf8' })
  const code = /Code:\s*(\S+)/.exec(said)![1]!
  expect((await page.request.post('/api/auth/pair', { data: { code } })).status()).toBe(200)
  return page
}

/**
 * Somebody with an account of their own who came by an invitation, an instance owner unless said otherwise. Made once in a run and signed in
 * after that: no second owner can be invited while the operator's account is not confirmed.
 */
export async function invited(browser: Browser, asOwner: Page, displayName: string, instanceRole: 'owner' | 'member' = 'owner', mailbox = displayName.split(' ')[0]!.toLowerCase()): Promise<Page> {
  const page = await browserFor(browser)
  const email = `${mailbox}@example.test`
  const password = 'a long made up passphrase'
  if ((await page.request.post('/api/auth/login', { data: { email, password } })).ok()) return page
  const sent = await asOwner.request.post('/api/people/invites', { data: { email, instanceRole }, headers: { authorization: `Bearer ${gatewayToken()}` } })
  expect(sent.ok(), await sent.text()).toBe(true)
  const { link } = (await sent.json()) as { link: string }
  const accepted = await page.request.post('/api/auth/invites/accept', { data: { token: link.split('#')[1], displayName, password } })
  expect(accepted.status(), await accepted.text()).toBe(200)
  return page
}

export const SECOND = 'Ivy Marsh'
export const tabOf = (page: Page) => page.locator('[data-note-tab]').filter({ visible: true })
export const saving = (page: Page) => tabOf(page).locator('[data-note-saving]')

export async function ready(page: Page) {
  await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
}

export interface Together {
  first: Page
  second: Page
  /** The note, as an agent's tools name it. */
  note: string
  agent: ReturnType<typeof noteTools>
  errors: string[]
  done(): Promise<void>
}

/** Makes a note of the first person's with these lines, opens it in the second browser too, and names it as tools do. */
export async function fresh(first: Page, second: Page, title: string, typed: string[]): Promise<string> {
  await first.goto('/notes', { waitUntil: 'networkidle' })
  await intoNotes(first)
  await newOwnNote(first)
  await ready(first)
  await tabOf(first).getByRole('textbox', { name: 'Title' }).click()
  await first.keyboard.type(title)
  for (const line of typed) {
    await first.keyboard.press('Enter')
    await first.keyboard.type(line)
  }
  await expect(saving(first)).toHaveText('Saved')
  const address = new URL(first.url()).pathname
  await second.goto(address, { waitUntil: 'networkidle' })
  await ready(second)
  return `people/${address.split('/').at(-1)}.md`
}

/** A note of the first person's, open in both browsers, and an agent ready to write to it. */
export async function together(browser: Browser, title: string, typed: string[]): Promise<Together> {
  const errors: string[] = []
  const first = await owner(browser)
  first.on('pageerror', (error) => errors.push(error.message))
  await first.goto('/', { waitUntil: 'networkidle' })
  const listed = (await (await first.request.get('/api/sessions')).json()) as { sessions?: Array<{ id: string }> } | Array<{ id: string }>
  const chat = (Array.isArray(listed) ? listed : listed.sessions!)[0]!.id
  const second = await invited(browser, first, SECOND)
  second.on('pageerror', (error) => errors.push(error.message))
  await second.goto('/', { waitUntil: 'networkidle' })
  const note = await fresh(first, second, title, typed)

  const agent = noteTools(chat)
  await agent.start()
  return {
    first, second, agent, errors, note,
    done: async () => {
      agent.stop()
      await second.context().close()
      await first.context().close()
    },
  }
}
