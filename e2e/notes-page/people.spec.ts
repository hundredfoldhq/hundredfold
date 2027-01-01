// One canvas with two people and an agent on it, on a real gateway that asks who is there: the person who paired their
// browser, somebody they invite as an owner of the instance, and an agent writing through its own tools. A board member
// has no screen for notes yet. Every word is made up.
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Browser, type Page } from '@playwright/test'
import { gatewayToken } from '../chat-grid-drop/chat-grid-drop.helpers'
import { intoNotes, sidebar } from '../notes-tabs/notes-app'
import { noteTools } from './agent-tools'

const SHOTS = process.env.HUNDREDFOLD_VERIFY_SHOTS
const THEME = process.env.HUNDREDFOLD_VERIFY_THEME ?? 'dark'
const home = () => process.env.HUNDREDFOLD_VERIFY_HOME!
const config = () => path.join(home(), 'config.yaml')
const as = () => ({ ...process.env, HOME: path.dirname(home()), HUNDREDFOLD_HOME: home(), HUNDREDFOLD_REPO: path.resolve('.') })

const tabOf = (page: Page) => page.locator('[data-note-tab]').filter({ visible: true })
const bar = (page: Page) => tabOf(page).getByRole('toolbar', { name: 'Canvas tools' })

/** The sandbox's gateway again, asking for sign-in or not. */
function restart(signIn: boolean): void {
  fs.writeFileSync(config(), fs.readFileSync(config(), 'utf8').replace(/authRequired: (true|false)/, `authRequired: ${signIn}`))
  for (const command of ['stop', 'start']) {
    execFileSync(path.resolve('scripts/hundredfold-sandbox.sh'), [command, 'notes-page-verification'], { env: as(), stdio: 'pipe' })
  }
}

test.beforeAll(() => restart(true))
test.afterAll(() => restart(false))

async function browserFor(browser: Browser): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, serviceWorkers: 'block' })
  await context.addInitScript((theme) => {
    localStorage.setItem('hundredfold-onboarded', 'true')
    localStorage.setItem('hundredfold-theme', theme)
  }, THEME)
  return context.newPage()
}

/** The person whose gateway it is, paired as their own browser is. */
async function owner(browser: Browser): Promise<Page> {
  const page = await browserFor(browser)
  const said = execFileSync(process.execPath, [path.resolve('packages/hundredfold/dist/bin/hundredfold.js'), 'pair'], { env: as(), encoding: 'utf8' })
  const code = /Code:\s*(\S+)/.exec(said)![1]!
  expect((await page.request.post('/api/auth/pair', { data: { code } })).status()).toBe(200)
  return page
}

/** Somebody with an account of their own, who came by an invitation. */
async function invited(browser: Browser, asOwner: Page, name: string): Promise<Page> {
  const email = `${name.split(' ')[0]!.toLowerCase()}@example.test`
  const sent = await asOwner.request.post('/api/people/invites', { data: { email, instanceRole: 'owner' }, headers: { authorization: `Bearer ${gatewayToken()}` } })
  const { link } = (await sent.json()) as { link: string }
  const page = await browserFor(browser)
  const accepted = await page.request.post('/api/auth/invites/accept', { data: { token: link.split('#')[1], displayName: name, password: 'a long made up passphrase' } })
  expect(accepted.status(), await accepted.text()).toBe(200)
  return page
}

async function canvas(page: Page): Promise<void> {
  await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
  await tabOf(page).getByRole('button', { name: 'Show as canvas' }).click()
  await expect(bar(page)).toBeVisible()
  await page.waitForTimeout(1500)
}

/** What is on the canvas as this browser holds it: each element's kind and place, and the cards' words. */
const held = (page: Page) => page.evaluate(() => {
  type Element = { id: string; type: string; xywh?: string }
  const { store } = (document.querySelector('[data-note-tab] editor-host') as unknown as { std: { store: { getModelsByFlavour(flavour: string): unknown[] } } }).std
  const surface = store.getModelsByFlavour('affine:surface')[0] as { elementModels: Element[] }
  return {
    things: surface.elementModels.map((one) => `${one.type} ${one.type === 'shape' ? one.xywh : ''}`).toSorted(),
    words: (store.getModelsByFlavour('affine:paragraph') as Array<{ props: { text: { toString(): string } } }>).map((one) => one.props.text.toString()),
  }
})

