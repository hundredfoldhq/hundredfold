// The settings-family routes: settings (top and a lower section), apps, skills, cron, logs, limits,
// auto-dispatch, notes and more. They sit in their own file so screens.mjs stays small;
// it spreads them into SCREENS. Skills, cron and notes read the fixtures in seed-pages.mjs.

// A sidebar's note, or the phone list's, by its title: a button before notes had tabs, a link since.
const noteRow = (page, title) => page.getByText(title, { exact: true }).locator('visible=true').first()

// The note itself is drawn, not only named: its title is on its file, or in the editor's field on a build before the
// file view. (The list shows names too.)
const noteDrawn = (page, title) => page.waitForFunction((wanted) => [...document.querySelectorAll('[data-note-file] h1')].some((heading) => heading.textContent === wanted)
  || [...document.querySelectorAll('input[aria-label="Note title"]')].some((field) => 'value' in field && field.value === wanted), title)

/** Opens agents' shelf and these folders of it. A build without shelves has no such buttons. */
const unfold = async (scope, ...folders) => {
  // Agents' notes come after the list is first drawn. A build without shelves shows a note's name at once.
  await scope.getByText(/^(Agents’ notes|Weekly sync|Product brief)$/).locator('visible=true').first().waitFor()
  for (const name of [/^Agents’ notes/, ...folders]) {
    const fold = scope.getByRole('button', { name, exact: typeof name === 'string' }).locator('visible=true').first()
    if (await fold.count() && await fold.getAttribute('aria-expanded') === 'false') await fold.click()
  }
}

const made = (hoursAgo) => new Date(Date.now() - hoursAgo * 3_600_000).toISOString()
/** Made-up notes of people's, answered in place of `GET /api/human-notes`, which the gateway does not have yet. */
const PEOPLES_NOTES = [
  { id: 'sample1', title: 'Release plan', folder: 'Work', updatedAt: made(1), preview: 'Agree what is in, then check the upgrade from the last version.', hasCanvas: true, role: 'owner' },
  { id: 'sample2', title: 'Weekend trip', folder: 'Home', updatedAt: made(20), preview: 'Trains leave on the hour. Pack the small tent.', hasCanvas: false, role: 'owner' },
  { id: 'sample3', title: 'Reading list', folder: '', updatedAt: made(50), preview: 'Things to come back to when there is a quiet hour.', hasCanvas: false, role: 'owner', locked: true, closedToAgents: true },
  { id: 'sample4', title: 'Launch budget', folder: '', updatedAt: made(5), preview: 'What we can spend on the launch, and what has gone already.', hasCanvas: false, role: 'viewer', owner: { id: 'u1', name: 'Ada Fox' } },
  { id: 'sample5', title: 'Office move', folder: '', updatedAt: made(80), preview: 'Dates, boxes, and who has the keys.', hasCanvas: false, role: 'editor', owner: { id: 'u2', name: 'Sam Lee' } },
]
const standInNotes = (page) => page.route('**/api/human-notes', (route) => route.fulfill({ json: { notes: PEOPLES_NOTES } }))

/** The list and the overview under one filter. A build without the filter is left as it opened. */
const pickFilter = (name) => async (page) => {
  const radio = page.getByRole('radio', { name, exact: true }).locator('visible=true').first()
  if (await radio.count()) await radio.click()
  await page.mouse.move(700, 600)
  await page.waitForTimeout(400)
}
const notesScreen = (name, title, more = {}) => ({ name, title, url: () => '/notes/all', ready: 'Product brief', serviceWorkers: 'block', setup: standInNotes, ...more })

/** A note kept, another previewed beside the chat, and a third dragged to a pane of its own: the sidebar's icons and the
 *  tabs' in one picture. A build without note tabs opens each in its Notes tab, and takes no drag. */
const openNoteTabs = async (page) => {
  await page.locator('nav[aria-label="Primary"]').getByRole('button', { name: 'Notes', exact: true }).click()
  const sidebar = page.getByRole('complementary', { name: 'Notes' })
  await unfold(sidebar, 'meetings', 'product', 'research')
  await sidebar.getByText('Weekly sync', { exact: true }).click()
  await noteDrawn(page, 'Weekly sync')
  const tab = page.locator('[data-pane-tab-id^="note:"]')
  if (await tab.count()) await tab.first().dblclick()
  await sidebar.getByText('Product brief', { exact: true }).click()
  await noteDrawn(page, 'Product brief')
  if (await tab.count()) {
    const row = await sidebar.getByText('Interview notes', { exact: true }).boundingBox()
    await page.mouse.move(row.x + 10, row.y + 5)
    await page.mouse.down()
    await page.mouse.move(row.x + 40, row.y + 30, { steps: 4 })
    await page.mouse.move(1390, 400, { steps: 12 })
    await page.mouse.move(1391, 401, { steps: 2 })
    await page.mouse.up()
    await noteDrawn(page, 'Interview notes')
  }
  await page.mouse.move(700, 600)
  await page.waitForTimeout(600)
}

