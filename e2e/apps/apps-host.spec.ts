import { expect, test, type Page } from '@playwright/test'
import { DESKTOP, PHONE, configText, editApp, enable, instanceHome, open, shot, writeAppFile, writeConfig } from './gateway'
import { APPS, writeApps } from './sample-apps'

/**
 * Custom apps in the dashboard against the real gateway routes (quickstart steps 7 and 10), on desktop and phone, with or
 * without sign-in. It writes two apps into a throwaway instance and turns them on.
 */

test.describe.configure({ mode: 'serial' })

const rail = (page: Page) => page.getByTestId('rail-items')
const railItem = (page: Page, name: string) => rail(page).getByLabel(name, { exact: true })

/** Every `/api/apps` answer that was not a success, and every page error, for the run to end empty. */
const problems: string[] = []
function watch(page: Page): Page {
  page.on('pageerror', (error) => problems.push(`page error: ${error.message}`))
  page.on('response', (response) => {
    if (response.url().includes('/api/apps') && response.status() >= 400 && !response.url().includes('/settings')) problems.push(`${response.status()} ${response.url()}`)
  })
  return page
}

test.beforeAll(async ({ browser }) => {
  writeApps(instanceHome())
  const page = await open(browser, DESKTOP, '/')
  for (const id of ['kitchen-timer', 'unit-converter']) await expect.poll(() => enable(page, id), { timeout: 20_000 }).toBe(200)
  await page.context().close()
})

test.afterAll(() => expect(problems).toEqual([]))

test('desktop: a panel app is a sidebar section, an app without one opens its tab', async ({ browser }) => {
  const page = watch(await open(browser, DESKTOP, '/'))
  const code: string[] = []
  page.on('request', (request) => { if (request.url().includes('client.js')) code.push(new URL(request.url()).pathname) })

  await expect(rail(page).locator('span[data-app-icon="kitchen-timer"]')).toBeVisible()
  await expect(rail(page).locator('img[data-app-icon="unit-converter"]')).toBeVisible()
  expect(code).toEqual([])

  const panel = page.getByTestId('app-panel')
  await railItem(page, 'Kitchen timer').click()
  await expect(panel).toContainText('Timer panel v1')
  await shot(page, 'desktop-panel')
  await railItem(page, 'Kitchen timer').click()
  // A folded column keeps its panel, at no width and out of reach.
  const folded = page.locator('[inert] [data-testid="app-panel"]')
  await expect(folded).toHaveCount(1)
  await railItem(page, 'Kitchen timer').click()
  await expect(folded).toHaveCount(0)

  await panel.getByRole('link', { name: 'Open full view' }).click()
  await expect(page).toHaveURL(/\/apps\/kitchen-timer$/)
  await expect(page.getByText('Kitchen timer v1')).toBeVisible()
  await page.getByRole('button', { name: 'Ask the gateway' }).click()
  await expect(page.getByTestId('answer')).toHaveText('Oven: 10 min')
  // `ctx.host.notify` in the gateway reaches the page as an `app:notice`.
  await expect(page.getByText('Asked about Oven')).toBeVisible()
  await shot(page, 'desktop-full-view')

  await railItem(page, 'Unit converter').click()
  await expect(page).toHaveURL(/\/apps\/unit-converter$/)
  await expect(page.getByText('Unit converter page')).toBeVisible()
  await shot(page, 'desktop-page-app-tab')
  expect([...new Set(code)].sort()).toEqual(['/api/apps/kitchen-timer/client.js', '/api/apps/unit-converter/client.js'])
  await page.context().close()
})

test('desktop: dragging the rail icon into the tabs opens the app there', async ({ browser }) => {
  const page = watch(await open(browser, DESKTOP, '/apps/kitchen-timer'))
  const strip = page.locator('[data-pane-tab-group]').first()
  await expect(strip.locator('[data-app-icon="kitchen-timer"]')).toBeVisible()
  await expect(strip.locator('[data-app-icon="unit-converter"]')).toHaveCount(0)
  await railItem(page, 'Unit converter').dragTo(strip)
  await expect(strip.locator('[data-app-icon="unit-converter"]')).toBeVisible()
  await expect(page.getByText('Unit converter page')).toBeVisible()
  await shot(page, 'desktop-dragged-tab')
  await page.context().close()
})