async function draw(page: Page, tool: 'Shape' | 'Arrow', from: [number, number], to: [number, number]): Promise<void> {
  await bar(page).getByRole('button', { name: tool }).click()
  await page.keyboard.press('Escape')
  await page.mouse.move(...from)
  await page.mouse.down()
  await page.mouse.move(...to, { steps: 8 })
  await page.mouse.up()
}

test('two people and an agent work on one canvas', async ({ browser }) => {
  test.setTimeout(240_000)
  const first = await owner(browser)
  await first.goto('/', { waitUntil: 'networkidle' })
  const listed = (await (await first.request.get('/api/sessions')).json()) as { sessions?: Array<{ id: string }> } | Array<{ id: string }>
  const chat = (Array.isArray(listed) ? listed : listed.sessions!)[0]!.id
  await first.locator('nav[aria-label="Primary"]').getByRole('button', { name: 'Notes', exact: true }).click()
  await intoNotes(first)
  await sidebar(first).getByRole('button', { name: 'New note' }).click()
  await expect(tabOf(first)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
  await tabOf(first).getByRole('textbox', { name: 'Title' }).click()
  await first.keyboard.type('Village fair')
  await first.keyboard.press('Enter')
  await first.keyboard.type('Stalls along the green.')
  await expect(tabOf(first).locator('[data-note-saving]')).toHaveText('Saved')
  const address = new URL(first.url()).pathname
  const note = address.split('/').at(-1)!

  const second = { page: await invited(browser, first, 'Ada Fox') }
  await second.page.goto('/', { waitUntil: 'networkidle' })
  await second.page.goto(address, { waitUntil: 'networkidle' })
  await canvas(second.page)
  await canvas(first)
  const same = async () => {
    await expect.poll(async () => JSON.stringify(await held(second.page))).toBe(JSON.stringify(await held(first)))
  }

  // Each draws, and the other sees it. Then one joins the other's shape to their own, and the other moves one.
  await draw(first, 'Shape', [500, 520], [620, 600])
  await same()
  await draw(second.page, 'Shape', [900, 520], [1020, 600])
  await expect.poll(async () => (await held(first)).things.length).toBe(2)
  await draw(first, 'Arrow', [620, 560], [900, 560])
  await expect.poll(async () => (await held(second.page)).things.filter((one) => one.startsWith('connector')).length).toBe(1)
  await second.page.waitForTimeout(700)
  const before = (await held(first)).things
  // The arrow is still selected where it was drawn: its end is followed there when the other moves what it is joined to.
  const end = tabOf(first).locator('.line-end')
  const endWas = (await end.boundingBox())!.y
  await bar(second.page).getByRole('button', { name: 'Select' }).click()
  await second.page.mouse.move(900, 580)
  await second.page.mouse.down()
  await second.page.mouse.move(900, 700, { steps: 8 })
  await second.page.mouse.up()
  await expect.poll(async () => (await held(first)).things).not.toEqual(before)
  await same()
  await expect.poll(async () => (await end.boundingBox())!.y - endWas).toBeGreaterThan(40)

  // The agent adds a line to the card, and both see it, marked as its own.
  const agent = noteTools(chat)
  await agent.start()
  const read = await agent.call('read_note', { path: `people/${note}.md` })
  expect(read.refused, read.text).toBe(false)
  const saved = await agent.call('update_note', { path: `people/${note}.md`, expectedRevision: JSON.parse(read.text).note.revision, append: 'Tombola by the gate.' })
  expect(saved.refused, saved.text).toBe(false)
  for (const page of [first, second.page]) {
    await expect(tabOf(page).locator('affine-edgeless-note')).toContainText('Tombola by the gate.')
    await expect(tabOf(page).locator('[data-note-agent-notice]')).toContainText('changed 1 line')
    // One line on a wide screen, so that it covers no more of the canvas than it must.
    expect((await tabOf(page).locator('[data-note-agent-notice]').boundingBox())!.height).toBeLessThan(56)
  }
  await same()
  if (SHOTS) {
    await first.screenshot({ path: `${SHOTS}/two-people-owner-${THEME}.png` })
    await second.page.screenshot({ path: `${SHOTS}/two-people-invited-${THEME}.png` })
  }

  // Undo takes back what this person did, and nothing the other or the agent did.
  const all = await held(first)
  await bar(first).getByRole('button', { name: 'Undo' }).click()
  await expect.poll(async () => (await held(second.page)).things.length).toBe(all.things.length - 1)
  expect((await held(second.page)).words).toEqual(all.words)
  await same()

  agent.stop()
  await second.page.context().close()
  await first.context().close()
})
