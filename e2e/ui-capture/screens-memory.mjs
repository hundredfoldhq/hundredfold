// The Memory page. A sandbox has no search server and no sign-in, so the gateway's answers are written here and given in
// the browser (specs/017-memory-stores/contracts/memory-api.md). Every entry is invented.
const DAY = 86_400_000
const ago = (days) => new Date(Date.now() - days * DAY).toISOString()
const person = (name) => ({ kind: 'person', id: name.toLowerCase(), name })
const agent = (name) => ({ kind: 'employee', id: name.toLowerCase(), name })

const STORES = [
  { id: 'company', name: 'Company', kind: 'company', private: false, entries: 48, archived: 3, role: 'operator', closed: false },
  { id: 'platform', name: 'Platform', kind: 'board', private: false, entries: 126, archived: 12, role: 'operator', closed: false },
  { id: 'support', name: 'Support', kind: 'board', private: false, entries: 64, archived: 0, role: 'operator', closed: false },
  { id: 'personal', name: 'Personal', kind: 'personal', private: true, entries: 17, archived: 1, role: 'owner', closed: false },
  { id: 'events', name: 'Events', kind: 'board', private: false, entries: 6, archived: 0, role: 'operator', closed: true },
]
const nameOf = (id) => STORES.find((store) => store.id === id)
const entry = (id, store, text, extra = {}) => ({
  id, store, storeName: nameOf(store).name, private: nameOf(store).private, text, kind: 'fact', writer: agent('Reviewer'), sessionId: null, sessionTitle: null,
  todoId: null, project: null, deposited: false, createdAt: ago(20), updatedAt: ago(4), version: 1, strength: 0.8, recallCount: 6, lastUsedAt: ago(1),
  pinned: false, archivedAt: null, archivedReason: null, movedFrom: null, indexed: true, ...extra,
})
const ENTRIES = [
  entry('export', 'platform', 'The nightly export times out above 40,000 rows unless they are streamed in pages of 500.', { strength: 0.96, pinned: true, project: { ref: 'exports', name: 'Exports' } }),
  entry('tone', 'company', 'Release notes start with what changed for the reader, then what to do about it.', { writer: person('Alex'), strength: 0.7 }),
  entry('log', 'support', 'Moved the help macros to the new template. Two still use the old greeting.', { kind: 'log', strength: 0.35, recallCount: 0, lastUsedAt: null }),
  entry('walk', 'personal', 'Mornings are best kept free before ten.', { writer: person('Alex') }),
  entry('long', 'platform', 'The print stylesheet needs its own page margins: on Letter paper the footer covers the last table row, and on A4 it does not. Check both sizes before a release, in the two browsers the checklist names.', { strength: 0.52, todoId: 'SAN-1' }),
]
const line = (id, action, extra = {}) => ({ id, at: ago(2), action, entryId: 'export', store: 'platform', target: null, actor: agent('Reviewer'), sessionId: null, todoId: null, rule: null, detail: null, ...extra })
const LINES = [
  line('a1', 'write', { at: ago(20) }),
  line('a2', 'edit', { at: ago(9), actor: person('Alex'), detail: { before: 'The nightly export times out above 30,000 rows.', after: 'The nightly export times out above 40,000 rows unless they are streamed in pages of 500.' } }),
  line('a3', 'pin', { actor: person('Alex') }),
]
const ACTIVITY = [...LINES, line('b1', 'move', { entryId: 'tone', store: 'company', target: 'support', actor: person('Alex') }), line('b2', 'refused', { entryId: null, store: null, target: 'personal', rule: 'store_private' }), line('b3', 'archive', { entryId: 'log', store: 'support' })]
const CAN = { edit: true, move: true, archive: true, restore: true, pin: true, delete: true }

function listed(url, entries) {
  const state = url.searchParams.get('state')
  const rows = state === 'pinned' ? entries.filter((each) => each.pinned)
    : state === 'archived' ? entries.slice(1, 3).map(archived)
      : entries
  return { entries: rows, nextCursor: null, total: rows.length, degraded: false }
}

const archived = (each) => ({ ...each, archivedAt: ago(3), archivedReason: 'faded' })
/** The entry a path names. The one the archive's screens open is archived, which is what lets it be deleted. */
function asked(path) {
  const found = ENTRIES.find((each) => path === `entries/${each.id}`)
  return found?.id === 'tone' ? archived(found) : found
}

/** Answers the page's reads. `entries` empties the list; `down` says the search server cannot be reached. */
const memory = ({ entries = ENTRIES, down = false } = {}) => async (page) => {
  await page.route('**/api/features', async (route) => {
    // A page that closes while this is on its way ends the request, which is no fault of the screen.
    const response = await route.fetch().catch(() => null)
    if (response) await route.fulfill({ response, json: { ...(await response.json()), memoryEnabled: true } })
  })
  await page.route(/\/api\/memory\//, (route) => {
    const url = new URL(route.request().url())
    const path = url.pathname.replace(/^.*\/api\/memory\//, '')
    if (path === 'stores') return route.fulfill({ json: { stores: entries.length ? STORES : STORES.map((store) => ({ ...store, entries: 0, archived: 0 })) } })
    if (path === 'status') return route.fulfill({ json: { enabled: true, backend: { type: 'mem0', state: down ? 'down' : 'ok', error: down ? 'The search server did not answer.' : null }, pendingJobs: 0, oldestPendingAt: null } })
    if (path === 'activity') return route.fulfill({ json: { activity: ACTIVITY, nextCursor: null } })
    if (path === 'entries') return route.fulfill({ json: { ...listed(url, entries), degraded: down } })
    const found = asked(path)
    return found ? route.fulfill({ json: { entry: found, history: LINES, can: CAN } }) : route.fulfill({ status: 404, json: { error: 'No such entry' } })
  })
}

const screen = (name, title, query, ready, extra = {}) => ({ name: `memory-${name}`, title, url: () => `/memory${query}`, ready, setup: memory(), serviceWorkers: 'block', ...extra })
const press = (name) => async (page) => {
  await page.getByRole('button', { name }).locator('visible=true').first().click()
  await page.waitForTimeout(600)
}

export const MEMORY_SCREENS = [
  screen('list', 'Memory: entries', '', 'The nightly export'),
  screen('entry', 'Memory: an entry and its history', '?entry=export', 'The nightly export'),
  screen('edit', 'Memory: an entry being edited', '?entry=export', 'The nightly export', { prepare: press(/^Edit/) }),
  screen('delete', 'Memory: deleting an entry', '?tab=archive&entry=tone', 'Release notes start', { prepare: press(/^Delete/) }),
  screen('add', 'Memory: a new entry', '?add=1', 'New entry'),
  screen('archive', 'Memory: the archive', '?tab=archive', 'Release notes start'),
  screen('activity', 'Memory: activity', '?tab=activity', 'pinned'),
  screen('empty', 'Memory: nothing yet', '', /no entries|nothing/i, { setup: memory({ entries: [] }) }),
  screen('down', 'Memory: the search server is down', '?q=export', 'The nightly export', { setup: memory({ down: true }) }),
]
