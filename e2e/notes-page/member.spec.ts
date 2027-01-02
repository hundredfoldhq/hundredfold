// Notes in an invited person's app (specs/025-notes-canvas, User Story 7), on a real gateway that asks who is there: the
// operator, whose account is confirmed, one board member, and a second member who is given nothing. Every word is made up.
import { expect, test, type Page, type WebSocketRoute } from '@playwright/test'
import { intoNotes, newOwnNote, sidebar } from '../notes-tabs/notes-app'
import { noteTools } from './agent-tools'
import { confirmOperator, invited, owner, restart, unconfirmOperator } from './two-people'

const SHOTS = process.env.HUNDREDFOLD_VERIFY_SHOTS
const THEME = process.env.HUNDREDFOLD_VERIFY_THEME ?? 'dark'
const tabOf = (page: Page) => page.locator('[data-note-tab]').filter({ visible: true })
const line = (page: Page) => tabOf(page).locator('[data-note-readers]')
const saving = (page: Page) => tabOf(page).locator('[data-note-saving]')
const dialog = (page: Page) => page.getByRole('dialog', { name: 'Share this note' })
const history = (page: Page) => tabOf(page).getByRole('complementary', { name: 'History' })
const row = (page: Page, title: string) => sidebar(page).getByRole('link', { name: new RegExp(title) })
const tab = (page: Page, id: string) => page.locator(`[data-pane-tab-id="note:people/${id}"]`)
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return
  await page.waitForTimeout(500)
  await page.screenshot({ path: `${SHOTS}/member-${name}-${THEME}.png` })
}

test.beforeAll(() => restart(true))
let confirmed: Page | undefined
test.afterAll(async () => {
  if (confirmed) await unconfirmOperator(confirmed)
  restart(false)
})

async function ready(page: Page): Promise<void> {
  await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
}

/** A new note from the sidebar, with a title and a line; its id. */
async function write(page: Page, title: string, words: string): Promise<string> {
  const before = page.url()
  await newOwnNote(page)
  // One may be open already: wait for the new one, or what is typed goes into that.
  await expect.poll(() => page.url() !== before && /\/notes\/people\//.test(page.url())).toBe(true)
  await expect(tabOf(page)).toHaveAttribute('data-note-tab', new URL(page.url()).pathname.split('/').at(-1)!)
  await ready(page)
  await tabOf(page).getByRole('textbox', { name: 'Title' }).click()
  await page.keyboard.type(title)
  await page.keyboard.press('Enter')
  await page.keyboard.type(words)
  await expect(saving(page)).toHaveText('Saved')
  return new URL(page.url()).pathname.split('/').at(-1)!
}

/** Puts the caret after the words given and types a new line under them. */
async function addLine(page: Page, after: string, words: string): Promise<void> {
  await tabOf(page).getByText(after).click()
  // The editor learns where the caret is a moment after the browser does.
  for (const key of ['End', 'Enter']) {
    await page.waitForTimeout(150)
    await page.keyboard.press(key)
  }
  await page.waitForTimeout(150)
  await page.keyboard.type(words)
}

async function share(page: Page, person: string, right: 'Can read' | 'Can edit'): Promise<void> {
  await tabOf(page).getByRole('button', { name: 'Share', exact: true }).click()
  await dialog(page).getByRole('combobox', { name: 'Person' }).click()
  await page.getByRole('option', { name: person }).click()
  await dialog(page).getByRole('combobox', { name: 'What they may do' }).click()
  await page.getByRole('option', { name: right }).click()
  await dialog(page).getByRole('button', { name: 'Share' }).click()
  await expect(dialog(page).getByRole('button', { name: `${person}: ${right}` })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
}

/** Takes the note back from a person, and says when the gateway had done it. */
async function takeBack(page: Page, person: string): Promise<number> {
  await tabOf(page).getByRole('button', { name: 'Share', exact: true }).click()
  await dialog(page).getByRole('button', { name: new RegExp(`^${person}:`) }).click()
  const answered = page.waitForResponse((response) => response.request().method() === 'DELETE' && response.url().includes('/people/'))
  await page.getByRole('menuitem', { name: 'Remove' }).click()
  expect((await answered).ok()).toBe(true)
  return Date.now()
}

async function closeShare(page: Page): Promise<void> {
  // Escape pressed while the menu is still going closes that and not the dialog.
  await expect(page.getByRole('menu')).toHaveCount(0)
  await expect(dialog(page).getByRole('button', { name: /^Wren Cole:/ })).toHaveCount(0)
  await page.keyboard.press('Escape')
  await expect(dialog(page)).toHaveCount(0)
}

/** The operator switches Notes off and on, as Settings does. */
async function switchNotes(operator: Page, notesEnabled: boolean): Promise<void> {
  const status = await operator.evaluate(async (on) => (await fetch('/api/config', {
    method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ gateway: { notesEnabled: on } }),
  })).status, notesEnabled)
  expect(status).toBe(200)
}

