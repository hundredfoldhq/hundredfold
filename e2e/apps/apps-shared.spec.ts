import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { DESKTOP, PHONE, cli, editApp, enable, instanceHome, open, shot } from './gateway'

/**
 * Shared data in the dashboard against the real socket (quickstart steps 8 and 9): a change made from the command line
 * or in another browser shows in the example app without a reload, survives an edit of the app, and a write from a page
 * reads back at once.
 */

test.describe.configure({ mode: 'serial' })

const TALLY = `import { Button, React, shared, useShared } from '@hundredfold/app'

export const meta = { name: 'Tally' }
export const count = shared.value<number>('count', 0)

export default function Tally() {
  const shown = useShared(count)
  const [readBack, setReadBack] = React.useState('')
  const add = async () => {
    await count.set(count.get() + 1)
    setReadBack(String(count.get()))
  }
  return (
    <div>
      <p data-testid="count">{shown}</p>
      <Button onClick={add}>Add one</Button>
      <p data-testid="read-back">{readBack}</p>
    </div>
  )
}
`

const addStep = (title: string) => cli('app', 'meal-prep', 'addStep', '--title', title, '--minutes', '1')

test.beforeAll(async ({ browser }) => {
  const apps = path.join(instanceHome(), 'apps')
  fs.cpSync(path.resolve('examples/apps/meal-prep'), path.join(apps, 'meal-prep'), { recursive: true })
  fs.mkdirSync(path.join(apps, 'tally'), { recursive: true })
  fs.writeFileSync(path.join(apps, 'tally', 'app.tsx'), TALLY)
  const page = await open(browser, DESKTOP, '/')
  for (const id of ['meal-prep', 'tally']) await expect.poll(() => enable(page, id), { timeout: 20_000 }).toBe(200)
  await page.context().close()
})

/** Marks the document, so that a reload between two looks at it would show. */
const mark = (page: Page) => page.evaluate(() => { (window as { marked?: boolean }).marked = true })
const sameDocument = (page: Page) => page.evaluate(() => (window as { marked?: boolean }).marked === true)

const errors: string[] = []
function watch(page: Page): Page {
  page.on('pageerror', (error) => { errors.push(error.message) })
  return page
}
test.afterAll(() => expect(errors).toEqual([]))

test('desktop: a step added from the command line reaches the panel and the full view', async ({ browser }) => {
  const page = watch(await open(browser, DESKTOP, '/'))
  const panel = page.getByTestId('app-panel')
  await page.getByTestId('rail-items').getByLabel('Meal prep', { exact: true }).click()
  await expect(panel).toContainText('Printer offline')
  await mark(page)
  addStep('Chop onions')
  await expect(panel.getByRole('button', { name: 'Start: Chop onions' })).toBeVisible()

  await panel.getByRole('link', { name: 'Open full view' }).click()
  const full = page.locator('[data-app-view="meal-prep"]')
  await expect(full).toContainText('Chop onions')
  addStep('Roast potatoes')
  await expect(full).toContainText('Roast potatoes')
  await expect(panel).toContainText('Chop onions')
  expect(await sameDocument(page)).toBe(true)
  await shot(page, 'desktop-shared')
  await page.context().close()
})

test('phone: a step added from the command line reaches the full view', async ({ browser }) => {
  const page = watch(await open(browser, PHONE, '/apps/meal-prep'))
  await expect(page.getByText('Roast potatoes')).toBeVisible()
  await mark(page)
  addStep('Dress salad')
  await expect(page.getByText('Dress salad')).toBeVisible()
  expect(await sameDocument(page)).toBe(true)
  await shot(page, 'phone-shared')
  await page.context().close()
})

/** The row of one step in the full view. */
const step = (page: Page, title: string) => page.locator('[data-app-view="meal-prep"] div', { hasText: title }).last()
const countdown = async (page: Page, title: string) => {
  const [, minutes, seconds] = /(\d+):(\d\d)/.exec(await step(page, title).innerText()) ?? []
  return Number(minutes) * 60 + Number(seconds)
}

test('a step started in one browser runs in the other, and keeps counting down over an edit', async ({ browser }) => {
  const starter = watch(await open(browser, DESKTOP, '/apps/meal-prep'))
  const other = watch(await open(browser, DESKTOP, '/apps/meal-prep'))
  addStep('Boil rice')
  await expect(step(other, 'Boil rice')).toContainText('waiting')
  await mark(other)

  let since = Date.now()
  await step(starter, 'Boil rice').getByRole('button', { name: 'Start' }).click()
  await expect(step(other, 'Boil rice')).toContainText('running')
  console.log(`started step reached the other browser: ${Date.now() - since} ms`)
  const before = await countdown(other, 'Boil rice')

  since = Date.now()
  editApp('meal-prep', 'app.tsx', '<CardTitle>Meal prep</CardTitle>', '<CardTitle>Meal prep, tonight</CardTitle>')
  await expect(other.getByText('Meal prep, tonight')).toBeVisible({ timeout: 15_000 })
  console.log(`reload after edit with a step running: ${Date.now() - since} ms`)
  await expect(step(other, 'Boil rice')).toContainText('running')
  await expect.poll(() => countdown(other, 'Boil rice')).toBeLessThan(before)
  expect(await countdown(other, 'Boil rice')).toBeGreaterThan(0)
  expect(await sameDocument(other)).toBe(true)
  await shot(other, 'desktop-running-after-edit')
  await starter.context().close()
  await other.context().close()
})

test('a write from the page reads back at once, and reaches another tab', async ({ browser }) => {
  const writer = watch(await open(browser, DESKTOP, '/apps/tally'))
  const reader = watch(await open(browser, DESKTOP, '/apps/tally'))
  await expect(reader.getByTestId('count')).toHaveText('0')
  for (const count of ['1', '2']) {
    await writer.getByRole('button', { name: 'Add one' }).click()
    await expect(writer.getByTestId('read-back')).toHaveText(count)
    await expect(reader.getByTestId('count')).toHaveText(count)
  }
  await writer.context().close()
  await reader.context().close()
})

const MENU = (initial: string, body: string) => `import { React, shared, useShared } from '@hundredfold/app'

export const meta = { name: 'Menu' }
export const menu = shared.value('menu', ${initial})

export default function Menu() {
  const now = useShared(menu)
  return <p data-testid="menu">{${body}}</p>
}
`

test('an edit to the initial value of data never written reaches a page that is open', async ({ browser }) => {
  const file = path.join(instanceHome(), 'apps', 'menu', 'app.tsx')
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, MENU('{ day: 1 }', '`day ${now.day}`'))
  const page = watch(await open(browser, DESKTOP, '/'))
  await expect.poll(() => enable(page, 'menu'), { timeout: 20_000 }).toBe(200)
  await page.goto('/apps/menu')
  await expect(page.getByTestId('menu')).toHaveText('day 1')
  await mark(page)
  fs.writeFileSync(file, MENU("{ day: 1, meals: ['soup'] }", "now.meals.join(', ')"))
  await expect(page.getByTestId('menu')).toHaveText('soup', { timeout: 15_000 })
  expect(await sameDocument(page)).toBe(true)
  await page.context().close()
})
