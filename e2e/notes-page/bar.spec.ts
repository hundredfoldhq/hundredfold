// A note's bar and the line under its title (specs/025-notes-canvas, contracts/screens.md "A human note"): who else is
// here, who can read it, and More. Every name is made up.
import { expect, test, type Browser, type Page, type WebSocketRoute } from '@playwright/test'
import { PHONE } from '../notes-tabs/notes-app'
import { ID, open, standIn, type Gateway } from './notes-page'

const SHOTS = process.env.HUNDREDFOLD_VERIFY_SHOTS
const THEME = process.env.HUNDREDFOLD_VERIFY_THEME ?? 'dark'

const person = (id: string, name: string) => ({ who: { id, name, kind: 'person' as const } })
const agent = { who: { id: 'gardener', name: 'Gardener', kind: 'agent' as const } }
const YOU = person('user:1', 'Kit Reed')
const ADA = person('user:2', 'Ada Fox')
const BEN = person('user:3', 'Ben Moss')
const FIVE = [ADA, BEN, person('user:4', 'Cleo Park'), person('user:5', 'Dev Shah'), person('user:6', 'Eli Ward')]

type Sample = Parameters<typeof standIn>[1]

async function shown(browser: Browser, { sample, viewport, set }: { sample?: Sample; viewport?: typeof PHONE; set?: (gateway: Gateway) => void } = {}) {
  const { context, page } = await open(browser, viewport ? { viewport } : {})
  await context.addInitScript((theme) => localStorage.setItem('hundredfold-theme', theme), THEME)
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
  return { context, page, note, gateway, changed }
}

const here = (gateway: Gateway, people: object[]) => {
  gateway.live.notice({ type: 'here', people: people as never })
  gateway.run()
}

const presence = (page: Page) => page.getByRole('list', { name: 'Also here' })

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
  await expect(page.getByRole('tooltip')).toHaveText('Ben Moss')
  await list.getByRole('button', { name: '2 more here' }).press('Enter')
  await expect(page.getByRole('dialog', { name: 'Also here' }).getByRole('listitem')).toHaveText([/Dev Shah$/, /Eli Ward$/])
  await page.keyboard.press('Escape')
  here(gateway, [YOU, agent])
  await expect(list.getByRole('button', { name: 'Gardener' })).toBeVisible()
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

test('the line starts where the title does', async ({ browser }) => {
  const { context, note } = await shown(browser)
  const left = (selector: string) => note.locator(selector).filter({ visible: true }).first()
    .evaluate((element) => element.getBoundingClientRect().left + parseFloat(getComputedStyle(element).paddingLeft))
  expect(await left('[data-note-readers]')).toBeCloseTo(await left('textarea[aria-label="Title"]'), 0)
  await context.close()
})

test('sharing and taking it back change the line without a reload', async ({ browser }) => {
  const { context, note, gateway, changed } = await shown(browser)
  const line = note.locator('[data-note-readers]')
  await expect(line).toHaveText('Only you and the company’s agents can read and edit this')
  gateway.audience = { ...gateway.audience, people: [{ name: 'Ada Fox', role: 'read' }] }
  changed()
  await expect(line).toHaveText('You and the company’s agents can read and edit this. Ada Fox can read it')
  gateway.audience = { ...gateway.audience, people: [] }
  changed()
  await expect(line).toHaveText('Only you and the company’s agents can read and edit this')
  await context.close()
})

test('More holds what the owner can do, from the keyboard, and is not there for anybody else', async ({ browser }) => {
  const owner = await shown(browser)
  const more = owner.note.getByRole('button', { name: 'More' })
  await more.focus()
  await owner.page.keyboard.press('Enter')
  const menu = owner.page.getByRole('menu')
  await expect(menu.getByRole('menuitem')).toHaveText(['Lock', 'Close to the company’s agents', 'Move to folder…', 'Delete'])
  await shot(owner.page, 'more-open')
  await menu.getByRole('menuitem', { name: 'Lock' }).press('Enter')
  await expect.poll(() => owner.gateway.asked).toContain(`PUT /${ID}/access`)
  await more.click()
  await owner.page.getByRole('menuitem', { name: 'Move to folder…' }).click()
  await owner.page.getByRole('dialog').getByRole('textbox').fill('Home / Beds')
  await owner.page.keyboard.press('Enter')
  await expect.poll(() => owner.gateway.asked).toContain(`PATCH /${ID}`)
  await owner.context.close()

  const reader = await shown(browser, { sample: { role: 'viewer' } })
  await expect(reader.note.getByRole('button', { name: 'More' })).toHaveCount(0)
  await reader.context.close()
})

const PICTURES: Array<{ name: string; people?: object[]; audience?: Record<string, unknown>; locked?: boolean }> = [
  { name: 'alone' },
  { name: 'two-others', people: [ADA, BEN] },
  { name: 'five', people: FIVE },
  { name: 'agent', people: [agent] },
  { name: 'shared', people: [ADA], audience: { people: [{ name: 'Ada Fox', role: 'edit' }, { name: 'Ben Moss', role: 'edit' }, { name: 'Cleo Park', role: 'read' }] } },
  { name: 'locked', locked: true, audience: { agents: 'read' } },
  { name: 'closed', audience: { agents: 'theirs' } },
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
