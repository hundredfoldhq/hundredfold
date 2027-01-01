/**
 * What reaches the gateway from real keys, and what happens to the words when two write at once (T031). The gateway is
 * the stand-in; the record of each change is made by the gateway's own recorder.
 */
import { expect, test, type Browser, type Page } from '@playwright/test'
import * as Y from 'yjs'
import { ChangeRecorder } from '../../packages/hundredfold/src/notes/human/changes'
import { ID, open, standIn, type Gateway } from './notes-page'

const note = (page: Page) => page.locator(`[data-note-tab="${ID}"]`)
const saving = (page: Page) => page.locator('[data-note-saving]')
const offers = (page: Page) => page.locator('[data-note-offers]')

async function openNote(browser: Browser) {
  const { context, page, errors } = await open(browser)
  const gateway = await standIn(page)
  await page.goto(`/notes/people/${ID}`, { waitUntil: 'networkidle' })
  await expect(note(page)).toHaveAttribute('data-note-ready', 'true')
  await expect(saving(page)).toHaveText('Saved')
  return { page, gateway, errors, done: () => context.close() }
}

type Blocks = Y.Map<Y.Map<unknown>>
const blocks = (gateway: Gateway): Blocks => gateway.live.doc.getMap('blocks')
const text = (block: Y.Map<unknown>): string => (block.get('prop:text') as Y.Text | undefined)?.toString() ?? ''
const find = (gateway: Gateway, words: string): [string, Y.Map<unknown>] => [...blocks(gateway).entries()].find(([, block]) => text(block).includes(words))!
const words = (gateway: Gateway): string => [...blocks(gateway).values()].map(text).join('\n')

async function caretAfter(page: Page, line: string): Promise<void> {
  await note(page).getByText(line, { exact: true }).click()
  await page.keyboard.press('End')
}

/** The records of what arrives while `act` runs, one for each update, and the marks they came with. */
async function arriving(page: Page, gateway: Gateway, act: () => Promise<unknown>) {
  // Past the time within which the editor's history takes two changes for one.
  await page.waitForTimeout(700)
  const before = new Y.Doc()
  Y.applyUpdate(before, Y.encodeStateAsUpdate(gateway.live.doc))
  const from = gateway.live.taken.length
  await act()
  await expect(saving(page)).toHaveText('Saved')
  await page.waitForTimeout(300)
  return gateway.live.taken.slice(from).map(({ marked, update }) => {
    const recorder = new ChangeRecorder()
    const add = (tr: Y.Transaction) => recorder.add(tr, { oneAction: marked })
    before.on('afterTransaction', add)
    Y.applyUpdate(before, update)
    before.off('afterTransaction', add)
    return { marked, record: recorder.record() }
  })
}

test('each split, join and change of kind is one update whose record names the copy', async ({ browser }) => {
  const { page, gateway, errors, done } = await openNote(browser)
  const one = (sent: Awaited<ReturnType<typeof arriving>>, what: string) => {
    expect(sent.map((each) => each.marked), what).toEqual([true])
    expect(sent[0]!.record.copies.length, what).toBeGreaterThan(0)
  }
  await caretAfter(page, 'Beans go by the south wall.')
  for (let i = 0; i < 'south wall.'.length; i++) await page.keyboard.press('ArrowLeft')
  one(await arriving(page, gateway, () => page.keyboard.press('Enter')), 'split')
  one(await arriving(page, gateway, () => page.keyboard.press('Backspace')), 'join')
  await note(page).getByText('Ask about the water butt.').click()
  await page.keyboard.press('Home')
  await page.keyboard.type('-')
  one(await arriving(page, gateway, () => page.keyboard.press('Space')), 'made a list item')
  expect(find(gateway, 'water butt')[1].get('sys:flavour')).toBe('affine:list')
  expect(errors).toEqual([])
  await done()
})

test('two writing at the same moment both keep their words', async ({ browser }) => {
  const { page, gateway, done } = await openNote(browser)
  await caretAfter(page, 'Beans go by the south wall.')
  const typing = page.keyboard.type(' And the peas.', { delay: 30 })
  await page.waitForTimeout(120)
  gateway.live.change(() => (find(gateway, 'water butt')[1].get('prop:text') as Y.Text).insert(0, 'Tomorrow: '))
  gateway.run()
  await typing
  await expect(saving(page)).toHaveText('Saved')
  await expect(note(page).getByText('Tomorrow: Ask about the water butt.')).toBeVisible()
  expect(words(gateway)).toContain('Beans go by the south wall. And the peas.')
  await expect(offers(page)).toHaveCount(0)
  await done()
})

/** Takes a block out, as somebody else's delete does. */
function remove(gateway: Gateway, id: string): void {
  gateway.live.change(() => {
    for (const block of blocks(gateway).values()) {
      const children = block.get('sys:children') as Y.Array<string>
      const at = children.toArray().indexOf(id)
      if (at >= 0) children.delete(at)
    }
    blocks(gateway).delete(id)
  })
}

test('ten minutes offline: what was typed arrives, and what went into a removed block is offered', async ({ browser }) => {
  const { page, gateway, done } = await openNote(browser)
  await page.clock.install()
  gateway.cut()
  await expect(note(page).getByText('You\'re offline.', { exact: false })).toBeVisible()
  await caretAfter(page, 'Beans go by the south wall.')
  await page.keyboard.type(' Marigolds between.')
  await caretAfter(page, 'Ask about the water butt.')
  await page.keyboard.type(' Lanterns too.')
  await page.clock.fastForward('10:00')
  remove(gateway, find(gateway, 'water butt')[0])
  gateway.up = true
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(saving(page)).toHaveText('Saved')
  expect(words(gateway)).toContain('Marigolds between.')
  expect(words(gateway)).not.toContain('water butt')
  await expect(offers(page)).toContainText('Lanterns too.')
  await expect(note(page).getByText('water butt', { exact: false })).toHaveCount(0)
  await done()
})

test('a block turned into another kind, and not removed, offers nothing', async ({ browser }) => {
  const { page, gateway, done } = await openNote(browser)
  gateway.cut()
  await caretAfter(page, 'Ask about the water butt.')
  await page.keyboard.type(' Lanterns too.')
  gateway.live.change(() => find(gateway, 'water butt')[1].set('prop:type', 'h2'))
  gateway.up = true
  await page.evaluate(() => window.dispatchEvent(new Event('online')))
  await expect(saving(page)).toHaveText('Saved')
  expect(words(gateway)).toContain('water butt. Lanterns too.')
  await expect(offers(page)).toHaveCount(0)
  await done()
})
