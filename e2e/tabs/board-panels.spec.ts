import { expect, test, type Browser, type Page } from '@playwright/test'
import { artifactPath, DESKTOP } from '../chat-grid-drop/chat-grid-drop.context'
import { gatewayToken, seededSessionIds } from '../chat-grid-drop/chat-grid-drop.helpers'

/**
 * Board screens are tabs and in-tab panels, not dialogs (spec 014, U2, research R3): the sprint planner opens inside
 * the Todos tab and survives a reload, at full width and in a 360px pane; a card's "View as board" opens a
 * `todo-board:` tab, at every width, the phone's included. Run against a throwaway sandbox by scripts/verify-tabs.sh.
 */

const LAYOUT_KEY = 'hundredfold-chat-split-layout'

async function post(page: Page, path: string, data: unknown): Promise<Record<string, any>> {
  const response = await page.request.post(path, { data })
  expect(response.ok(), `${path}: ${await response.text()}`).toBe(true)
  return response.json() as Promise<Record<string, any>>
}

/** A chat on the left and the Todos tab on the right (`right` of the width), with sprints and a Todo that has sub-Todos. */
async function open(browser: Browser, right: number) {
  const context = await browser.newContext({ viewport: DESKTOP, screen: DESKTOP, extraHTTPHeaders: { authorization: `Bearer ${gatewayToken()}` } })
  const page = await context.newPage()
  await page.goto('/', { waitUntil: 'networkidle' })
  const [a] = await seededSessionIds(page)
  const sprints = (await (await page.request.get('/api/sprints')).json()) as { sprints: Array<{ name: string }> }
  if (!sprints.sprints.some((sprint) => sprint.name === 'Sprint 12')) {
    const active = await post(page, '/api/sprints', { name: 'Sprint 12', goal: 'Ship the tab system', startsAt: '2026-12-07', endsAt: '2026-12-18' })
    await post(page, `/api/sprints/${active.sprint.id}/start`, {})
    await post(page, '/api/sprints', { name: 'Sprint 13', startsAt: '2026-12-21', endsAt: '2027-01-08' })
    const parent = await post(page, '/api/work-items', { title: 'Move board screens into tabs' })
    for (const title of ['Sub-board opens as a tab', 'Sprint planner as an in-tab panel', 'Screenshots at 360px']) {
      await post(page, '/api/work-items', { title, parentId: parent.workItem.id })
    }
  }
  await page.evaluate(({ key, a, right }) => {
    localStorage.setItem('hundredfold-onboarded', 'true')
    localStorage.removeItem('hundredfold-chat-working-set')
    localStorage.setItem(key, JSON.stringify({
      version: 2, auto: false, focusedGroupId: 'g2', focusHistory: [a], pinned: [], nextId: 3, tabState: {},
      root: {
        type: 'split', id: 's1', direction: 'row', sizes: [1 - right, right],
        children: [{ type: 'group', id: 'g1', tabs: [a], activeTab: a }, { type: 'group', id: 'g2', tabs: ['todos:'], activeTab: 'todos:' }],
      },
    }))
  }, { key: LAYOUT_KEY, a: a!, right })
  await page.goto('/todos', { waitUntil: 'networkidle' })
  await expect(page.getByTestId('todo-board-scroll')).toBeVisible()
  return { context, page }
}

async function manageSprints(page: Page) {
  await page.getByTestId('filter-chip-sprint').click()
  await page.getByTestId('filter-sprint-manage').click()
  await expect(page.getByTestId('sprints-panel')).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
}

test('the sprint planner opens inside the Todos tab and comes back after a reload', async ({ browser }) => {
  const { context, page } = await open(browser, 0.62)
  await page.screenshot({ path: artifactPath('10-board-before.png') })
  await manageSprints(page)
  await expect(page.getByTestId('sprints-panel').getByText('Sprint 12')).toBeVisible()
  await page.screenshot({ path: artifactPath('11-planner-panel-1440.png') })

  await page.reload({ waitUntil: 'networkidle' })
  await expect(page.getByTestId('sprints-panel')).toBeVisible()

  await page.getByTestId('sprints-panel').getByText('Complete…').click()
  await expect(page.getByTestId('sprint-complete-panel')).toBeVisible()
  await page.screenshot({ path: artifactPath('12-planner-complete-1440.png') })
  await page.getByTestId('sprint-complete-panel').getByRole('button', { name: 'Back' }).click()
  await page.getByTestId('sprints-panel-close').click()
  await expect(page.getByTestId('sprints-panel')).toHaveCount(0)
  await expect(page.getByTestId('todo-board-scroll')).toBeVisible()
  await context.close()
})

