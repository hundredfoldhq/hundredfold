// A note's bar and the line under its title (specs/025-notes-canvas, contracts/screens.md "A human note"): who else is
// here, who can read it, and More. Every name is made up.
import { expect, test, type Browser, type Page, type WebSocketRoute } from '@playwright/test'
import { PHONE } from '../notes-tabs/notes-app'
import { ID, open, standIn, type Gateway } from './notes-page'

const SHOTS = process.env.HUNDREDFOLD_VERIFY_SHOTS
const THEME = process.env.HUNDREDFOLD_VERIFY_THEME ?? 'dark'

const person = (id: string, name: string) => ({ who: { id, name, kind: 'person' as const } })
// As the gateway sends one: its id says it is an agent, and its name is the agent's.
const agent = { who: { id: 'agent:gardener', name: 'gardener', kind: 'agent' as const } }
const YOU = person('user:1', 'Kit Reed')
const ADA = person('user:2', 'Ada Fox')
const BEN = person('user:3', 'Ben Moss')
const FIVE = [ADA, BEN, person('user:4', 'Cleo Park'), person('user:5', 'Dev Shah'), person('user:6', 'Eli Ward')]

type Sample = Parameters<typeof standIn>[1]

async function shown(browser: Browser, { sample, viewport, set, init }: { sample?: Sample; viewport?: typeof PHONE; set?: (gateway: Gateway) => void; init?: () => void } = {}) {
  const { context, page } = await open(browser, viewport ? { viewport } : {})
  await context.addInitScript((theme) => localStorage.setItem('hundredfold-theme', theme), THEME)
  if (init) await context.addInitScript(init)
  // The gateway's own events, with a way to add one.
  let events: WebSocketRoute | undefined
  await page.routeWebSocket(/\/ws$/, (route) => {
    const server = route.connectToServer()
    route.onMessage((message) => server.send(message))
    server.onMessage((message) => route.send(message))
    events = route
  })
  const gateway = await standIn(page, sample)
  set?.(gateway)
  await page.goto(`/notes/people/${ID}`, { waitUntil: 'networkidle' })
  const note = page.locator(`[data-note-tab="${ID}"]`)
  await expect(note).toHaveAttribute('data-note-ready', 'true')
  const changed = () => events!.send(JSON.stringify({ event: 'human-notes:changed', payload: { id: ID, action: 'updated' }, ts: Date.now() }))
  const reconnect = () => events!.close()
  return { context, page, note, gateway, changed, reconnect }
}

const here = (gateway: Gateway, people: object[]) => {
  gateway.live.notice({ type: 'here', people: people as never })
  gateway.run()
}

const presence = (page: Page) => page.getByRole('list', { name: 'Also here' })
/** The names on screen beside the circles. */
const named = (page: Page) => page.locator('[data-note-who]:visible')

async function shot(page: Page, name: string) {
  if (!SHOTS) return
  // The pointer is left on nothing, and what opens has finished opening.
  await page.mouse.move(page.viewportSize()!.width / 2, page.viewportSize()!.height - 5)
  await page.waitForTimeout(700)
  await page.screenshot({ path: `${SHOTS}/${name}-${THEME}-${page.viewportSize()!.width}.png` })
}

test('the reader is never shown to themselves, with the note open in two of their own windows', async ({ browser }) => {
  const { context, page, gateway } = await shown(browser)
  here(gateway, [YOU, YOU])
  await page.waitForTimeout(300)
  await expect(presence(page)).toHaveCount(0)
  here(gateway, [YOU, ADA, YOU])
  await expect(presence(page).getByRole('button')).toHaveCount(1)
  await expect(presence(page).getByRole('button', { name: 'Ada Fox' })).toBeVisible()
  await context.close()
})

