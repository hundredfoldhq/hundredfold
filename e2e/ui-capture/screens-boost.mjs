// Settings > Engines with the temporary account boost: the control on each Claude account, its end-time form, and the banner of a
// boost that is on. The gateway's answers are written into the page on their way to it (the boost and the accounts' headroom, and a
// declared `spare` account in the config), so the screens do not depend on which logins the capturing host has.
const HOUR = 3_600_000

/** @param {{ boost?: Record<string, any> | null }} state */
function serve({ boost = null } = {}) {
  /** @param {any} page */
  return async (page) => {
    await page.route('**/api/config', async (route) => {
      if (route.request().method() !== 'GET') return route.continue()
      const response = await route.fetch()
      const body = await response.json()
      const config = body.config ?? body
      config.engines = { ...config.engines, claude: { ...config.engines?.claude, accounts: { spare: { configDir: '/srv/example/.claude-spare' } } } }
      return route.fulfill({ response, json: body.config ? { ...body, config } : config })
    })
    await page.route('**/api/engine-limits/boost', async (route) => {
      if (route.request().method() !== 'GET') return route.continue()
      const resetsAt = new Date(Date.now() + 5 * HOUR).toISOString()
      return route.fulfill({
        json: {
          boost: boost && { startedAt: new Date().toISOString(), endsAt: resetsAt, endsAtSource: 'reset', window: '7d', status: 'on', ...boost },
          accounts: [
            { account: 'claude', label: 'claude', state: 'fresh', headroomPercent: 22, window: '7d', usedPercent: 78, resetsAt: new Date(Date.now() + 52 * HOUR).toISOString() },
            { account: 'claude:5a1b9c2d', label: 'spare', state: 'fresh', headroomPercent: 64, window: '7d', usedPercent: 36, resetsAt },
          ],
        },
      })
    })
  }
}

/** @param {any} page */
async function showCards(page) {
  await page.locator('[data-engine-card="claude"]').scrollIntoViewIfNeeded()
  await page.waitForTimeout(900)
}

/** @param {any} page */
async function openForm(page) {
  await showCards(page)
  await page.getByRole('button', { name: 'Boost spare' }).click()
  await page.locator('[data-account-boost-form]').waitFor()
  await page.locator('[data-account-card="spare"]').scrollIntoViewIfNeeded()
  await page.waitForTimeout(400)
}

export const BOOST_SCREENS = [
  {
    name: 'settings-engines-boost',
    title: 'Settings, Engines: the boost control on each Claude account',
    url: () => '/settings/engines',
    // The account's own card, which a build from before the boost draws too, so the same screen serves as the "before".
    readyLocator: (/** @type {any} */ page) => page.locator('[data-account-card="spare"]'),
    setup: serve(),
    serviceWorkers: 'block',
    prepare: showCards,
  },
  {
    name: 'settings-engines-boost-form',
    title: 'Settings, Engines: choosing when a boost ends',
    url: () => '/settings/engines',
    readyLocator: (/** @type {any} */ page) => page.locator('[data-account-boost="claude:5a1b9c2d"]'),
    setup: serve(),
    serviceWorkers: 'block',
    prepare: openForm,
  },
  {
    name: 'settings-engines-boost-on',
    title: 'Settings, Engines: a boost that is on',
    url: () => '/settings/engines',
    readyLocator: (/** @type {any} */ page) => page.locator('[data-account-boost-banner]'),
    setup: serve({ boost: { account: 'claude:5a1b9c2d', label: 'spare' } }),
    serviceWorkers: 'block',
    prepare: async (/** @type {any} */ page) => {
      await page.locator('[data-account-boost-banner]').scrollIntoViewIfNeeded()
      await page.waitForTimeout(400)
    },
  },
  {
    name: 'settings-engines-boost-paused',
    title: 'Settings, Engines: a boost whose account is at its limit',
    url: () => '/settings/engines',
    readyLocator: (/** @type {any} */ page) => page.locator('[data-account-boost-banner="paused"]'),
    setup: serve({ boost: { account: 'claude:5a1b9c2d', label: 'spare', status: 'paused', pausedBecause: 'limit' } }),
    serviceWorkers: 'block',
    prepare: async (/** @type {any} */ page) => {
      await page.locator('[data-account-boost-banner]').scrollIntoViewIfNeeded()
      await page.waitForTimeout(400)
    },
  },
]
