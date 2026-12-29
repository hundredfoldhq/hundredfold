import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type Browser, type Locator, type Page } from '@playwright/test'

/**
 * The operator's navigation order on a sandbox gateway: reordered in Settings, written to config.yaml, and drawn by
 * the desktop rail, the phone's bottom bar and its More screen. Run it against a throwaway instance with the calendar
 * and Notes on and no `navigation:` in its config.yaml.
 */

const home = process.env.HUNDREDFOLD_VERIFY_HOME
const url = process.env.HUNDREDFOLD_VERIFY_URL
const artifacts = process.env.HUNDREDFOLD_VERIFY_ARTIFACTS
if (!home || !url || !artifacts) throw new Error('HUNDREDFOLD_VERIFY_HOME, HUNDREDFOLD_VERIFY_URL and HUNDREDFOLD_VERIFY_ARTIFACTS are required')

const DESKTOP = { width: 1440, height: 900 }
const PHONE = { width: 390, height: 844 }

const config = () => fs.readFileSync(path.join(home, 'config.yaml'), 'utf8')
/** The `navigation:` block of config.yaml, on one line, or nothing. */
const navigationBlock = () => (/^navigation:.*(\n[ -].*)*/m.exec(config())?.[0] ?? '').replace(/\s+/g, ' ')

async function open(browser: Browser, size: typeof DESKTOP, route: string): Promise<Page> {
  const context = await browser.newContext({ baseURL: url, viewport: size, screen: size, hasTouch: size === PHONE, serviceWorkers: 'block' })
  await context.addInitScript(() => localStorage.setItem('hundredfold-onboarded', 'true'))
  const page = await context.newPage()
  await page.goto(route, { waitUntil: 'networkidle' })
  return page
}

const shot = (page: Page, name: string) => page.screenshot({ path: path.join(artifacts, `${name}.png`), animations: 'disabled' })
const names = (links: Locator) => links.evaluateAll((all) => all.map((link) => link.getAttribute('aria-label') ?? link.textContent?.trim()))
const rail = (page: Page) => names(page.getByTestId('rail-items').locator('a, button'))
const bar = (page: Page) => names(page.getByRole('navigation', { name: 'Primary' }).getByRole('link'))
const more = (page: Page) => names(page.getByRole('dialog', { name: 'More' }).getByRole('link'))
const rows = (page: Page, list: string) => page.getByRole('list', { name: list, exact: true }).getByRole('listitem')

/** Drags a row's grip onto another row's place with the pointer. */
async function drag(page: Page, from: Locator, onto: Locator) {
  // Both rows have to be on screen: the list does not scroll under a drag.
  await onto.locator('..').evaluate((list) => list.scrollIntoView({ block: 'center' }))
  const grip = (await from.locator('[data-nav-grip]').boundingBox())!
  const target = (await onto.boundingBox())!
  await page.mouse.move(grip.x + grip.width / 2, grip.y + grip.height / 2)
  await page.mouse.down()
  await page.mouse.move(grip.x + grip.width / 2, target.y + 4, { steps: 12 })
  await page.mouse.up()
}

test.describe.configure({ mode: 'serial' })

test('desktop: the default order, then a rail reordered by drag and keyboard', async ({ browser }) => {
  expect(navigationBlock()).toBe('')
  const page = await open(browser, DESKTOP, '/')
  await expect.poll(async () => (await rail(page)).slice(1, 6)).toEqual(['Chat', 'Consoles', 'Calendar', 'Todos', 'Notes'])
  await shot(page, 'desktop-rail-before')

  await page.goto('/settings/navigation')
  await expect(rows(page, 'sidebar').first()).toBeVisible()
  await shot(page, 'desktop-settings-before')

  // Drag Organization to the head of the list, then move Todos up to follow it with the keyboard alone.
  const sidebar = rows(page, 'sidebar')
  await drag(page, sidebar.filter({ hasText: 'Organization' }), sidebar.first())
  await expect.poll(navigationBlock).toContain('sidebar: - org - chat')
  const up = page.getByRole('button', { name: 'Move Todos up in the sidebar' })
  await up.focus()
  for (let press = 0; press < 3; press++) await page.keyboard.press('Enter')
  await expect.poll(navigationBlock).toContain('sidebar: - org - todos - chat - consoles - calendar')
  await expect(up).toBeFocused()

  await expect.poll(async () => (await rail(page)).slice(1, 6)).toEqual(['Organization', 'Todos', 'Chat', 'Consoles', 'Calendar'])
  await shot(page, 'desktop-settings-after')

  await page.reload()
  await expect.poll(async () => (await rail(page)).slice(1, 4)).toEqual(['Organization', 'Todos', 'Chat'])
  await expect(rows(page, 'sidebar').first()).toContainText('Organization')
  await page.goto('/', { waitUntil: 'networkidle' })
  await expect.poll(async () => (await rail(page)).slice(1, 4)).toEqual(['Organization', 'Todos', 'Chat'])
  await shot(page, 'desktop-rail-after')
  await page.context().close()
})