/** Each thing named holds within 5 seconds of `from`; how long each took is printed. */
async function within(when: string, from: number, checks: Record<string, () => Promise<boolean>>): Promise<void> {
  const took = await Promise.all(Object.entries(checks).map(async ([name, holds]) => {
    await expect.poll(holds, { message: `${when}: ${name}`, intervals: [50], timeout: 15_000 }).toBe(true)
    return [name, Date.now() - from] as const
  }))
  console.log(`[${when}] ${took.map(([name, ms]) => `${name} ${ms} ms`).join(', ')}`)
  for (const [name, ms] of took) expect(ms, `${when}: ${name}`).toBeLessThanOrEqual(5_000)
}

/** The page's connection and requests, which can be cut and let back. */
async function lineTo(page: Page): Promise<{ cut(): Promise<void>; mend(): Promise<number> }> {
  const open = new Set<WebSocketRoute>()
  let down = false
  let back: ((at: number) => void) | undefined
  await page.routeWebSocket(/\/ws/, (socket) => {
    if (down) return void socket.close()
    socket.connectToServer()
    open.add(socket)
    if (new URL(socket.url()).pathname === '/ws') back?.(Date.now())
  })
  return {
    async cut() {
      down = true
      await page.route('**/api/**', (route) => route.abort('internetdisconnected'))
      await Promise.all([...open].map((socket) => socket.close()))
      open.clear()
    },
    /** Answers when the app has connected again, which it tries after a wait of its own. */
    async mend() {
      const again = new Promise<number>((resolve) => { back = resolve })
      await page.unroute('**/api/**')
      down = false
      return again
    },
  }
}

/** Everything the browser keeps for this page, as one text. */
const kept = (page: Page) => page.evaluate(async () => {
  const databases = 'databases' in indexedDB ? (await indexedDB.databases()).map((one) => one.name) : []
  const caches_ = 'caches' in window ? await caches.keys() : []
  return JSON.stringify({ local: { ...localStorage }, session: { ...sessionStorage }, databases, caches: caches_ })
})

/** The ids of the notes an account's app is given, by its list and by a search. */
const given = async (page: Page, query?: string): Promise<string[]> => {
  const answered = await page.request.get(query ? `/api/human-notes?q=${encodeURIComponent(query)}` : '/api/human-notes')
  expect(answered.status()).toBe(200)
  return ((await answered.json()) as { notes: Array<{ id: string }> }).notes.map((note) => note.id)
}

const LOST = 'This note is no longer shared with you.'

// Firefox's words for a part of the app still downloading as its page is left, which is not an error on the page.
const CUT_OFF = /^error loading dynamically imported module: \S+\/assets\/\S+\.js$/

/** The members' own list: all that a member's app may ask, send or answer for itself with Notes open. */
const THEIRS = [
  /^(GET|POST|PUT|PATCH|DELETE) \/api\/human-notes(\/|$)/,
  /^GET \/api\/(auth\/state|features|member\/(boards|people|time-zone))$/,
  // Answered in the browser from the member's own boards, people and agents: nothing of the operator's comes with them.
  /^IN-BROWSER GET \/api\/(departments|onboarding|org)$/,
  /^SOCKET \/ws(\/human-notes\/:id)?$/,
  /^SENT \/ws \{"event":"ping"\}$/,
]