/** Two notes opened one after the other on a phone, kept by nothing: the row of tabs over the second. */
const openPhoneNote = async (page) => {
  await unfold(page, 'meetings', 'product')
  await noteRow(page, 'Weekly sync').click()
  await page.getByRole('button', { name: /^Back to (All )?Notes$/ }).click()
  await noteRow(page, 'Product brief').click()
  await noteDrawn(page, 'Product brief')
  await page.waitForTimeout(600)
}

// A heading brought to the top of the scroll area, for a section below the fold.
const scrollTo = (text) => async (page) => {
  await page.getByText(text, { exact: true }).locator('visible=true').first().evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await page.waitForTimeout(500)
}

export const PAGE_SCREENS = [
  {
    name: 'settings-engines',
    title: 'Settings, engines and sessions',
    url: () => '/settings',
    ready: 'Appearance',
    prepare: scrollTo('Sessions'),
  },
  {
    name: 'settings-connectors',
    title: 'Settings, connectors',
    url: () => '/settings',
    ready: 'Appearance',
    prepare: scrollTo('Connectors'),
  },
  {
    name: 'settings-apps',
    title: 'App settings',
    url: () => '/settings/apps',
    ready: 'Apps',
  },
  {
    name: 'skills',
    title: 'Skills',
    url: () => '/skills',
    ready: 'release-notes',
  },
  {
    name: 'skill-detail',
    title: 'Skill detail',
    url: () => '/skills/release-notes',
    ready: 'Group the changes by area',
  },
  {
    name: 'cron',
    title: 'Cron jobs',
    url: () => '/cron',
    ready: 'Daily digest',
  },
  {
    // The calendar is on and three repeating Todos start an employee: a set time, a day's start, and a paused one.
    name: 'cron-series',
    title: 'Cron jobs, with the repeating Todos that start an agent',
    calendar: true,
    url: () => '/cron',
    ready: 'Repeating Todos that start an agent',
    prepare: async (page) => {
      await page.waitForTimeout(500)
    },
  },
  {
    name: 'cron-detail',
    title: 'Cron job detail',
    url: () => '/cron/daily-digest',
    ready: 'Daily digest',
    prepare: async (page) => {
      await page.waitForTimeout(800)
    },
  },
  {
    name: 'logs',
    title: 'Logs',
    url: () => '/logs',
    ready: 'Activity Console',
    // The gateway's own startup lines name the sandbox's paths; the cron lines do not.
    prepare: async (page) => {
      await page.getByPlaceholder(/^Search logs/).fill('cron')
      await page.waitForTimeout(500)
    },
  },
  {
    name: 'limits',
    title: 'Engines',
    url: () => '/limits',
    ready: 'Engine usage windows and quotas',
  },
  {
    name: 'auto-dispatch',
    title: 'Auto-dispatch',
    url: () => '/auto-dispatch',
    ready: 'The board walk',
    // The rules line names a path inside the sandbox.
    prepare: async (page) => {
      await page.evaluate(() => {
        for (const code of document.querySelectorAll('code')) code.textContent = 'board-walk.md'
      })
    },
  },
  {
    name: 'hooks',
    title: 'Hooks',
    url: () => '/hooks',
    ready: 'review-merge',
  },
  // The overview beside the sidebar's list; on a phone, the list.
  notesScreen('notes', 'Notes: the list and the overview', { ready: 'Release plan|Product brief', readyLocator: (page) => page.getByText(/Release plan|Product brief/).locator('visible=true').first() }),
  notesScreen('notes-mine', 'Notes: my own alone', { prepare: pickFilter('Mine'), readyLocator: (page) => page.getByText('Release plan').locator('visible=true').first() }),
  notesScreen('notes-shared', 'Notes: shared with me alone', { prepare: pickFilter('Shared'), readyLocator: (page) => page.getByText('Launch budget').locator('visible=true').first() }),
  notesScreen('notes-agents', 'Notes: agents’ notes alone', { prepare: pickFilter('Agents'), readyLocator: (page) => page.getByRole('radio', { name: 'Agents' }).or(page.getByText('Product brief')).locator('visible=true').first() }),
  {
    name: 'notes-editor',
    title: 'Note editor',
    url: () => '/notes/all/n/product/brief',
    ready: 'A short note on what the next release is for',
    serviceWorkers: 'block',
    setup: standInNotes,
  },
  {
    name: 'notes-tabs',
    title: 'Notes beside a chat, in tabs',
    url: (f) => `/?session=${f.chatSession}`,
    ready: 'Add a step for the changelog',
    viewports: ['desktop'],
    serviceWorkers: 'block',
    setup: standInNotes,
    prepare: openNoteTabs,
  },
  {
    name: 'notes-phone-tabs',
    title: 'Phone: a note with the row of tabs',
    url: () => '/notes/all',
    // The list: with shelves the note itself is inside the folded agents' notes until they are opened.
    ready: 'Agents’ notes|Product brief',
    readyLocator: (page) => page.getByText(/^(Agents’ notes|Product brief)$/).locator('visible=true').first(),
    viewports: ['narrow'],
    prepare: openPhoneNote,
  },
  {
    name: 'more',
    title: 'More',
    url: () => '/more',
    ready: 'More',
  },
]