test('editing the app reloads the open view', async ({ browser }) => {
  const page = watch(await open(browser, DESKTOP, '/apps/kitchen-timer'))
  await expect(page.getByText('Kitchen timer v1')).toBeVisible()
  const before = Date.now()
  editApp('kitchen-timer', 'app.tsx', 'Kitchen timer v1', 'Kitchen timer v2')
  await expect(page.getByText('Kitchen timer v2')).toBeVisible({ timeout: 15_000 })
  console.log(`reload after edit: ${Date.now() - before} ms`)
  await shot(page, 'desktop-reloaded')
  await page.context().close()
})

test('Settings › Apps: status, the settings form and its refusal, the switch, a broken build', async ({ browser }) => {
  const page = watch(await open(browser, DESKTOP, '/settings/apps'))
  await expect(page.getByTestId('app-status-kitchen-timer')).toHaveText('Running')
  await page.getByRole('button', { name: 'Show the settings of Kitchen timer' }).click()
  const form = page.getByTestId('app-settings-kitchen-timer')
  const minutes = form.locator('[data-setting="minutes"] input')
  await expect(minutes).toHaveValue('10')
  await minutes.fill('500')
  await form.getByRole('button', { name: 'Save settings' }).click()
  await expect(page.getByTestId('app-settings-refusal-kitchen-timer')).toContainText('minutes')
  await shot(page, 'desktop-settings-refusal')
  await minutes.fill('25')
  await form.locator('[data-setting="apiKey"] input').fill('test-key')
  await form.getByRole('button', { name: 'Save settings' }).click()
  await expect(form.getByRole('status')).toHaveText('Saved')
  await expect(form).toContainText('Set. Leave empty to keep it.')
  await expect(form.locator('[data-setting="apiKey"] input')).toHaveValue('')
  await shot(page, 'desktop-settings')

  // The drawn control sits over the checkbox it stands for, so it is what a pointer presses.
  const toggle = page.getByTestId('app-row-unit-converter').locator('[data-slot="switch-control"]')
  const asked: string[] = []
  page.on('request', (request) => { if (request.url().includes('/unit-converter/icon.svg')) asked.push(request.url()) })
  await toggle.click()
  await expect(page.getByTestId('app-status-unit-converter')).toHaveText('Off')
  await expect(railItem(page, 'Unit converter')).toHaveCount(0)
  // An app that is off draws the fallback, and its file is not asked for.
  await expect(page.getByTestId('app-row-unit-converter').locator('[data-app-icon]')).toHaveCount(0)
  await page.waitForTimeout(1_000)
  expect(asked).toEqual([])
  await toggle.click()
  await expect(page.getByTestId('app-status-unit-converter')).toHaveText('Running')
  await expect(railItem(page, 'Unit converter')).toBeVisible()

  editApp('unit-converter', 'app.tsx', 'export default function', 'export default function (')
  await expect(page.getByTestId('app-status-unit-converter')).toHaveText('Error', { timeout: 15_000 })
  await expect(page.getByTestId('app-error-unit-converter')).not.toBeEmpty()
  await expect(railItem(page, 'Unit converter')).toBeVisible()
  await shot(page, 'desktop-settings-broken')
  editApp('unit-converter', 'app.tsx', 'export default function (', 'export default function')
  await expect(page.getByTestId('app-status-unit-converter')).toHaveText('Running', { timeout: 15_000 })

  // A file that could freeze the tab is not served, and the row says so.
  const plain = APPS['unit-converter']!['icon.svg']!
  writeAppFile('unit-converter', 'icon.svg', plain.replace('</svg>', `${'<use href="#a"/>'.repeat(9)}</svg>`))
  await expect(page.getByTestId('app-warning-unit-converter')).toContainText('more than 8 <use> elements', { timeout: 15_000 })
  await expect(page.getByTestId('app-row-unit-converter').locator('[data-app-icon]')).toHaveCount(0)
  await shot(page, 'desktop-settings-icon-refused')
  writeAppFile('unit-converter', 'icon.svg', plain)
  await expect(page.getByTestId('app-warning-unit-converter')).toHaveCount(0, { timeout: 15_000 })

  await page.goto('/apps/kitchen-timer')
  await page.getByRole('button', { name: 'Ask the gateway' }).click()
  await expect(page.getByTestId('answer')).toHaveText('Oven: 25 min')
  await page.context().close()
})

