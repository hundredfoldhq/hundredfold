/** Every state of a note's page in contracts/gateway.md, "Live connection", and the words offered back. */
import { expect, test, type Browser, type Page } from '@playwright/test'
import { NOTE_CLOSE } from '@hundredfold/gateway-events'
import { DESKTOP, PHONE } from '../notes-tabs/notes-app'
import { ID, open, standIn, type Gateway, type Sample } from './notes-page'

const SHOTS = process.env.HUNDREDFOLD_VERIFY_SHOTS

interface Opened {
  page: Page
  gateway: Gateway
  errors: string[]
  done(): Promise<void>
}

async function openNote(browser: Browser, { sample, viewport = DESKTOP }: { sample?: Partial<Sample>; viewport?: typeof DESKTOP } = {}): Promise<Opened> {
  const { context, page, errors } = await open(browser, { viewport })
  const gateway = await standIn(page, sample)
  await page.goto(`/notes/people/${ID}`, { waitUntil: 'networkidle' })
  await expect(note(page)).toHaveAttribute('data-note-ready', 'true')
  return { page, gateway, errors, done: () => context.close() }
}

const note = (page: Page) => page.locator(`[data-note-tab="${ID}"]`)
const offers = (page: Page) => page.locator('[data-note-offers]')
const saving = (page: Page) => page.locator('[data-note-saving]')
const title = (page: Page) => page.getByRole('textbox', { name: 'Title' })

async function typeAtEnd(page: Page, words: string): Promise<void> {
  await note(page).getByText('Ask about the water butt.').click()
  await page.keyboard.press('End')
  await page.keyboard.type(words)
}

const saved = (gateway: Gateway): string => JSON.stringify(gateway.live.doc.getMap('blocks').toJSON())

/** One picture of the page as it is, light and dark, wide and narrow. */
async function picture(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  const dark = await page.evaluate(() => document.documentElement.getAttribute('data-theme'))
  for (const theme of ['light', 'dark']) {
    await page.evaluate((to) => document.documentElement.setAttribute('data-theme', to), theme)
    await page.screenshot({ path: `${SHOTS}/${name}-${theme}-${page.viewportSize()!.width}.png` })
  }
  await page.evaluate((to) => document.documentElement.setAttribute('data-theme', to!), dark)
}