/** Everything a page asks, sends and is told to have answered itself while Notes is open on it. */
function record(page: Page, into: Set<string>): void {
  const open = () => new URL(page.url()).pathname.startsWith('/notes')
  const short = (path: string) => path.replace(/[A-Za-z0-9_-]{16}(?=\/|$)|usr_[a-z0-9]+|[0-9a-f-]{36}/g, ':id')
  page.on('request', (request) => {
    const { pathname } = new URL(request.url())
    if (open() && pathname.startsWith('/api/')) into.add(`${request.method()} ${short(pathname)}`)
  })
  page.on('console', (message) => {
    const said = /^member request answered in the browser: (\S+) ([^?\s]+)/.exec(message.text())
    if (open() && said) into.add(`IN-BROWSER ${said[1]} ${short(said[2]!)}`)
  })
  page.on('websocket', (socket) => {
    const path = short(new URL(socket.url()).pathname)
    if (open()) into.add(`SOCKET ${path}`)
    // A note's own socket carries that note's document; any other says what it is in words.
    socket.on('framesent', ({ payload }) => {
      if (open() && !path.startsWith('/ws/human-notes/')) into.add(`SENT ${path} ${String(payload).slice(0, 80)}`)
    })
  })
}

/** What the gateway refused a member's page, which their screens should never ask for. */
function refusals(page: Page): string[] {
  const refused: string[] = []
  page.on('response', (response) => {
    const { pathname } = new URL(response.url())
    if (pathname.startsWith('/api/') && (response.status() === 403 || response.status() === 401)) refused.push(`${response.status()} ${pathname}`)
  })
  return refused
}