test('the sprint planner lays out in a 360px pane', async ({ browser }) => {
  const probe = await open(browser, 0.5)
  const width = await probe.page.getByTestId('todo-board-scroll').evaluate((el) => el.getBoundingClientRect().width)
  await probe.context.close()
  // The pane was half the panes' width: a 360px pane is 360 / (2 × width) of it.
  const { context, page } = await open(browser, Math.min(0.9, 360 / (2 * width)))
  await manageSprints(page)
  const paneWidth = await page.getByTestId('sprints-panel').evaluate((el) => el.getBoundingClientRect().width)
  expect(paneWidth).toBeLessThan(400)
  const overflow = await page.getByTestId('sprints-panel').evaluate((el) => el.scrollWidth - el.clientWidth)
  expect(overflow).toBeLessThanOrEqual(0)
  await page.screenshot({ path: artifactPath('13-planner-panel-360-pane.png') })
  await context.close()
})

test('View as board on a card opens the sub-board as a tab', async ({ browser }) => {
  const { context, page } = await open(browser, 0.62)
  const card = page.locator('[data-board-card]', { hasText: 'Move board screens into tabs' }).first()
  await expect(card).toBeVisible()
  await card.click({ button: 'right' })
  await page.getByTestId('board-card-view-board').click()
  await expect(page.getByTestId('sub-board-tab-view')).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByTestId('sub-board-tab-view').locator('[data-board-card]', { hasText: 'Sprint planner as an in-tab panel' })).toBeVisible()
  await page.screenshot({ path: artifactPath('14-sub-board-tab.png') })
  await context.close()
})

test('View as board on a Todo page opens the sub-board as a tab', async ({ browser }) => {
  const { context, page } = await open(browser, 0.62)
  const card = page.locator('[data-board-card]', { hasText: 'Move board screens into tabs' }).first()
  const id = await card.getAttribute('data-board-card')
  await page.goto(`/todos/${id}`, { waitUntil: 'networkidle' })
  await page.getByRole('tab', { name: /Sub-Todos/ }).click()
  await page.getByTestId('subtasks-view-board').click()
  await expect(page.getByTestId('sub-board-tab-view')).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.screenshot({ path: artifactPath('15-sub-board-tab-from-todo-page.png') })
  await context.close()
})

test('View as board on the phone (390x844) opens a todo-board tab, never a dialog', async ({ browser }) => {
  const PHONE = { width: 390, height: 844 }
  const context = await browser.newContext({
    viewport: PHONE, screen: PHONE, isMobile: true, hasTouch: true,
    extraHTTPHeaders: { authorization: `Bearer ${gatewayToken()}` },
  })
  await context.addInitScript(() => localStorage.setItem('hundredfold-onboarded', 'true'))
  const page = await context.newPage()
  await page.goto('/', { waitUntil: 'networkidle' })
  const parent = await post(page, '/api/work-items', { title: 'Phone sub-board parent' })
  const id = parent.workItem.id as string
  for (const title of ['Phone child one', 'Phone child two']) await post(page, '/api/work-items', { title, parentId: id })

  await page.goto(`/todos/${id}`, { waitUntil: 'networkidle' })
  await page.getByRole('tab', { name: /Sub-Todos/ }).click()
  await page.getByTestId('subtasks-view-board').click()

  const view = page.getByTestId('sub-board-tab-view')
  await expect(view).toBeVisible()
  await expect(view.locator('[data-board-card]', { hasText: 'Phone child one' })).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  const tabs = await page.evaluate((key) => JSON.stringify(JSON.parse(localStorage.getItem(key) ?? 'null')), LAYOUT_KEY)
  expect(tabs).toContain(`todo-board:${id}`)
  await page.screenshot({ path: artifactPath('16-sub-board-tab-phone-390.png') })
  await context.close()
})
