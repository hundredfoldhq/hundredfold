// The admin and settings screens a restyle of them photographs, beside the ones screens-pages.mjs and
// screens-org.mjs already list: every Settings section, the member views, the invite and reset pages and
// the live log widget. They sit in their own file so screens.mjs stays small; it spreads them into SCREENS.

const SETTINGS_SECTIONS = [
  'appearance', 'branding', 'pairing', 'people', 'shortcuts', 'gateway', 'engines', 'sessions', 'connectors', 'cron', 'logging', 'voice', 'calendar', 'reset',
]

// One Settings section by its address (Apps is screens-pages.mjs's settings-apps). It is ready when its pane is.
const settingsSection = (id) => ({
  name: `settings-section-${id}`,
  title: `Settings, ${id}`,
  url: () => `/settings/${id}`,
  // On a phone the list under the pushed section holds a section pane too, out of sight.
  readyLocator: (page) => page.locator(`[data-settings-section="${id}"]`).locator('visible=true').first(),
  prepare: async (page) => { await page.waitForTimeout(600) },
})

// A board member signed in on one browser: the gateway reports them, and answers their boards.
const MEMBER = { kind: 'member', user: { id: 'member-1', email: 'member@example.com', displayName: 'Sample Member' }, boards: [{ department: 'design', role: 'editor' }, { department: 'research', role: 'viewer' }] }
export const asMember = async (page) => {
  await page.route('**/api/auth/state', (route) => route.fulfill({
    json: { authRequired: true, authenticated: false, canBootstrapLocal: false, networkExposed: true, accountsEnabled: true, hasAccounts: true, principal: MEMBER },
  }))
  await page.route('**/api/member/boards', (route) => route.fulfill({
    json: { boards: [{ department: 'design', role: 'editor', displayName: 'Design' }, { department: 'research', role: 'viewer', displayName: 'Research' }] },
  }))
}

// The invite and reset pages read their token from the fragment and ask the gateway what it is for.
const signedOut = async (page) => {
  await page.route('**/api/auth/state', (route) => route.fulfill({
    json: { authRequired: true, authenticated: false, canBootstrapLocal: false, networkExposed: true, accountsEnabled: true, hasAccounts: true, principal: null },
  }))
}

export const ADMIN_SCREENS = [
  ...SETTINGS_SECTIONS.map(settingsSection),
  {
    name: 'member-home',
    title: 'Member, their boards',
    url: () => '/',
    ready: 'Your boards',
    setup: asMember,
    // The service worker would answer the routed requests itself (capture.mjs).
    serviceWorkers: 'block',
  },
  {
    name: 'member-not-shared',
    title: 'Member, a board not shared with them',
    url: () => '/todos/b/finance',
    ready: "This board isn't shared with you",
    setup: asMember,
    // The service worker would answer the routed requests itself (capture.mjs).
    serviceWorkers: 'block',
  },
  {
    // A Todo's sub-board as a full page of a board member's app, which has no tabs to hold it (/todos/<id>/board).
    name: 'member-sub-board',
    title: 'Member, a Todo\'s sub-board page',
    url: (f) => `/todos/${f.todos[0]}/board`,
    ready: 'Cut the release candidate',
    setup: async (page) => {
      await asMember(page)
      // A member reads a Todo, its tree and its board's list from their own routes; the sandbox answers each from the
      // operator's, with the fixture Todos on the member's Design board, so the page has them to draw.
      const asOperator = (from, to, place) => async (route) => {
        const response = await route.fetch({ url: route.request().url().replace(from, to) })
        await route.fulfill(place ? { response, json: place(await response.json()) } : { response })
      }
      const onDesign = (todo) => (todo ? { ...todo, department: 'design' } : todo)
      await page.route('**/api/member/todos/*', asOperator('/api/member/todos/', '/api/work-items/', (body) => ({ ...body, workItem: onDesign(body.workItem) })))
      await page.route('**/api/member/todos/*/tree*', asOperator('/api/member/todos/', '/api/work-items/', (body) => ({
        ...body,
        tree: { ...body.tree, root: onDesign(body.tree.root) },
      })))
      await page.route('**/api/member/boards/*/todos*', asOperator(/\/api\/member\/boards\/[^/]+\/todos/, '/api/work-items'))
    },
    // The service worker would answer the routed requests itself (capture.mjs).
    serviceWorkers: 'block',
  },
  {
    name: 'invite',
    title: 'Invite link',
    url: () => '/invite#token=sample-invite',
    ready: "You're invited to Design",
    serviceWorkers: 'block',
    setup: async (page) => {
      await signedOut(page)
      await page.route('**/api/auth/invites/inspect', (route) => route.fulfill({
        json: { email: 'new.person@example.com', boardName: 'Design', role: 'editor', instanceRole: null, invitedBy: 'Sample Operator' },
      }))
    },
  },
  {
    name: 'reset',
    title: 'Password reset link',
    url: () => '/reset#token=sample-reset',
    ready: 'Choose a new password',
    serviceWorkers: 'block',
    setup: async (page) => {
      await signedOut(page)
      await page.route('**/api/auth/resets/inspect', (route) => route.fulfill({ json: { email: 'member@example.com', displayName: 'Sample Member' } }))
    },
  },
  {
    // The live log panel, opened the way the Logs page's button opens it.
    name: 'live-stream',
    title: 'Live log stream',
    url: () => '/limits',
    ready: 'Engine usage windows and quotas',
    prepare: async (page) => {
      await page.waitForTimeout(1500)
      await page.evaluate(() => window.dispatchEvent(new Event('open-live-stream')))
      await page.waitForTimeout(800)
    },
  },
]
