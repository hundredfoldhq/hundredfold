/** Every state of a note's page in contracts/gateway.md, "Live connection", and the words offered back. */
import { expect, test, type Browser, type Page } from '@playwright/test'
import { NOTE_CLOSE } from '@hundredfold/gateway-events'
import { DESKTOP, PHONE } from '../notes-tabs/notes-app'
import { ID, open, standIn, type Gateway, type Sample } from './notes-page'

const SHOTS = process.env.HUNDREDFOLD_VERIFY_SHOTS
const THEME = process.env.HUNDREDFOLD_VERIFY_THEME ?? 'dark'

interface Opened {
  page: Page
  gateway: Gateway
  errors: string[]
  done(): Promise<void>
}

async function openNote(browser: Browser, { sample, viewport = DESKTOP }: { sample?: Partial<Sample>; viewport?: typeof DESKTOP } = {}): Promise<Opened> {
  const { context, page, errors } = await open(browser, { viewport })
  await context.addInitScript((theme) => localStorage.setItem('hundredfold-theme', theme), THEME)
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

/** One picture of the page as it is, in whichever theme this run is in. */
async function picture(page: Page, name: string): Promise<void> {
  if (!SHOTS) return
  await page.screenshot({ path: `${SHOTS}/${name}-${THEME}-${page.viewportSize()!.width}.png` })
}

for (const [where, viewport] of [['wide', DESKTOP], ['narrow', PHONE]] as const) {
  test(`an open note, ${where}`, async ({ browser }) => {
    const { page, done } = await openNote(browser, { viewport })
    await expect(saving(page)).toHaveText('Saved')
    await picture(page, 'open')
    await done()
  })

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
      await note(page).getByText('Ask about the water butt.').click()
      await page.keyboard.press('End')
      // As a paste is: one change, refused whole.
      await page.keyboard.insertText(' Overflowing')
      await expect(note(page).getByText('larger than a note may be', { exact: false })).toBeVisible()
      await expect(offers(page)).toContainText('Overflowing')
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
      gateway.refuse = NOTE_CLOSE.denied
      await page.evaluate(() => window.dispatchEvent(new Event('online')))
      await expect(page.getByText('This note is no longer shared with you.')).toBeVisible()
      await expect(page.getByText('Beans go by the south wall.')).toHaveCount(0)
      await expect(offers(page)).toContainText('Lanterns')
      await picture(page, 'not-shared')
      await done()
    })

    test('a link to a note that was never theirs, or is not there: only that it is not available', async ({ browser }) => {
      const { context, page } = await open(browser, { viewport })
      const gateway = await standIn(page)
      gateway.refuse = NOTE_CLOSE.denied
      await page.route(`**/api/human-notes/${ID}`, (route) => route.fulfill({ status: 404, json: { error: 'Not found' } }))
      await page.goto(`/notes/people/${ID}`, { waitUntil: 'networkidle' })
      await expect(page.getByText('This note is not available.')).toBeVisible()
      await expect(page.getByText('This note is no longer shared with you.')).toHaveCount(0)
      await context.close()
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

    test('closed: says so, keeps the words on screen, and clears by itself when the note opens again', async ({ browser }) => {
      const { page, gateway, done } = await openNote(browser, { viewport })
      gateway.refuse = NOTE_CLOSE.closed
      gateway.live.end(NOTE_CLOSE.closed)
      gateway.run()
      const said = note(page).getByText('can\'t be edited just now', { exact: false })
      await expect(said).toBeVisible()
      await expect(note(page).getByText('Beans go by the south wall.')).toBeVisible()
      await picture(page, 'closed')
      gateway.refuse = undefined
      await page.evaluate(() => window.dispatchEvent(new Event('online')))
      await expect(said).toHaveCount(0)
      await expect(saving(page)).toHaveText('Saved')
      await done()
    })

    test('no new writers: shows the note and offers a copy', async ({ browser }) => {
      const { page, gateway, done } = await openNote(browser, { viewport })
      gateway.live.end(NOTE_CLOSE.worn)
      gateway.run()
      await expect(note(page).getByText('can\'t take any more edits', { exact: false })).toBeVisible()
      await expect(note(page).getByText('Beans go by the south wall.')).toBeVisible()
      await picture(page, 'no-writers')
      await note(page).getByRole('button', { name: 'Make a copy' }).click()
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