for (const [where, viewport] of [['wide', DESKTOP], ['narrow', PHONE]] as const) {
  test.describe(`on a ${where} screen`, () => {
    test('offline keeps what is typed, and sends it when the network is back', async ({ browser }) => {
      const { page, gateway, errors, done } = await openNote(browser, { viewport })
      gateway.cut()
      await expect(note(page).getByText('You\'re offline.', { exact: false })).toBeVisible()
      await typeAtEnd(page, ' Typed with no network.')
      await expect(saving(page)).toHaveText('Not saved yet')
      expect(saved(gateway)).not.toContain('Typed with no network.')
      await picture(page, 'offline')

      gateway.up = true
      await page.evaluate(() => window.dispatchEvent(new Event('online')))
      await expect(note(page).getByText('You\'re back online', { exact: false })).toBeVisible()
      await picture(page, 'reconnected')
      await expect(saving(page)).toHaveText('Saved')
      expect(saved(gateway)).toContain('Typed with no network.')
      expect(errors).toEqual([])
      await done()
    })

    test('a change that is too large is not kept, and is offered back', async ({ browser }) => {
      const { page, gateway, done } = await openNote(browser, { viewport })
      gateway.live.refuses = { type: 'refused', why: 'large' }
      await typeAtEnd(page, ' Overflowing')
      await expect(note(page).getByText('larger than a note may be', { exact: false })).toBeVisible()
      await expect(offers(page)).toContainText('O')
      await expect(note(page)).toHaveAttribute('data-note-ready', 'true')
      await picture(page, 'too-large')
      await offers(page).getByRole('button', { name: 'Dismiss' }).first().click()
      await done()
    })

    test('no longer shared: the note goes, and unsent words are offered', async ({ browser }) => {
      const { page, gateway, done } = await openNote(browser, { viewport, sample: { role: 'editor' } })
      gateway.live.commits = false
      gateway.cut()
      await typeAtEnd(page, ' Lanterns')
      gateway.up = true
      gateway.live.open = ((open) => (url: string) => {
        const socket = open(url)
        gateway.live.connection.toPage.length = 0
        gateway.live.connection.toPage.push({ close: NOTE_CLOSE.denied })
        return socket
      })(gateway.live.open)
      await page.evaluate(() => window.dispatchEvent(new Event('online')))
      await expect(page.getByText('This note is no longer shared with you.')).toBeVisible()
      await expect(page.getByText('Beans go by the south wall.')).toHaveCount(0)
      await expect(offers(page)).toContainText('Lanterns')
      await picture(page, 'not-shared')
      await done()
    })

    for (const [role, name] of [['owner', 'deleted-owner'], ['editor', 'deleted-other']] as const) {
      test(`deleted, for the ${role}`, async ({ browser }) => {
        const { page, gateway, done } = await openNote(browser, { viewport, sample: { role } })
        gateway.note.deletedAt = '2026-01-04T00:00:00.000Z'
        gateway.live.end(NOTE_CLOSE.deleted)
        gateway.run()
        const restore = page.getByRole('button', { name: 'Restore' })
        if (role === 'owner') await expect(page.getByText('This note is deleted.')).toBeVisible()
        else await expect(page.getByText('This note has been deleted.')).toBeVisible()
        await picture(page, name)
        if (role === 'owner') {
          await restore.click()
          await expect(note(page)).toHaveAttribute('data-note-ready', 'true')
        } else await expect(restore).toHaveCount(0)
        await done()
      })
    }

    test('closed: says so, and keeps the words on screen', async ({ browser }) => {
      const { page, gateway, done } = await openNote(browser, { viewport })
      gateway.live.end(NOTE_CLOSE.closed)
      gateway.run()
      await expect(note(page).getByText('cannot be opened just now', { exact: false })).toBeVisible()
      await expect(note(page).getByText('Beans go by the south wall.')).toBeVisible()
      await picture(page, 'closed')
      await done()
    })

    test('no new writers: shows the note and offers a copy', async ({ browser }) => {
      const { page, gateway, done } = await openNote(browser, { viewport })
      gateway.live.end(NOTE_CLOSE.worn)
      gateway.run()
      await expect(note(page).getByText('can take no more writers', { exact: false })).toBeVisible()
      await expect(note(page).getByText('Beans go by the south wall.')).toBeVisible()
      await picture(page, 'no-writers')
      await note(page).getByRole('button', { name: 'Copy the note' }).click()
      await expect.poll(() => gateway.asked).toContain(`POST /${ID}/copy`)
      await done()
    })

    test('a newer gateway asks for a reload', async ({ browser }) => {
      const { page, gateway, done } = await openNote(browser, { viewport })
      gateway.live.version = 2
      gateway.live.drop()
      await expect(note(page).getByRole('button', { name: 'Reload' })).toBeVisible()
      await picture(page, 'newer')
      await done()
    })

    test('words the gateway hands back are offered until dismissed', async ({ browser }) => {
      const { page, gateway, done } = await openNote(browser, { viewport })
      gateway.live.notice({ type: 'unplaced', items: [{ id: 'w1', block: null, text: 'Buy twine for the beans' }] })
      gateway.run()
      await expect(offers(page)).toContainText('Buy twine for the beans')
      // Above the note, never over its title.
      const said = (await offers(page).boundingBox())!
      expect(said.y + said.height).toBeLessThanOrEqual((await title(page).boundingBox())!.y)
      await picture(page, 'words-offered')
      await offers(page).getByRole('button', { name: 'Dismiss' }).click()
      await expect(offers(page)).toHaveCount(0)
      await expect.poll(() => gateway.asked).toContain(`DELETE /${ID}/unplaced/w1`)
      await done()
    })
  })
}