test('three are shown and the rest counted, each named on focus, and an agent goes when it stops', async ({ browser }) => {
  const { context, page, gateway } = await shown(browser)
  here(gateway, [YOU, ...FIVE])
  const list = presence(page)
  await expect(list.getByRole('button')).toHaveCount(4)
  await list.getByRole('button', { name: 'Ada Fox' }).focus()
  await page.keyboard.press('Tab')
  await expect(named(page)).toHaveText(['Ben Moss'])
  await list.getByRole('button', { name: '2 more here' }).press('Enter')
  await expect(page.getByRole('dialog', { name: 'Also here' }).getByRole('listitem')).toHaveText([/Dev Shah$/, /Eli Ward$/])
  await page.keyboard.press('Escape')
  here(gateway, [YOU, agent])
  await expect(list.getByRole('button', { name: 'gardener (agent)' })).toBeVisible()
  here(gateway, [YOU])
  await expect(list).toHaveCount(0)
  await context.close()
})

test('the line says who can read the note, lists everybody by keyboard, and adds nothing to the note', async ({ browser }) => {
  const { context, page, note, gateway } = await shown(browser)
  const line = note.locator('[data-note-readers]')
  await expect(line).toHaveText('Only you and the company’s agents can read and edit this')
  const blocks = () => JSON.stringify(gateway.live.doc.getMap('blocks').toJSON())
  const before = blocks()
  await line.focus()
  await page.keyboard.press('Enter')
  const list = page.getByRole('dialog', { name: 'Who can read and edit this note' })
  await expect(list.getByRole('listitem')).toHaveText([/^You\s*Can read and edit$/, /^The company’s agents\s*Can read and edit$/])
  await expect(list).toContainText('can repeat it elsewhere')
  await shot(page, 'line-open')
  await page.keyboard.press('Escape')
  await expect(list).toHaveCount(0)
  await expect(line).toBeFocused()
  await page.keyboard.press('Space')
  await expect(list).toBeVisible()
  await page.waitForTimeout(500)
  expect(blocks()).toBe(before)
  await context.close()
})

test('a circle names who it is when pointed at, and an agent has the picture it was given', async ({ browser }) => {
  const { context, page, gateway } = await shown(browser, {
    init: () => localStorage.setItem('hundredfold-settings', JSON.stringify({ employeeOverrides: { gardener: { emoji: '🌻' } } })),
  })
  here(gateway, [YOU, agent])
  await expect(presence(page).getByRole('button', { name: 'gardener (agent)' })).toHaveText(/🌻/)
  await presence(page).getByRole('button', { name: 'gardener (agent)' }).hover()
  await expect(named(page)).toHaveText(['gardener (agent)'])
  await context.close()
})

test('on a phone the list and the menu fit, and close with Escape or a tap outside', async ({ browser }) => {
  const { context, page, note } = await shown(browser, { viewport: PHONE })
  const fits = async (box: ReturnType<Page['getByRole']>) => {
    const { x, width, y, height } = (await box.boundingBox())!
    expect(x).toBeGreaterThanOrEqual(0)
    expect(x + width).toBeLessThanOrEqual(PHONE.width)
    expect(y + height).toBeLessThanOrEqual(PHONE.height)
  }
  for (const [opener, box, name] of [
    [note.locator('[data-note-readers]'), page.getByRole('dialog', { name: 'Who can read and edit this note' }), 'line-open'],
    [note.getByRole('button', { name: 'More' }), page.getByRole('menu'), 'more-open'],
  ] as const) {
    await opener.click()
    await expect(box).toBeVisible()
    await page.waitForTimeout(500)
    await fits(box)
    await shot(page, name)
    await page.keyboard.press('Escape')
    await expect(box).toHaveCount(0)
    await opener.click()
    await expect(box).toBeVisible()
    await page.mouse.click(8, PHONE.height / 2)
    await expect(box).toHaveCount(0)
  }
  await context.close()
})

/** Nothing remembered of what was open, as on a phone that follows a link to the note. */
function forgetTabs() {
  const theme = localStorage.getItem('hundredfold-theme')!
  localStorage.clear()
  localStorage.setItem('hundredfold-onboarded', 'true')
  localStorage.setItem('hundredfold-theme', theme)
}