test('a member has their own notes and those shared with them, and nothing else', async ({ browser }) => {
  test.setTimeout(420_000)
  const errors: string[] = []
  const paired = await owner(browser)
  const operator = await invited(browser, paired, 'Ivy Marsh')
  await confirmOperator(operator)
  confirmed = operator
  const member = await invited(browser, paired, 'Wren Cole', 'member')
  const other = await invited(browser, paired, 'Jude Park', 'member')
  const refused = [refusals(member), refusals(other)]
  const asked = new Set<string>()
  record(member, asked)
  record(other, asked)
  const failed = (error: Error) => { if (!CUT_OFF.test(error.message)) errors.push(error.message) }
  for (const page of [operator, member, other]) page.on('pageerror', failed)
  const connection = await lineTo(member)

  await operator.goto('/', { waitUntil: 'networkidle' })
  await operator.locator('nav[aria-label="Primary"]').getByRole('button', { name: 'Notes', exact: true }).click()
  await intoNotes(operator)
  const note = await write(operator, 'Village fair', 'Stalls along the green.')
  const address = `/notes/people/${note}`

  // Notes are in the member's navigation, and there is nothing of anybody else's in them, nor any agents' shelf.
  await member.goto('/', { waitUntil: 'networkidle' })
  await member.getByRole('link', { name: 'Notes', exact: true }).click()
  await expect(sidebar(member)).toBeVisible()
  await expect(sidebar(member).getByText('Village fair')).toHaveCount(0)
  await expect(member.getByText(/Agents.? notes/)).toHaveCount(0)
  await expect(member.getByRole('radio', { name: 'Agents' }).or(member.getByRole('button', { name: 'Agents', exact: true }))).toHaveCount(0)
  await expect(sidebar(member).getByText('Shared with me')).toHaveCount(0)
  await sidebar(member).getByRole('searchbox').fill('green')
  await expect(sidebar(member).getByText('No notes match this search.')).toBeVisible()
  await sidebar(member).getByRole('searchbox').fill('')
  await member.goto(address, { waitUntil: 'networkidle' })
  await expect(member.getByText('This note is not available.')).toBeVisible()
  await expect(member.getByText('Stalls along the green.')).toHaveCount(0)

  // Shared to read: it is on their shelf at once, changes are seen live, none can be made, and it has no history from before.
  await member.goto('/notes', { waitUntil: 'networkidle' })
  await share(operator, 'Wren Cole', 'Can read')
  await expect(row(member, 'Village fair')).toBeVisible({ timeout: 5_000 })
  await row(member, 'Village fair').click()
  await ready(member)
  await expect(member).toHaveURL(new RegExp(`${address}$`))
  await expect(line(member)).toContainText('You can read it')
  await expect(tabOf(member).getByRole('button', { name: 'Share', exact: true })).toHaveCount(0)
  await addLine(operator, 'Stalls along the green.', 'Music at noon.')
  await expect(tabOf(member).getByText('Music at noon.')).toBeVisible()
  await addLine(member, 'Music at noon.', 'nothing of this')
  await member.waitForTimeout(1500)
  await expect(operator.getByText('nothing of this')).toHaveCount(0)
  await tabOf(member).getByRole('button', { name: 'More', exact: true }).click()
  await member.getByRole('menuitem', { name: 'History' }).click()
  await expect(history(member).getByRole('button', { name: /^View the note at/ })).not.toHaveCount(0)
  await expect(history(member)).not.toContainText(/before|since|shared/i)
  await history(member).getByRole('button', { name: 'Close history' }).click()

  // Shared to edit: both type while an agent edits, and everything is kept, each with its author's name.
  const unread = await takeBack(operator, 'Wren Cole')
  await within('open, list showing', unread, {
    list: async () => await sidebar(member).getByText('Village fair').count() === 0,
    'open tab': async () => await member.getByText('Music at noon.').count() === 0 && await tab(member, note).count() === 0,
    storage: async () => !(await kept(member)).includes(note),
  })
  await expect(member.getByText(LOST)).toBeVisible()
  await closeShare(operator)
  await share(operator, 'Wren Cole', 'Can edit')
  await expect(row(member, 'Village fair')).toBeVisible({ timeout: 5_000 })
  await row(member, 'Village fair').click()
  await ready(member)
  await expect(line(member)).toContainText('You can read and edit it')
  const listed = (await (await paired.request.get('/api/sessions')).json()) as { sessions?: Array<{ id: string }> } | Array<{ id: string }>
  const agent = noteTools((Array.isArray(listed) ? listed : listed.sessions!)[0]!.id)
  await agent.start()
  await addLine(member, 'Music at noon.', 'Bring the long table.')
  await expect(operator.getByText('Bring the long table.')).toBeVisible()
  await addLine(operator, 'Bring the long table.', 'Ask for the marquee.')
  await expect(member.getByText('Ask for the marquee.')).toBeVisible()
  await expect(saving(operator)).toHaveText('Saved')
  await agent.stop()
  await tabOf(member).getByRole('button', { name: 'More', exact: true }).click()
  await member.getByRole('menuitem', { name: 'History' }).click()
  await expect(history(member)).toContainText('Ivy Marsh')
  await expect(history(member).locator('[data-change]')).not.toHaveCount(0)
  await history(member).getByRole('button', { name: 'Close history' }).click()

  // Their own note, in tabs of their own: kept, beside the shared one, and there again after a reload.
  await tab(member, note).dblclick()
  const own = await write(member, 'Seed order', 'Beans and peas.')
  await expect(tab(member, note)).toBeVisible()
  await expect(tab(member, own)).toBeVisible()
  await expect(line(member)).toContainText('Only you')
  // The list and the tab catch up with the title as it is typed, with no reload.
  await expect(row(member, 'Seed order')).toBeVisible()
  await expect(tab(member, own)).toContainText('Seed order')
  await shot(member, 'screen')
  await member.reload({ waitUntil: 'networkidle' })
  await ready(member)
  await expect(tab(member, note)).toBeVisible()
  await expect(tab(member, own)).toBeVisible()
  await sidebar(member).getByRole('searchbox').fill('marquee')
  await expect(row(member, 'Village fair')).toBeVisible()
  await expect(sidebar(member).getByText('Seed order')).toHaveCount(0)
  await sidebar(member).getByRole('searchbox').fill('')
  await tabOf(member).getByRole('button', { name: 'Show as canvas' }).click()
  await expect(tabOf(member).getByRole('toolbar', { name: 'Canvas tools' })).toBeVisible()
  await tabOf(member).getByRole('button', { name: 'Show as page' }).click()
  await ready(member)
  // The share dialog is theirs too, for their own note.
  await tabOf(member).getByRole('button', { name: 'Share', exact: true }).click()
  // They may pick from the people they already see, and the operator: not somebody they have nothing to do with.
  await dialog(member).getByRole('combobox', { name: 'Person' }).click()
  await expect(member.getByRole('option', { name: 'Ivy Marsh' })).toBeVisible()
  await expect(member.getByRole('option', { name: 'Jude Park' })).toHaveCount(0)
  await member.keyboard.press('Escape')
  await expect(member.getByRole('option')).toHaveCount(0)
  await member.keyboard.press('Escape')
  await expect(dialog(member)).toHaveCount(0)
  await sidebar(member).getByRole('button', { name: 'Notes', exact: true }).click()
  await expect(member.locator('[data-notes-page="overview"]')).toBeVisible()
  await shot(member, 'overview')

  // Taken back while the page is open: gone from their list, their tabs, their search and the browser, within 5 seconds.
  await tab(member, note).click()
  await ready(member)
  await sidebar(member).getByRole('searchbox').fill('marquee')
  await expect(row(member, 'Village fair')).toBeVisible()
  expect(await kept(member)).toContain(note)
  const searched = await takeBack(operator, 'Wren Cole')
  await within('open, search showing', searched, {
    search: async () => await sidebar(member).getByText('Village fair').count() === 0,
    'open tab': async () => await member.getByText('Ask for the marquee.').count() === 0 && await tab(member, note).count() === 0,
    storage: async () => !(await kept(member)).includes(note),
  })
  await expect(member.getByText(LOST)).toBeVisible()
  await expect(member.getByText(LOST)).not.toContainText('Village fair')
  await closeShare(operator)
  await expect(tab(member, own)).toBeVisible()
  expect(await given(member)).toEqual([own])
  expect(await given(member, 'marquee')).toEqual([])

  // And taken back while they were away: the tab kept from before is not there when they come back.
  await share(operator, 'Wren Cole', 'Can read')
  await sidebar(member).getByRole('searchbox').fill('')
  await row(member, 'Village fair').click()
  await ready(member)
  await tab(member, note).dblclick()
  await member.goto('/', { waitUntil: 'networkidle' })
  expect(await kept(member)).toContain(note)
  await takeBack(operator, 'Wren Cole')
  await closeShare(operator)
  await member.getByRole('link', { name: 'Notes', exact: true }).click()
  await within('away on another screen, then back to Notes', Date.now(), {
    'own tab there': async () => await tab(member, own).count() === 1,
    'shared tab gone': async () => await tab(member, note).count() === 0,
    list: async () => await sidebar(member).getByText('Village fair').count() === 0,
    storage: async () => !(await kept(member)).includes(note),
  })
  await expect(member.getByText(LOST)).toHaveCount(0)

  // And shared while they are on another of their screens: it is listed when they come back by the link, with no reload.
  await member.getByRole('link', { name: 'Your boards' }).click()
  await expect(member).toHaveURL(/\/$/)
  await share(operator, 'Wren Cole', 'Can read')
  await member.getByRole('link', { name: 'Notes', exact: true }).click()
  await within('shared while on another screen, then back to Notes', Date.now(), {
    list: async () => await row(member, 'Village fair').count() === 1,
  })

  // And while the page is open with no connection: once it is back.
  await row(member, 'Village fair').click()
  await ready(member)
  await tab(member, note).dblclick()
  await connection.cut()
  await takeBack(operator, 'Wren Cole')
  await closeShare(operator)
  await member.waitForTimeout(3000)
  const networkBack = Date.now()
  const reconnected = await connection.mend()
  console.log(`[offline] the app connected again ${reconnected - networkBack} ms after the network was back`)
  await within('offline, then reconnected', reconnected, {
    list: async () => await sidebar(member).getByText('Village fair').count() === 0,
    'open tab': async () => await member.getByText('Ask for the marquee.').count() === 0 && await tab(member, note).count() === 0,
    storage: async () => !(await kept(member)).includes(note),
  })

  // Words typed with no connection, that never reach the note: its page offers them, as the operator's does, until they
  // are put away, and then the tab goes.
  await share(operator, 'Wren Cole', 'Can edit')
  await row(member, 'Village fair').click()
  await ready(member)
  await tab(member, note).dblclick()
  await connection.cut()
  await addLine(member, 'Ask for the marquee.', 'Words never sent.')
  await takeBack(operator, 'Wren Cole')
  await closeShare(operator)
  await connection.mend()
  const offered = member.locator('[data-note-offers]')
  await expect(offered).toContainText('Words never sent.')
  // Said by the note's page: a notice from the loss before may still be up beside it.
  await expect(member.getByTestId('pane-note-view').getByText(LOST)).toBeVisible()
  await expect(member.getByText('Ask for the marquee.')).toHaveCount(0)
  await expect(sidebar(member).getByText('Village fair')).toHaveCount(0)
  await expect(operator.getByText('Words never sent.')).toHaveCount(0)
  expect(await kept(member)).not.toContain('Words never sent.')
  await expect(tab(member, note)).toHaveCount(1)
  await shot(member, 'unsent')
  await offered.getByRole('button', { name: 'Dismiss' }).click()
  await expect(tab(member, note)).toHaveCount(0)
  await expect.poll(async () => (await kept(member)).includes(note)).toBe(false)

  // The second member, given nothing, finds nothing by any route of their app.
  await other.goto('/notes', { waitUntil: 'networkidle' })
  await expect(sidebar(other)).toBeVisible()
  await expect(sidebar(other).getByText(/Village fair|Seed order/)).toHaveCount(0)
  expect(await given(other)).toEqual([])
  expect(await given(other, 'marquee')).toEqual([])
  for (const id of [note, own]) {
    for (const route of ['', '/changes', '/versions', '/people']) {
      expect((await other.request.get(`/api/human-notes/${id}${route}`)).status(), `${route} of a note`).toBe(404)
    }
    await other.goto(`/notes/people/${id}`, { waitUntil: 'networkidle' })
    await expect(other.getByText('This note is not available.')).toBeVisible()
  }
  await expect(other.getByText(/marquee|Beans and peas/)).toHaveCount(0)
  // Nor does the operator find the member's.
  expect(await given(operator)).not.toContain(own)

  // On a phone: the list, a note with its way back, and the row of tabs.
  const phone = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: browser.browserType().name() === 'chromium', serviceWorkers: 'block', storageState: await member.context().storageState() })
  const small = await phone.newPage()
  small.on('pageerror', failed)
  refused.push(refusals(small))
  record(small, asked)
  await small.addInitScript((theme) => localStorage.setItem('hundredfold-theme', theme), THEME)
  await small.goto('/', { waitUntil: 'networkidle' })
  await small.getByRole('link', { name: 'Notes', exact: true }).tap()
  await expect(small.locator('[data-notes-page="stacked"]')).toBeVisible()
  await shot(small, 'phone-list')
  await small.getByRole('link', { name: /Seed order/ }).tap()
  await ready(small)
  await expect(tabOf(small).getByText('Beans and peas.')).toBeVisible()
  await shot(small, 'phone-note')
  await phone.close()

  // Notes switched off on the gateway: said where their note was, nothing closed or forgotten, and the tab is there after.
  await tab(member, own).click()
  await ready(member)
  await switchNotes(operator, false)
  await expect(member.getByText('Notes are turned off.')).toBeVisible()
  await expect(member.getByText(LOST)).toHaveCount(0)
  expect(await kept(member)).toContain(own)
  await switchNotes(operator, true)
  await member.goto('/notes', { waitUntil: 'networkidle' })
  await expect(tab(member, own)).toBeVisible()
  await tab(member, own).click()
  await expect(tabOf(member).getByText('Beans and peas.')).toBeVisible()

  // No sessions, roster, agents' notes or apps: a part of the shared screens left on for a member would show here.
  expect([...asked].filter((one) => !THEIRS.some((allowed) => allowed.test(one))), 'asked with Notes open and not on the members’ list').toEqual([])
  // And it was listening: the notes, their sockets and what is answered in the browser are all among what it heard.
  expect([...asked]).toEqual(expect.arrayContaining(['GET /api/human-notes', 'SOCKET /ws/human-notes/:id', 'IN-BROWSER GET /api/org']))
  expect(refused.flat(), 'asked for what is not a member’s').toEqual([])
  expect(errors).toEqual([])
})
