// One note's page with two people and an agent on it, on a real gateway that asks who is there: the person who paired
// their browser, somebody they invite as an owner of the instance, and an agent writing through its own tools. Then how
// long an agent's save takes to show in both browsers (SC-002), which is asked for by name. Every word is made up.
import os from 'node:os'
import { expect, test, type Page } from '@playwright/test'
import { SECOND, fresh, restart, saving, tabOf, together, type Together } from './two-people'

const SHOTS = process.env.HUNDREDFOLD_VERIFY_SHOTS
const THEME = process.env.HUNDREDFOLD_VERIFY_THEME ?? 'dark'
const words = (page: Page) => tabOf(page).locator('affine-page-root')
const notice = (page: Page) => tabOf(page).locator('[data-note-agent-notice]')
const lines = (page: Page) => words(page).locator('v-line').allTextContents()

test.beforeAll(() => restart(true))
test.afterAll(() => restart(false))

/** The agent reads the note and adds to its end, as it would from a chat. */
async function append({ agent, note }: Together, text: string): Promise<void> {
  const read = await agent.call('read_note', { path: note })
  expect(read.refused, read.text).toBe(false)
  const saved = await agent.call('update_note', { path: note, expectedRevision: JSON.parse(read.text).note.revision, append: text })
  expect(saved.refused, saved.text).toBe(false)
}

/** The caret at the end of the line with these words. */
async function endOf(page: Page, line: string): Promise<void> {
  await words(page).getByText(line).click()
  await page.keyboard.press('End')
  // The editor learns where the caret went a moment after the browser moves it.
  await page.waitForTimeout(500)
}

test('two people type in one note while an agent writes to it, and each takes back only their own', async ({ browser }) => {
  test.setTimeout(240_000)
  const both = await together(browser, 'Village fair', ['Stalls along the green.', 'Tea by the hall.'])
  const { first, second } = both
  await expect(tabOf(first).getByRole('list', { name: 'Also here' }).getByRole('button', { name: SECOND })).toBeVisible()
  await expect(tabOf(second).getByRole('list', { name: 'Also here' }).getByRole('button')).not.toHaveCount(0)

  await endOf(first, 'Stalls along the green.')
  await endOf(second, 'Tea by the hall.')
  // All three at once.
  await Promise.all([
    first.keyboard.type(' Bunting on the railings.', { delay: 60 }),
    second.keyboard.type(' Urn from the scouts.', { delay: 60 }),
    first.waitForTimeout(600).then(() => append(both, 'Tombola by the gate.')),
  ])
  const all = ['Stalls along the green. Bunting on the railings.', 'Tea by the hall. Urn from the scouts.', 'Tombola by the gate.']
  for (const page of [first, second]) {
    await expect.poll(() => lines(page)).toEqual(all)
    await expect(notice(page)).toContainText('changed 1 line')
    await expect(saving(page)).toHaveText('Saved')
  }
  if (SHOTS) {
    await first.screenshot({ path: `${SHOTS}/together-owner-${THEME}.png` })
    await second.screenshot({ path: `${SHOTS}/together-invited-${THEME}.png` })
  }

  // Undo by the keyboard takes back what this person typed, and nothing the other or the agent wrote.
  await expect(async () => {
    await first.keyboard.press('ControlOrMeta+z')
    expect(await lines(first)).toEqual(['Stalls along the green.', all[1], all[2]])
  }).toPass()
  await expect.poll(() => lines(second)).toEqual(['Stalls along the green.', all[1], all[2]])

  // The agent's change is taken back from its notice, in the other browser too.
  await notice(second).getByRole('button', { name: 'Undo' }).click()
  for (const page of [first, second]) await expect.poll(() => lines(page)).toEqual(['Stalls along the green.', all[1]])

  expect(both.errors).toEqual([])
  await both.done()
})

/** Notes, in the page, when each of the agent's numbered lines, from this number on, is first in the open note. */
const watch = (page: Page, from: number) => page.evaluate((from) => {
  const seen: number[] = []
  Object.assign(window, { seenRounds: seen })
  new MutationObserver(() => {
    const text = [...document.querySelectorAll('[data-note-tab] affine-page-root')].map((root) => root.textContent).join('')
    while (text.includes(`Round ${from + seen.length}.`)) seen.push(Date.now())
  }).observe(document.body, { subtree: true, childList: true, characterData: true })
}, from)

const seenBy = (page: Page) => page.evaluate(() => (window as unknown as { seenRounds: number[] }).seenRounds)

const load = () => os.loadavg().map((one) => one.toFixed(1)).join(' ')

/** The agent saves a numbered line at a time. How long each took to be in both browsers, from when it was asked for. */
async function timed({ first, second, agent }: Together, note: string, from: number, count: number): Promise<number[]> {
  const pages = [first, second]
  for (const page of pages) await watch(page, from)
  const asked: number[] = []
  for (let round = 0; round < count; round++) {
    const read = await agent.call('read_note', { path: note })
    const revision = JSON.parse(read.text).note.revision
    asked.push(Date.now())
    const saved = await agent.call('update_note', { path: note, expectedRevision: revision, append: `Round ${from + round}.` })
    expect(saved.refused, saved.text).toBe(false)
    for (const page of pages) await expect.poll(async () => (await seenBy(page)).length, { timeout: 30_000, intervals: [20] }).toBeGreaterThan(round)
  }
  const [one, other] = await Promise.all(pages.map(seenBy))
  return asked.map((at, index) => Math.max(one![index]!, other![index]!) - at)
}

// Measured, not part of the journeys: it means something only on a quiet machine. Alone, from the repository's root:
//   HUNDREDFOLD_VERIFY_MEASURE=1 scripts/verify-notes-page.sh together.spec.ts -g SC-002
test('SC-002: an agent’s save is in both open browsers within 500 ms, 95 times in 100', async ({ browser }) => {
  test.skip(!process.env.HUNDREDFOLD_VERIFY_MEASURE, 'Set HUNDREDFOLD_VERIFY_MEASURE=1, on a quiet machine.')
  test.setTimeout(600_000)
  // One agent may save one note 30 times a minute (FR-021), so the saves go to several notes.
  const notes = 4
  const each = 25
  const both = await together(browser, 'Timing 1', ['Numbered lines follow.'])
  const before = load()
  const took: number[] = []
  for (let at = 0; at < notes; at++) {
    const note = at === 0 ? both.note : await fresh(both.first, both.second, `Timing ${at + 1}`, ['Numbered lines follow.'])
    took.push(...await timed(both, note, at * each + 1, each))
  }

  took.sort((a, b) => a - b)
  const within = (share: number) => took[Math.ceil(took.length * share) - 1]!
  const said = `SC-002: ${notes * each} saves, each timed until both browsers had it: median ${within(0.5)} ms, 95th in 100 ${within(0.95)} ms, slowest ${within(1)} ms. Load average before ${before}, after ${load()}, on ${os.cpus().length} processors.`
  console.log(said)
  test.info().annotations.push({ type: 'SC-002', description: said })
  expect(within(0.95), said).toBeLessThanOrEqual(500)
  await both.done()
})
