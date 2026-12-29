// The messages that come and go: what a copy, a refused write, a connector reload and a custom app say. The presses
// are the same on a build from before the shared stack took them all, so each has a before. The board's own move
// with Undo is `board-done-message` (screens-todos.mjs).
import { openChatMenu } from './chat-menu.mjs'

const said = async (page, text) => {
  await page.getByText(text).locator('visible=true').first().waitFor({ timeout: 10_000 })
  await page.waitForTimeout(500)
}

const answer = (status, json) => (route) => route.fulfill({ status, json })

/** Hands the page one frame from a custom app's server half, beside whatever the gateway sends. */
async function withAppNotice(page) {
  await page.routeWebSocket(/\/ws(\?|$)/, (socket) => {
    socket.connectToServer()
    page.sayAsApp = () => socket.send(JSON.stringify({ event: 'app:notice', payload: { appId: 'timer', message: 'Kitchen timer: the oven timer is done', level: 'info' } }))
  })
}

export const NOTICE_SCREENS = [
  {
    name: 'chat-copy',
    title: 'Chat, the session ID copied',
    url: (f) => `/?session=${f.chatSession}`,
    ready: 'Add a step for the changelog',
    prepare: async (page) => {
      await openChatMenu(page)
      await page.getByRole('menuitem', { name: /copy session id/i }).click()
      await said(page, /Copied/)
    },
  },
  {
    name: 'todo-refusal',
    title: 'Todo page, a refused change',
    url: (f) => `/todos/${f.todos[0]}`,
    ready: 'Draft the release checklist',
    serviceWorkers: 'block',
    setup: (page) => page.route('**/api/work-items/*/status', answer(409, { error: 'This Todo changed since you opened it. Reload it and try again.' })),
    prepare: async (page) => {
      const narrow = page.viewportSize().width < 700
      await page.getByTestId(narrow ? 'chip-status' : 'rail-status').click()
      await page.getByTestId('status-option-in_review').click()
      await said(page, /changed since you opened it/)
    },
  },
  {
    // Before the change this was the browser's own alert, which no screenshot can show.
    name: 'connector-reload',
    title: 'Settings, the result of reloading connectors',
    url: () => '/settings',
    ready: 'Appearance',
    serviceWorkers: 'block',
    setup: (page) => page.route('**/api/connectors/reload', answer(200, { stopped: ['slack'], started: ['slack'], errors: ['telegram: the bot token was refused'] })),
    prepare: async (page) => {
      // The section by its row, in the list a desktop shows beside the page and a phone shows first.
      await page.getByText('Connectors', { exact: true }).locator('visible=true').first().click()
      // The connector instances' own comes before the one that reloads the settings.
      const reload = page.getByRole('button', { name: 'Reload', exact: true }).first()
      await reload.scrollIntoViewIfNeeded()
      // A screen whose press missed the gateway would photograph nothing and still pass.
      const asked = page.waitForRequest('**/api/connectors/reload', { timeout: 10_000 })
      page.once('dialog', (dialog) => void dialog.dismiss())
      await reload.click()
      await asked
      await page.waitForTimeout(800)
    },
  },
  {
    name: 'app-and-dashboard-notices',
    title: "A custom app's notice beside one of the dashboard's",
    url: () => '/todos',
    ready: 'Draft the release checklist',
    serviceWorkers: 'block',
    setup: withAppNotice,
    prepare: async (page) => {
      await page.getByTestId('board-copy-link').locator('visible=true').first().click()
      await said(page, 'Link copied')
      page.sayAsApp()
      await said(page, /oven timer is done/)
    },
  },
]
