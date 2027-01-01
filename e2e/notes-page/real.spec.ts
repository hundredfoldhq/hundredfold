// A person's note on a real gateway, both halves: made from the sidebar, written, closed and opened again, written from two
// windows and by an agent while it is typed in, written while the gateway is stopped, and locked. Every word is made up.
import { execFileSync, spawn } from 'node:child_process'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { intoNotes, open, sidebar } from '../notes-tabs/notes-app'

/** An agent's own note tools, served to it as to any chat: the gateway's MCP server, bound to one of the sandbox's chats. */
function noteTools(chat: string) {
  const server = spawn(process.execPath, [
    path.resolve('packages/hundredfold/dist/src/mcp/server-entry.js'),
    '--hundredfold-home', process.env.HUNDREDFOLD_VERIFY_HOME!, '--hundredfold-session-id', chat,
    '--hundredfold-gateway-url', process.env.HUNDREDFOLD_VERIFY_BASE_URL!,
  ], { env: { PATH: process.env.PATH, HOME: process.env.HOME, HUNDREDFOLD_HOME: process.env.HUNDREDFOLD_VERIFY_HOME }, stdio: ['pipe', 'pipe', 'inherit'] })
  const waiting = new Map<number, (result: { isError?: boolean; content: Array<{ text: string }> }) => void>()
  let held = ''
  server.stdout.on('data', (chunk) => {
    const lines = (held + chunk).split('\n')
    held = lines.pop()!
    for (const line of lines.filter(Boolean)) {
      const { id, result } = JSON.parse(line)
      waiting.get(id)?.(result)
    }
  })
  let sent = 0
  const ask = (method: string, params: unknown) => new Promise<{ isError?: boolean; content: Array<{ text: string }> }>((done) => {
    waiting.set(++sent, done)
    server.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: sent, method, params })}\n`)
  })
  return {
    start: () => ask('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'note-page-test', version: '1' } }),
    call: async (name: string, args: Record<string, unknown>) => {
      const result = await ask('tools/call', { name, arguments: args })
      return { refused: result.isError === true, text: result.content[0]!.text }
    },
    stop: () => void server.kill(),
  }
}

/** Who each `here` notice on the page's live connections named as an agent. */
function watchAgents(page: Page): string[][] {
  const heard: string[][] = []
  page.on('websocket', (socket) => socket.on('framereceived', ({ payload }) => {
    if (typeof payload === 'string' || payload[0] !== 2 || !socket.url().includes('/ws/human-notes/')) return
    const notice = JSON.parse(payload.subarray(1).toString('utf8'))
    if (notice.type === 'here') heard.push(notice.people.filter((one: { who: { kind: string } }) => one.who.kind === 'agent').map((one: { who: { name: string } }) => one.who.name))
  }))
  return heard
}

const SHOTS = process.env.HUNDREDFOLD_VERIFY_SHOTS
const THEME = process.env.HUNDREDFOLD_VERIFY_THEME ?? 'dark'

/** Stops or starts the sandbox's gateway, as scripts/verify-notes-page.sh does. */
function gateway(command: 'stop' | 'start'): void {
  const home = process.env.HUNDREDFOLD_VERIFY_HOME!
  execFileSync(path.resolve('scripts/hundredfold-sandbox.sh'), [command, 'notes-page-verification'], {
    env: { ...process.env, HOME: path.dirname(home), HUNDREDFOLD_REPO: path.resolve('.') },
    stdio: 'pipe',
  })
}

const tabOf = (page: Page) => page.locator('[data-note-tab]').filter({ visible: true })
const saving = (page: Page) => tabOf(page).locator('[data-note-saving]')
const words = (page: Page) => tabOf(page).locator('affine-page-root')

async function ready(page: Page) {
  await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
}

/** A line of its own, after the words whose end is clicked. */
async function addLine(page: Page, after: string, text: string) {
  await words(page).getByText(after).click()
  await page.keyboard.press('End')
  // The editor learns where the caret went a moment after the browser moves it, and no person types Enter sooner.
  await page.waitForTimeout(100)
  await page.keyboard.press('Enter')
  await page.keyboard.type(text)
}

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}-${THEME}-${page.viewportSize()!.width}.png` })
}

