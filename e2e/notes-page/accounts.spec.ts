// What an account change does to a note somebody else has open, on a real gateway that asks who is there: its owner is
// made a member and then removed while the other person types in it. The operator's account is confirmed, so that the
// other owner's note is nobody else's until it is shared. Every word is made up.
import { expect, test, type Page } from '@playwright/test'
import { intoNotes, newOwnNote } from '../notes-tabs/notes-app'
import { confirmOperator, invited, owner, ready, restart, saving, tabOf, unconfirmOperator } from './two-people'

const SHOTS = process.env.HUNDREDFOLD_VERIFY_SHOTS
const THEME = process.env.HUNDREDFOLD_VERIFY_THEME ?? 'dark'
const line = (page: Page) => tabOf(page).locator('[data-note-readers]')
const shot = async (page: Page, name: string) => {
  if (!SHOTS) return
  await page.waitForTimeout(400)
  await page.screenshot({ path: `${SHOTS}/account-${name}-${THEME}.png` })
}

test.beforeAll(() => restart(true))
let confirmed: Page | undefined
test.afterAll(async () => {
  if (confirmed) await unconfirmOperator(confirmed)
  restart(false)
})

const accountOf = async (page: Page): Promise<string> =>
  ((await (await page.request.get('/api/auth/state')).json()) as { principal: { user: { id: string } } }).principal.user.id

const words = (page: Page) => tabOf(page).locator('affine-paragraph').first()

/** Types at the end of the first line, and answers once it is saved. */
async function types(page: Page, more: string): Promise<void> {
  await words(page).click()
  await page.keyboard.press('End')
  await page.keyboard.type(more, { delay: 20 })
  await expect(saving(page)).toHaveText('Saved')
}