test('phone: the app is on More, opens its full view, and can be pinned to the bottom bar', async ({ browser }) => {
  const page = watch(await open(browser, PHONE, '/todos'))
  const bar = page.getByRole('navigation', { name: 'Primary' })
  const sheet = page.getByRole('dialog', { name: 'More' })
  await bar.getByRole('link', { name: 'More' }).click()
  await expect(sheet.locator('[data-app-icon="kitchen-timer"]')).toBeVisible()
  await expect(sheet.locator('[data-app-icon="unit-converter"]')).toBeVisible()
  await shot(page, 'phone-more')
  await sheet.getByRole('link', { name: 'Kitchen timer' }).click()
  await expect(page).toHaveURL(/\/apps\/kitchen-timer$/)
  await expect(page.getByText('Kitchen timer v2')).toBeVisible()
  await shot(page, 'phone-full-view')

  const original = configText()
  try {
    writeConfig(`${original}\nnavigation:\n  bottomBar: [chat, app:kitchen-timer, todos]\n`)
    await page.goto('/todos')
    await expect(bar.locator('[data-app-icon="kitchen-timer"]')).toBeVisible({ timeout: 15_000 })
    await shot(page, 'phone-bottom-bar')
    await page.goto('/settings/navigation')
    const pinned = page.getByRole('list', { name: 'bottom bar', exact: true }).getByRole('listitem').filter({ hasText: 'Kitchen timer' })
    await expect(pinned.locator('[data-app-icon="kitchen-timer"]')).toBeVisible()
    await pinned.scrollIntoViewIfNeeded()
    await shot(page, 'phone-settings-navigation')
  } finally {
    writeConfig(original)
  }
  await page.goto('/settings/apps')
  await expect(page.getByTestId('app-status-kitchen-timer')).toHaveText('Running')
  await shot(page, 'phone-settings-apps')
  await page.context().close()
})

test('Settings › Navigation: pin an app to the phone bar, a fifth goes to More, and the rail order is saved', async ({ browser }) => {
  const original = configText()
  try {
    const phone = watch(await open(browser, PHONE, '/settings/navigation'))
    const bar = phone.getByRole('navigation', { name: 'Primary' })
    const rows = phone.getByRole('list', { name: 'bottom bar', exact: true }).getByRole('listitem')
    const add = phone.getByRole('combobox', { name: 'Add to the bottom bar' })
    // Three are on the bar by default, so the first app joins them and the second is the fifth.
    await add.selectOption({ label: 'Kitchen timer' })
    await expect(rows.filter({ hasText: 'Kitchen timer' })).not.toContainText('on More')
    await expect(bar.locator('[data-app-icon="kitchen-timer"]')).toBeVisible()
    await add.selectOption({ label: 'Unit converter' })
    await expect(rows.filter({ hasText: 'Unit converter' })).toContainText('on More')
    await expect.poll(configText).toContain('app:unit-converter')
    await expect(bar.locator('[data-app-icon="unit-converter"]')).toHaveCount(0)
    await shot(phone, 'phone-pinned')
    await bar.getByRole('link', { name: 'More' }).click()
    await expect(phone.getByRole('dialog', { name: 'More' }).locator('[data-app-icon="unit-converter"]')).toBeVisible()
    await phone.context().close()

    const desktop = watch(await open(browser, DESKTOP, '/settings/navigation'))
    const apps = () => rail(desktop).locator('[data-app-icon]').evaluateAll((icons) => icons.map((icon) => icon.getAttribute('data-app-icon')))
    await expect.poll(apps).toEqual(['kitchen-timer', 'unit-converter'])
    // An app switched off and on in between writes the same file, and the page's next edit still goes in.
    const section = (name: string) => desktop.getByRole('navigation', { name: 'Settings sections' }).getByText(name, { exact: true })
    await section('Apps').click()
    for (const status of ['Off', 'Running']) {
      await desktop.getByTestId('app-row-kitchen-timer').locator('[data-slot="switch-control"]').click()
      await expect(desktop.getByTestId('app-status-kitchen-timer')).toHaveText(status)
    }
    await section('Navigation').click()
    await desktop.getByRole('button', { name: 'Move Unit converter up in the sidebar' }).click()
    await expect.poll(apps).toEqual(['unit-converter', 'kitchen-timer'])
    await expect.poll(configText).toMatch(/sidebar:[^]*app:unit-converter[^]*app:kitchen-timer/)
    await shot(desktop, 'desktop-settings-navigation')
    await desktop.context().close()
  } finally {
    writeConfig(original)
  }
})
