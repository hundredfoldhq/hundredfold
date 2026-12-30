// Banners and inline messages: the states a sandbox does not reach by itself, answered in the browser.
import { asMember } from './screens-admin.mjs'

const BLOCK_SW = { serviceWorkers: 'block' }

const refuse = (pattern, method, status, json) => async (page) => {
  await page.route(pattern, (route) => (route.request().method() === method ? route.fulfill({ status, json }) : route.fallback()))
}

const AT = new Date(Date.now() - 180_000).toISOString()

/** A member's chat in one of the states it says in a line of its own. */
const memberChat = (name, title, over, ready) => ({
  name,
  title,
  url: () => '/employees/chat-week',
  ready,
  setup: async (page) => {
    await asMember(page)
    await page.route('**/api/member/chats/chat-week*', (route) => (route.request().method() === 'GET' ? route.fulfill({
      json: {
        chat: {
          id: 'chat-week', employee: 'sams-planner', employeeName: "Sam's planner", engine: 'claude', model: 'sonnet', createdAt: AT, title: 'Plan my week',
          status: 'idle', lastActivity: AT, archived: false, stopped: null, closed: false, kind: 'chat', ...over,
        },
        messages: [{ id: 'm1', role: 'user', content: 'What is on this week?', timestamp: Date.now() - 60_000 }],
        hasOlder: false,
      },
    }) : route.fallback()))
  },
  ...BLOCK_SW,
})

export const MESSAGE_SCREENS = [
  {
    name: 'msg-config-conflict',
    title: 'Settings, the config file changed under the page',
    url: () => '/settings/logging',
    ready: 'Logging',
    setup: refuse('**/api/config', 'PUT', 409, { code: 'CONFIG_CONFLICT', error: 'config.yaml changed on disk since this page read it.' }),
    prepare: async (page) => {
      await page.getByText('File Logging').locator('visible=true').first().waitFor()
      await page.getByRole('switch', { name: 'Log to stdout' }).evaluate((element) => element.click())
      const banner = page.locator('[data-config-conflict]')
      await banner.waitFor({ timeout: 10_000 })
      await banner.scrollIntoViewIfNeeded()
    },
    ...BLOCK_SW,
  },
  {
    name: 'msg-settings-error',
    title: 'Settings, the config could not be read',
    url: () => '/settings/logging',
    ready: 'Failed to load config',
    setup: refuse('**/api/config', 'GET', 500, { error: 'config.yaml could not be parsed' }),
    prepare: async (page) => { await page.getByText('Failed to load config').scrollIntoViewIfNeeded() },
    ...BLOCK_SW,
  },
  {
    name: 'msg-sign-in-error',
    title: 'Sign-in, a code that is refused',
    url: () => '/',
    ready: 'Pair This Browser',
    setup: async (page) => {
      await page.route('**/api/auth/state', (route) => route.fulfill({
        json: { authRequired: true, authenticated: false, canBootstrapLocal: false, networkExposed: false },
      }))
      await refuse('**/api/auth/pair', 'POST', 401, { error: 'That code is wrong or has expired.' })(page)
    },
    prepare: async (page) => {
      await page.locator('main input').first().fill('ABCD-EFGH-JKLM')
      await page.locator('main button[type="submit"]').first().click()
      const alert = page.getByRole('alert').first()
      await alert.waitFor({ timeout: 10_000 })
      await alert.scrollIntoViewIfNeeded()
    },
    ...BLOCK_SW,
  },
  {
    name: 'msg-todo-dialog-error',
    title: 'New Todo dialog, a save that is refused',
    url: () => '/todos',
    ready: 'Tidy the settings layout',
    setup: refuse('**/api/work-items', 'POST', 500, { error: 'The Todo could not be saved.' }),
    prepare: async (page) => {
      await page.locator('[data-testid="todo-new"], [data-testid="todo-new-fab"]').locator('visible=true').first().click()
      await page.getByTestId('todo-new-title').fill('Write the release notes')
      await page.getByTestId('todo-new-title').press('Control+Enter')
      await page.getByText(/could not be saved|Failed to create/).first().waitFor({ timeout: 10_000 })
    },
    ...BLOCK_SW,
  },
  memberChat('msg-member-stopped', 'Member chat, stopped by an owner', { stopped: { by: 'owner', reason: 'turned-off', at: AT } }, 'What is on this week?'),
  memberChat('msg-member-closed', 'Member chat, closed', { closed: true, status: 'interrupted' }, 'This chat is closed'),
  memberChat('msg-member-archived', 'Member chat, archived, with a failure', { archived: true, error: 'The engine stopped before it could answer.' }, 'This chat is archived'),
  {
    name: 'msg-calendar-refusal',
    title: 'Calendar off for this person, turning it on is refused',
    calendar: true,
    url: () => '/calendar',
    ready: 'Turn on calendar',
    setup: async (page) => {
      await page.route(/\/api\/calendar\/settings(\?.*)?$/, async (route) => {
        if (route.request().method() === 'PATCH') return route.fulfill({ status: 409, json: { error: 'Only the owner of this calendar can turn it on.' } })
        const response = await route.fetch()
        await route.fulfill({ response, json: { ...(await response.json()), enabled: false } })
      })
    },
    prepare: async (page) => {
      await page.getByRole('button', { name: 'Turn on calendar' }).locator('visible=true').first().click()
      await page.getByRole('alert').first().waitFor({ timeout: 10_000 })
    },
    ...BLOCK_SW,
  },
  {
    name: 'msg-cron-error',
    title: 'Cron jobs that could not be loaded',
    url: () => '/cron',
    ready: 'The schedule could not be read',
    setup: refuse('**/api/cron', 'GET', 500, { error: 'The schedule could not be read' }),
    ...BLOCK_SW,
  },
  {
    name: 'msg-skills-error',
    title: 'Skills that could not be loaded',
    url: () => '/skills',
    ready: 'The skills folder could not be read',
    setup: refuse('**/api/skills', 'GET', 500, { error: 'The skills folder could not be read' }),
    ...BLOCK_SW,
  },
]