test('an owner is made a member and then removed while somebody else types in their note', async ({ browser }) => {
  test.setTimeout(240_000)
  const errors: string[] = []
  const paired = await owner(browser)
  const first = await invited(browser, paired, 'Ivy Marsh')
  // The paired browser, signed in to no account, has the operator's notes until somebody is confirmed.
  const made = await paired.request.post('/api/human-notes', { data: { title: 'Orchard plan' } })
  expect(made.status(), await made.text()).toBe(201)
  await paired.goto('/notes', { waitUntil: 'networkidle' })
  await intoNotes(paired)
  await expect(paired.getByText('Orchard plan').first()).toBeVisible()
  await confirmOperator(first)
  confirmed = first
  // Gone from its screen without a reload.
  await expect(paired.getByText('Orchard plan')).toHaveCount(0)
  await expect(paired.getByText('My notes').first()).toBeVisible()
  await shot(paired, 'paired-after-confirm')
  // An account of this run's own, which is gone by the end of it.
  const leaver = await invited(browser, paired, 'Rowan Hale', 'owner', `rowan-${Date.now()}`)
  first.on('pageerror', (error) => errors.push(error.message))

  await leaver.goto('/notes', { waitUntil: 'networkidle' })
  await intoNotes(leaver)
  await newOwnNote(leaver)
  await ready(leaver)
  await tabOf(leaver).getByRole('textbox', { name: 'Title' }).click()
  await leaver.keyboard.type('Harvest supper')
  await leaver.keyboard.press('Enter')
  await leaver.keyboard.type('Bring a dish.')
  await expect(saving(leaver)).toHaveText('Saved')
  const address = new URL(leaver.url()).pathname
  const id = address.split('/').at(-1)!
  const person = await accountOf(leaver)
  // And one nobody else has.
  const own = await leaver.request.post('/api/human-notes', { data: { title: 'Shopping' } })
  expect(own.status(), await own.text()).toBe(201)
  const given = await leaver.request.put(`/api/human-notes/${id}/people/${await accountOf(first)}`, { data: { role: 'edit' } })
  expect(given.status(), await given.text()).toBe(200)
  const opened = await leaver.request.put(`/api/human-notes/${id}/access`, { data: { openToCompany: true } })
  expect(opened.status(), await opened.text()).toBe(200)

  await first.goto(address, { waitUntil: 'networkidle' })
  await ready(first)
  await expect(line(first)).toContainText('company’s agents')
  await types(first, ' Plates too.')
  await shot(first, 'shared')

  // Made a member: the company's agents lose the note, and the line under the title says so without a reload.
  await words(first).click()
  await first.keyboard.press('End')
  await first.keyboard.type(' And')
  const demoted = await first.request.patch(`/api/people/${person}`, { data: { instanceRole: 'member' } })
  expect(demoted.status(), await demoted.text()).toBe(200)
  await first.keyboard.type(' cups.', { delay: 20 })
  await expect(line(first)).not.toContainText('company’s agents')
  await expect(saving(first)).toHaveText('Saved')

  // Removed, from People in another tab, where the dialog says what goes and what stays. The note stays with whoever it was
  // shared with, and they type on.
  const settings = await first.context().newPage()
  settings.on('pageerror', (error) => errors.push(error.message))
  await settings.goto('/settings/people', { waitUntil: 'networkidle' })
  const row = settings.getByTestId(`person-${person}`)
  await row.getByRole('button', { name: 'Remove Rowan Hale' }).click()
  await expect(row.getByRole('alert')).toContainText('Removing them also deletes 1 note for good. 1 note they shared stays with the people who have it.')
  await row.scrollIntoViewIfNeeded()
  await shot(settings, 'remove-dialog')
  await first.keyboard.type(' Come', { delay: 20 })
  await row.getByRole('button', { name: 'Remove person' }).click()
  await expect(row).toHaveCount(0)
  await settings.close()
  await first.keyboard.type(' at six.', { delay: 20 })
  await expect(line(first)).toContainText('A note shared with you')
  await expect(saving(first)).toHaveText('Saved')
  const whole = 'Bring a dish. Plates too. And cups. Come at six.'
  await expect(words(first)).toContainText(whole)
  await shot(first, 'owner-removed')

  // Listed as somebody else's still, and it is all there when it is opened again.
  await first.reload({ waitUntil: 'networkidle' })
  await ready(first)
  await expect(words(first)).toContainText(whole)
  await first.goto('/notes', { waitUntil: 'networkidle' })
  await intoNotes(first)
  await expect(first.locator(`section[aria-label="Shared with me"] [data-note-row="people/${id}"]`).first()).toBeVisible()
  await expect(first.locator(`section[aria-label="My notes"] [data-note-row="people/${id}"]`)).toHaveCount(0)
  await shot(first, 'listed')

  // Somebody makes notes while their removal is being confirmed: the numbers are shown again, and one press confirms once.
  const busy = await invited(browser, paired, 'Wren Cole', 'owner', `wren-${Date.now()}`)
  const wren = await accountOf(busy)
  const people = await first.context().newPage()
  people.on('pageerror', (error) => errors.push(error.message))
  const sent: string[] = []
  people.on('request', (request) => { if (request.method() === 'DELETE') sent.push(request.url()) })
  await people.goto('/settings/people', { waitUntil: 'networkidle' })
  const theirs = people.getByTestId(`person-${wren}`)
  await theirs.getByRole('button', { name: 'Remove Wren Cole' }).click()
  const press = theirs.getByRole('button', { name: 'Remove person' })
  await expect(press).toBeEnabled()
  for (const title of ['Rota', 'Keys']) expect((await busy.request.post('/api/human-notes', { data: { title } })).status()).toBe(201)
  await press.focus()
  for (let held = 0; held < 12; held++) {
    await people.keyboard.down('Enter')
    await people.waitForTimeout(150)
  }
  await people.keyboard.up('Enter')
  await expect(theirs.getByRole('alert')).toContainText('Removing them also deletes 2 notes for good.')
  await people.keyboard.press('Enter')
  await people.waitForTimeout(1000)
  expect(sent).toHaveLength(1)
  await expect(press).toBeEnabled()
  await press.click()
  await expect(theirs).toHaveCount(0)
  expect(sent).toHaveLength(2)
  await people.close()
  expect(errors).toEqual([])
})