test('a note is made, written, reopened, written from two windows and kept through a restart', async ({ browser }) => {
  test.setTimeout(240_000)
  const first = await open(browser, { person: true })
  const page = first.page
  const agents = watchAgents(page)
  await intoNotes(page)
  await sidebar(page).getByRole('button', { name: 'New note' }).click()
  await ready(page)
  const title = tabOf(page).getByRole('textbox', { name: 'Title' })
  await title.click()
  await page.keyboard.type('Allotment rota')
  await page.keyboard.press('Enter')
  await page.keyboard.type('Water the beans on Monday.')
  await expect(saving(page)).toHaveText('Saved')
  const address = new URL(page.url()).pathname

  // Closed, and opened again from the sidebar.
  await page.getByRole('tab', { name: 'Allotment rota' }).locator('xpath=following-sibling::button').click()
  await expect(page.locator(`[data-note-tab]`)).toHaveCount(0)
  await intoNotes(page)
  await sidebar(page).getByRole('link', { name: /Allotment rota/ }).click()
  await ready(page)
  await expect(words(page)).toContainText('Water the beans on Monday.')

  // Two windows at once.
  const second = await open(browser, { person: true })
  await second.page.goto(address, { waitUntil: 'networkidle' })
  await ready(second.page)
  await addLine(page, 'Water the beans on Monday.', 'Lift the leeks.')
  await expect(words(second.page)).toContainText('Lift the leeks.')
  await addLine(second.page, 'Lift the leeks.', 'Net the brassicas.')
  await expect(words(page)).toContainText('Net the brassicas.')
  await expect(saving(page)).toHaveText('Saved')
  await expect(saving(second.page)).toHaveText('Saved')
  await shot(page, 'real')
  await second.context.close()

  // An agent reads the note and saves to it while the person is typing in it.
  const id = address.split('/').at(-1)!
  const agent = noteTools(first.chat)
  await agent.start()
  const note = `people/${id}.md`
  await addLine(page, 'Net the brassicas.', 'Prune the ')
  const read = await agent.call('read_note', { path: note })
  expect(read.refused, read.text).toBe(false)
  expect(read.text).toContain('Net the brassicas.')
  const typing = page.keyboard.type('raspberry canes.', { delay: 60 })
  const saved = await agent.call('update_note', { path: note, expectedRevision: JSON.parse(read.text).note.revision, append: 'Borrow the shredder.' })
  expect(saved.refused, saved.text).toBe(false)
  await typing
  // Both are in the note, and the agent's is on the open page by itself.
  await expect(words(page)).toContainText('Borrow the shredder.')
  await expect(words(page)).toContainText('Prune the raspberry canes.')
  await expect(saving(page)).toHaveText('Saved')
  await expect.poll(() => agents.some((names) => names.length > 0)).toBe(true)
  await expect.poll(() => agents.at(-1), { timeout: 20_000 }).toEqual([])

  // The gateway goes while this is being typed, and comes back.
  await addLine(page, 'Borrow the shredder.', 'Turn the ')
  gateway('stop')
  await page.keyboard.type('compost heap.')
  await expect(tabOf(page)).toContainText('What you type is kept here')
  gateway('start')
  await expect(saving(page)).toHaveText('Saved', { timeout: 60_000 })
  await page.reload({ waitUntil: 'networkidle' })
  await ready(page)
  await expect(words(page)).toContainText('Turn the compost heap.')
  for (const line of ['Water the beans on Monday.', 'Lift the leeks.', 'Net the brassicas.', 'Prune the raspberry canes.', 'Borrow the shredder.']) await expect(words(page)).toContainText(line)

  // A lock holds agents to reading. The person still writes.
  const locked = await page.evaluate(async (id) => (await fetch(`/api/human-notes/${id}/access`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ locked: true }) })).status, id)
  expect(locked).toBe(200)
  await addLine(page, 'Turn the compost heap.', 'Order straw.')
  await expect(saving(page)).toHaveText('Saved')
  await page.reload({ waitUntil: 'networkidle' })
  await ready(page)
  await expect(words(page)).toContainText('Order straw.')

  const after = await agent.call('read_note', { path: note })
  expect(after.refused, after.text).toBe(false)
  const refused = await agent.call('update_note', { path: note, expectedRevision: JSON.parse(after.text).note.revision, append: 'Never this.' })
  expect(refused.refused, refused.text).toBe(true)
  await expect(words(page)).not.toContainText('Never this.')
  agent.stop()

  await page.setViewportSize({ width: 390, height: 844 })
  await page.reload({ waitUntil: 'networkidle' })
  await ready(page)
  await shot(page, 'real')
  expect(first.errors).toEqual([])
  await first.context.close()
})