/** What is on top at the middle of each part of the bar, the shell's fade over a pane included, though it takes no press. */
const covering = (page: Page) => page.evaluate(() => {
  const fade = document.querySelector<HTMLElement>('[data-chat-top-scrim]')!
  fade.style.pointerEvents = 'auto'
  const bar = document.querySelector('[data-note-tab] nav[aria-label="Where this note is"]')!.parentElement!
  const over = [...bar.querySelectorAll('nav, [data-note-saving], button')].flatMap((part) => {
    const { x, y, width, height } = part.getBoundingClientRect()
    if (!width || !height) return []
    const top = document.elementFromPoint(x + width / 2, y + height / 2)
    return top && bar.contains(top) ? [] : [part.getAttribute('aria-label') ?? part.textContent]
  })
  fade.style.pointerEvents = ''
  return over
})

test('on a phone the bar is above the fade the shell lays over a pane, on the page and on the canvas', async ({ browser }) => {
  // With no other tab open there is no strip of tabs to push the bar down, clear of the fade.
  const { context, page, note } = await shown(browser, { viewport: PHONE, init: forgetTabs })
  await expect(page.locator('[data-mobile-session-tabs-row]')).toHaveCount(0)
  await shot(page, 'phone-bar-page')
  expect(await covering(page)).toEqual([])
  await note.getByRole('button', { name: 'Show as canvas' }).click()
  await expect(note.getByRole('button', { name: 'Show as page' })).toBeVisible()
  await expect(note.getByRole('toolbar', { name: 'Canvas tools' })).toBeVisible()
  await shot(page, 'phone-bar-canvas')
  expect(await covering(page)).toEqual([])
  await context.close()
})

test('a deleted note offers Restore', async ({ browser }) => {
  const { context, page, note, gateway, changed } = await shown(browser)
  await note.getByRole('button', { name: 'More' }).click()
  await page.getByRole('menuitem', { name: 'Delete' }).click()
  await expect.poll(() => gateway.asked).toContain(`DELETE /${ID}`)
  gateway.note.deletedAt = '2026-01-04T00:00:00.000Z'
  changed()
  await expect(page.getByRole('button', { name: 'Restore' })).toBeVisible()
  await context.close()
})

test('the line starts where the title does', async ({ browser }) => {
  const { context, note } = await shown(browser)
  const left = (selector: string) => note.locator(selector).filter({ visible: true }).first()
    .evaluate((element) => element.getBoundingClientRect().left + parseFloat(getComputedStyle(element).paddingLeft))
  expect(await left('[data-note-readers]')).toBeCloseTo(await left('textarea[aria-label="Title"]'), 0)
  await context.close()
})

test('sharing and taking it back change the line without a reload', async ({ browser }) => {
  const { context, page, note, gateway, changed } = await shown(browser)
  const line = note.locator('[data-note-readers]')
  await expect(line).toHaveText('Only you and the company’s agents can read and edit this')
  gateway.audience = { ...gateway.audience, people: [{ name: 'Ada Fox', role: 'read' }] }
  changed()
  here(gateway, [YOU, ADA])
  await expect(line).toHaveText('You and the company’s agents can read and edit this. Ada Fox can read it')
  await expect(presence(page).getByRole('button', { name: 'Ada Fox' })).toBeVisible()
  // Taken back: the gateway closes their connection and says who is left.
  gateway.audience = { ...gateway.audience, people: [] }
  changed()
  here(gateway, [YOU])
  await expect(line).toHaveText('Only you and the company’s agents can read and edit this')
  await expect(presence(page)).toHaveCount(0)
  await context.close()
})

test('the line is asked for again when the window has the focus back, and when the page reconnects', async ({ browser }) => {
  const { context, page, note, gateway, reconnect } = await shown(browser)
  const line = note.locator('[data-note-readers]')
  // Changed with nothing said of it, as when an account is changed.
  gateway.audience = { ...gateway.audience, people: [{ name: 'Ada Fox', role: 'read' }] }
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect(line).toContainText('Ada Fox can read it')
  gateway.audience = { ...gateway.audience, people: [] }
  await reconnect()
  await expect(line).toHaveText('Only you and the company’s agents can read and edit this', { timeout: 20_000 })
  await context.close()
})