test('phone: pinning a fifth item puts it on More, and More follows its list', async ({ browser }) => {
  const page = await open(browser, PHONE, '/')
  await expect.poll(() => bar(page)).toEqual(['Chat', 'Todos', 'Calendar', 'More'])
  await shot(page, 'phone-bar-before')
  await page.goto('/more')
  await expect.poll(async () => (await more(page)).slice(0, 3)).toEqual(['Consoles', 'Notes', 'Organization'])
  await shot(page, 'phone-more-before')

  await page.goto('/settings/navigation')
  const add = page.getByRole('combobox', { name: 'Add to the bottom bar' })
  await add.selectOption('consoles')
  await add.selectOption('org')
  await expect(rows(page, 'bottom bar')).toHaveCount(5)
  await expect(rows(page, 'bottom bar').nth(4)).toContainText('on More')
  await expect.poll(navigationBlock).toContain('bottomBar: - chat - todos - calendar - consoles - org')
  await page.getByRole('list', { name: 'bottom bar', exact: true }).scrollIntoViewIfNeeded()
  await shot(page, 'phone-settings-bar')

  const moreRows = rows(page, 'More screen')
  await drag(page, moreRows.filter({ hasText: 'Activity' }), moreRows.first())
  await expect.poll(navigationBlock).toContain('more: - logs - ')
  await page.getByRole('button', { name: 'Move Settings up in the More screen' }).press('Enter')

  await expect.poll(() => bar(page)).toEqual(['Chat', 'Todos', 'Calendar', 'Consoles', 'More'])
  await page.goto('/', { waitUntil: 'networkidle' })
  await expect.poll(() => bar(page)).toEqual(['Chat', 'Todos', 'Calendar', 'Consoles', 'More'])
  await shot(page, 'phone-bar-after')

  await page.goto('/more')
  // The whole list, polled: until the gateway's feature switches are read, Calendar is not yet an item to count.
  await expect.poll(() => more(page)).toEqual(['Activity', 'Notes', 'Organization', 'Cron', 'Engines', 'Statistics', 'Auto-Dispatch', 'Hooks', 'Settings', 'Skills'])
  await shot(page, 'phone-more-after')

  // A pinned Consoles tab shows the consoles list and is the lit one; Chat goes back to the chat list.
  await page.goto('/')
  const primary = page.getByRole('navigation', { name: 'Primary' })
  await primary.getByRole('link', { name: 'Consoles' }).click()
  await expect(primary.getByRole('link', { name: 'Consoles' })).toHaveAttribute('aria-current', 'page')
  await expect(primary.getByRole('link', { name: 'More' })).not.toHaveAttribute('aria-current', 'page')
  await shot(page, 'phone-consoles-tab')
  await primary.getByRole('link', { name: 'Chat' }).click()
  await expect(primary.getByRole('link', { name: 'Chat' })).toHaveAttribute('aria-current', 'page')
  await expect(primary.getByRole('link', { name: 'Consoles' })).not.toHaveAttribute('aria-current', 'page')
  await page.context().close()
})

test('phone: Chat taken off the bar is still reached from More, from a page tab', async ({ browser }) => {
  const page = await open(browser, PHONE, '/settings/navigation')
  await page.getByRole('button', { name: 'Remove Chat from the bottom bar' }).click()
  await expect.poll(navigationBlock).toContain('bottomBar: - todos - calendar')
  const primary = page.getByRole('navigation', { name: 'Primary' })
  const sheet = page.getByRole('dialog', { name: 'More' })

  for (const route of ['/org', '/todos']) {
    await page.goto(route, { waitUntil: 'networkidle' })
    await primary.getByRole('link', { name: 'More' }).click()
    await sheet.getByRole('link', { name: 'Chat', exact: true }).click()
    // The last of them: the one before is the back-swipe's preview of the list.
    await expect(page.locator('[data-chat-list-scroll]').last()).toBeVisible()
    await expect(page).toHaveURL(/\/$/)
    await expect(primary.getByRole('link', { name: 'More' })).toHaveAttribute('aria-current', 'page')
  }
  await shot(page, 'phone-chat-from-more')
  await page.context().close()
})

test('a hand edit of config.yaml moves an open page, unknown ids skipped; reset goes back to the default', async ({ browser }) => {
  const page = await open(browser, DESKTOP, '/org')
  await expect.poll(async () => (await rail(page)).slice(1, 3)).toEqual(['Organization', 'Todos'])

  const edited = config().replace(/^navigation:.*(\n[ -].*)*/m, 'navigation:\n  sidebar: [app:not-installed, cron, chat]')
  fs.writeFileSync(path.join(home, 'config.yaml'), edited)
  await expect.poll(async () => (await rail(page)).slice(1, 4), { timeout: 15_000 }).toEqual(['Cron', 'Chat', 'Consoles'])

  // A reorder in Settings keeps the id it does not show.
  await page.goto('/settings/navigation')
  await page.getByRole('button', { name: 'Move Chat up in the sidebar' }).press('Enter')
  await expect.poll(navigationBlock).toContain('sidebar: - app:not-installed - chat - cron')

  await page.getByRole('button', { name: 'Reset the sidebar to the default order' }).click()
  await expect.poll(navigationBlock).not.toContain('sidebar')
  await expect.poll(async () => (await rail(page)).slice(1, 4)).toEqual(['Chat', 'Consoles', 'Calendar'])
  await page.context().close()
})