test('More holds the history and the canvas for anybody, and what the owner can do, from the keyboard', async ({ browser }) => {
  const owner = await shown(browser)
  const more = owner.note.getByRole('button', { name: 'More' })
  await more.focus()
  await owner.page.keyboard.press('Enter')
  const menu = owner.page.getByRole('menu')
  await expect(menu.getByRole('menuitem')).toHaveText(['Show as canvas', 'History', 'Lock against agents’ changes', 'Close to the company’s agents', 'Move to folder…', 'Export', 'Delete'])
  await shot(owner.page, 'more-open')
  await menu.getByRole('menuitem', { name: 'Lock against agents’ changes' }).press('Enter')
  await expect.poll(() => owner.gateway.asked).toContain(`PUT /${ID}/access`)
  await more.click()
  await owner.page.getByRole('menuitem', { name: 'Move to folder…' }).click()
  await owner.page.getByRole('dialog').getByRole('textbox').fill('Home / Beds')
  await owner.page.keyboard.press('Enter')
  await expect.poll(() => owner.gateway.asked).toContain(`PATCH /${ID}`)
  await owner.context.close()

  const reader = await shown(browser, { sample: { role: 'viewer' } })
  await reader.note.getByRole('button', { name: 'More' }).click()
  await expect(reader.page.getByRole('menuitem')).toHaveText(['Show as canvas', 'History', 'Export'])
  await reader.context.close()
})

const editors = (...who: Array<typeof ADA>) => who.map(({ who: { name } }) => ({ name, role: 'edit' }))

const PICTURES: Array<{ name: string; people?: object[]; audience?: Record<string, unknown>; locked?: boolean }> = [
  { name: 'alone' },
  { name: 'two-others', people: [ADA, BEN], audience: { people: editors(ADA, BEN) } },
  { name: 'five', people: FIVE, audience: { people: editors(...FIVE) } },
  { name: 'agent', people: [agent] },
  { name: 'shared', people: [ADA], audience: { people: [{ name: 'Ada Fox', role: 'edit' }, { name: 'Ben Moss', role: 'edit' }, { name: 'Cleo Park', role: 'read' }] } },
  { name: 'locked', locked: true, audience: { agents: 'read' } },
  { name: 'closed-to-agents', audience: { agents: 'theirs' } },
]

for (const [width, viewport] of [['wide', undefined], ['phone', PHONE]] as const) {
  test(`pictures of the bar and the line, ${width}`, async ({ browser }) => {
    test.skip(!SHOTS, 'only when pictures are asked for')
    test.setTimeout(240_000)
    for (const { name, people, audience, locked } of PICTURES) {
      const { context, page, note, gateway } = await shown(browser, {
        viewport,
        set: (gateway) => {
          gateway.audience = { ...gateway.audience, ...audience }
          Object.assign(gateway.note, { locked, closedToAgents: audience?.agents === 'theirs' })
        },
      })
      if (people) here(gateway, [YOU, ...people])
      await expect(note.locator('[data-note-readers]')).toBeVisible()
      await page.waitForTimeout(400)
      await shot(page, name)
      await context.close()
    }
  })
}

test('a click in the list, with no connection to edit over, is not a click in the note', async ({ browser }) => {
  const { context, page } = await open(browser, {})
  const gateway = await standIn(page)
  gateway.up = false
  await page.goto(`/notes/people/${ID}`)
  const note = page.locator(`[data-note-tab="${ID}"]`)
  await note.locator('[data-note-readers]').click()
  const list = page.getByRole('dialog', { name: 'Who can read and edit this note' })
  await list.getByText('can repeat it elsewhere').click()
  await list.getByRole('listitem').first().click()
  await page.waitForTimeout(500)
  await expect(list).toBeVisible()
  await expect(note.getByText('Getting ready to edit')).toHaveCount(0)
  await context.close()
})
