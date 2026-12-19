// A board member's own employees: their screens (the list, a chat, the limit) and the owner's page for them in People. Every
// request the gateway would answer from a member's employees is answered here with made-up people and Todos, since a sandbox
// runs no engine for them. The page itself, its boot and its routes are the real ones.
import { asMember } from './screens-admin.mjs'

const NOW = Date.now()
/** A day as the gateway writes it in its refusals (`formatDay`): "Fri 8 Jan". */
const DAY = (iso) => { const day = new Date(iso); return `${['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][day.getUTCDay()]} ${day.getUTCDate()} ${['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'][day.getUTCMonth()]}` }
/** What a member's chat, and an owner's page, are told once a month's allowance is used: `allowance-check.ts`, word for word. */
const LIMIT_WORDS = (iso) => `Your assistants have used this month's allowance, so nothing of theirs starts until ${DAY(iso)}. Only an owner can raise it.`
const OWNER_LIMIT_WORDS = (iso) => `They have used this month's allowance, so nothing of theirs starts until ${DAY(iso)}. Raise the limit to let them start sooner.`
const ago = (minutes) => new Date(NOW - minutes * 60_000).toISOString()

const PLANNER = { name: 'sams-planner', displayName: "Sam's planner", engine: 'claude', model: 'sonnet' }
const RESEARCHER = { name: 'sams-researcher', displayName: "Sam's researcher", engine: 'opencode', model: 'gpt-5.5' }

const chat = (id, over) => ({
  id, employee: PLANNER.name, employeeName: PLANNER.displayName, engine: 'claude', model: 'sonnet', createdAt: ago(600), title: null,
  status: 'idle', lastActivity: ago(30), archived: false, stopped: null, closed: false, kind: 'chat', ...over,
})

const CHATS = [
  chat('chat-week', { title: 'Plan my week', status: 'running', lastActivity: ago(1) }),
  chat('chat-trip', { title: 'Trip to the coast', employee: RESEARCHER.name, employeeName: RESEARCHER.displayName, engine: 'opencode', model: 'gpt-5.5', lastActivity: ago(190), stopped: { by: 'owner', reason: 'stopped', at: ago(190) } }),
  chat('chat-old', { title: 'Reading list', lastActivity: ago(60 * 30), stopped: { by: 'owner', reason: 'turned-off', at: ago(60 * 30) } }),
  chat('work-1', { kind: 'todo-work', todo: { id: 'DEMO-7', title: 'Book the dentist' }, lastActivity: ago(95) }),
  chat('work-2', { kind: 'todo-work', todo: { id: 'DEMO-9', title: null }, lastActivity: ago(60 * 5) }),
]

// What `GET /api/member/employees` says: their own employees with their words, whether they may make one and why not, and what they may pick from.
const OWN = (employee) => ({ ...employee, persona: `${employee.displayName} helps with ${employee.name === PLANNER.name ? 'planning the week and the dentist' : 'reading and reports'}.` })
const WHY = {
  none: { code: 'employees_not_allowed', message: 'Your owners have not allowed assistants for you yet. Ask one of them to turn them on.' },
  checking: { code: 'employees_being_checked', message: 'Assistants are not ready on this machine yet: the engines are still being checked. Try again later.' },
  full: { code: 'employees_at_limit', message: 'You have 10 employees, the most you can have. Remove one to add another.' },
}
const PICK = { engines: [{ engine: 'claude', models: ['sonnet', 'opus'] }, { engine: 'opencode', models: ['gpt-5.5'] }] }
const standing = (over = {}) => ({ employees: [OWN(PLANNER), OWN(RESEARCHER)], mayMakeEmployees: true, max: 10, choices: PICK, ...over })

const listing = (over = {}) => ({ chats: CHATS, hasMore: false, next: null, employees: [PLANNER, RESEARCHER], mayMakeEmployees: false, ...over })

const message = (id, role, content, extra = {}) => ({ id, role, content, timestamp: NOW - 60_000, ...extra })

const opened = (over = {}, messages) => ({
  chat: chat('chat-week', { title: 'Plan my week', ...over }),
  messages: messages ?? [
    message('m1', 'user', 'What is on this week, and where is there room for a long run?'),
    message('m2', 'assistant', 'You have three meetings, Tuesday to Thursday.\n\n- **Tuesday** 10:00 design review\n- **Wednesday** 14:00 supplier call\n- **Thursday** 09:30 planning\n\nFriday morning and Sunday are clear, so a long run fits on either.'),
    message('m3', 'user', 'Friday, then. Put it in.'),
  ],
  hasOlder: false,
})

const withEmployees = (body) => async (page) => {
  await page.route('**/api/member/employees', (route) => (route.request().method() === 'GET' ? route.fulfill({ json: body }) : route.fallback()))
}

/** The member's socket, as the screen that sends a frame down it holds it. */
const runningSockets = new WeakMap()

const member = async (page) => {
  await asMember(page)
  await withEmployees(standing({ makeRefusal: undefined }))(page)
  // Their own employees' chats, from the member routes (call C95).
  await page.route('**/api/member/chats?*', (route) => route.fulfill({ json: listing() }))
  await page.route('**/api/member/chats', (route) => route.fulfill({ json: listing() }))
}

const onlyChat = (body) => async (page) => {
  await asMember(page)
  await page.route('**/api/member/chats/chat-week*', (route) => (route.request().method() === 'GET' ? route.fulfill({ json: body }) : route.fallback()))
}

const SAM = { id: 'usr_sam', email: 'sam@example.com', displayName: 'Sam Member', initials: 'SM', instanceRole: 'member', status: 'active', boards: [{ department: 'design', role: 'collaborator' }], passwordSet: true, lastSeenAt: ago(12) }
const OLIVE = { id: 'usr_olive', email: 'olive@example.com', displayName: 'Olive Owner', initials: 'OO', instanceRole: 'owner', status: 'active', boards: [], passwordSet: true, lastSeenAt: ago(2) }

const CHOICES = { engines: ['claude', 'opencode'], models: ['claude-fable-5-2', 'claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5', 'gpt-5.5', 'gpt-5.4'], accounts: ['personal'] }
const MONTH = { hold: null, since: ago(60 * 24 * 12), startsAgain: new Date(NOW + 60 * 24 * 60_000 * 19).toISOString(), timeZone: 'UTC', costUsd: 0, runsCostUsd: 0, chatsCostUsd: 0, chats: 0, runs: 0, costUnknownTurns: 0 }
const ALLOWED = { limitUsd: 40, engines: ['claude', 'opencode'], models: ['claude-sonnet-5-5', 'gpt-5.5'], account: null, on: true, allowedAt: ago(60 * 24 * 12), turnedOffAt: null }
const USE = {
  person: 'user:usr_sam', since: MONTH.since, startsAgain: MONTH.startsAgain,
  employees: [
    { name: PLANNER.name, displayName: PLANNER.displayName, engine: 'claude', model: 'sonnet', removed: false, chats: 4, todoWork: 2, lastUsed: ago(1), running: true, costUsd: 18.4, holdFailures: 0 },
    { name: RESEARCHER.name, displayName: RESEARCHER.displayName, engine: 'opencode', model: 'gpt-5.5', removed: false, chats: 1, todoWork: 0, lastUsed: ago(190), running: false, costUsd: 9.35, holdFailures: 1 },
  ],
  chats: [
    { id: 'u1', kind: 'chat', employee: PLANNER.name, lastUsed: ago(1), createdAt: ago(600), running: true, archived: false, costUsd: 6.1, hold: null, stopped: null },
    { id: 'u2', kind: 'todo-work', employee: PLANNER.name, lastUsed: ago(95), createdAt: ago(200), running: false, archived: false, costUsd: 4.2, hold: null, stopped: null },
    { id: 'u3', kind: 'chat', employee: RESEARCHER.name, lastUsed: ago(190), createdAt: ago(400), running: false, archived: false, costUsd: 9.35, hold: null, stopped: { by: 'owner', reason: 'stopped', at: ago(190) } },
    { id: 'u4', kind: 'chat', employee: RESEARCHER.name, lastUsed: ago(60 * 30), createdAt: ago(60 * 31), running: false, archived: true, costUsd: 0, hold: { failed: true, reason: 'the tool list was not the one it was held to', at: ago(60 * 30) }, stopped: null },
  ],
}

const owner = (allowance, month, use) => async (page) => {
  // The sandbox has gateway auth off; People is for an instance that has accounts, so the state says it does.
  await page.route('**/api/auth/state', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...(await response.json()), accountsEnabled: true, hasAccounts: true } })
  })
  await page.route('**/api/people', (route) => route.fulfill({ json: { people: [OLIVE, SAM] } }))
  await page.route('**/api/people/invites', (route) => route.fulfill({ json: { invites: [] } }))
  await page.route('**/api/people/usr_sam/employee-allowance', (route) => route.fulfill({ json: { person: 'user:usr_sam', allowance, month, choices: CHOICES } }))
  await page.route('**/api/people/usr_sam/employee-chats', (route) => route.fulfill({ json: use }))
}

const openEmployees = async (page) => {
  await page.getByRole('button', { name: 'Employees of Sam Member' }).click()
  await page.locator('[data-testid="employees-usr_sam"]').waitFor()
  await page.waitForTimeout(500)
  await page.locator('[data-testid="employees-usr_sam"]').scrollIntoViewIfNeeded()
}

// The month's figure and what stops the next turn are at the top of the panel, above the form: the sheet is taken with them in view.
const openMonth = async (page) => {
  await openEmployees(page)
  await page.locator('[data-testid="allowance-month"]').evaluate((element) => element.scrollIntoView({ block: 'start' }))
  await page.waitForTimeout(300)
}

const PEOPLE = { serviceWorkers: 'block', url: () => '/settings/people', readyLocator: (page) => page.locator('[data-testid="people-section"]') }
const BLOCK_SW = { serviceWorkers: 'block' }

export const MEMBER_EMPLOYEE_SCREENS = [
  {
    name: 'member-employees-none', title: "Member, their employees before an owner has allowed any", url: () => '/employees', ready: 'An owner has to allow them first',
    setup: async (page) => {
      await asMember(page)
      await withEmployees(standing({ employees: [], mayMakeEmployees: false, choices: { engines: [] }, makeRefusal: WHY.none }))(page)
      await page.route('**/api/member/chats*', (route) => route.fulfill({ json: listing({ chats: [], employees: [] }) }))
    },
    ...BLOCK_SW,
  },
  { name: 'member-employees', title: 'Member, their employees, chats and Todo work', url: () => '/employees', ready: 'Plan my week', setup: member, ...BLOCK_SW },
  {
    name: 'member-employees-allowed-none', title: 'Member, allowed and with no employee yet: the button and the notice', url: () => '/employees', ready: 'You have no employees yet. Add one below.',
    setup: async (page) => {
      await asMember(page)
      await withEmployees(standing({ employees: [] }))(page)
      await page.route('**/api/member/chats*', (route) => route.fulfill({ json: listing({ chats: [], employees: [] }) }))
    },
    ...BLOCK_SW,
  },
  {
    name: 'member-employees-add', title: 'Member, the form to add an employee, with the machine notice', url: () => '/employees', ready: 'Plan my week', setup: member,
    prepare: async (page) => {
      await page.getByTestId('add-employee-button').click()
      await page.getByLabel('Name').fill('Scribe')
      await page.getByLabel('What it does').fill('Writes up my meetings and keeps the notes tidy.')
      await page.getByTestId('add-employee').scrollIntoViewIfNeeded()
    },
    ...BLOCK_SW,
  },
  {
    name: 'member-employees-add-refused', title: "Member, the form with the gateway's refusal under it", url: () => '/employees', ready: 'Plan my week',
    setup: async (page) => {
      await member(page)
      await page.route('**/api/member/employees', (route) => (route.request().method() === 'POST'
        ? route.fulfill({ status: 400, json: { error: 'claude / sonnet: that model is not one your owners have allowed' } }) : route.fallback()))
    },
    prepare: async (page) => {
      await page.getByTestId('add-employee-button').click()
      await page.getByLabel('Name').fill('Scribe')
      await page.getByLabel('What it does').fill('Writes up my meetings.')
      await page.getByRole('button', { name: 'Add', exact: true }).click()
      await page.getByTestId('own-employee-error').waitFor()
      await page.getByTestId('add-employee').scrollIntoViewIfNeeded()
    },
    ...BLOCK_SW,
  },
  {
    name: 'member-employees-change', title: 'Member, changing an employee', url: () => '/employees', ready: 'Plan my week', setup: member,
    prepare: async (page) => { await page.getByRole('button', { name: "Change Sam's planner" }).click(); await page.getByTestId('own-employee-form').scrollIntoViewIfNeeded() },
    ...BLOCK_SW,
  },
  {
    name: 'member-employees-remove', title: 'Member, asked before removing one: its chats are kept', url: () => '/employees', ready: 'Plan my week', setup: member,
    prepare: async (page) => { await page.getByRole('button', { name: "Remove Sam's planner" }).click(); await page.getByRole('group').first().scrollIntoViewIfNeeded() },
    ...BLOCK_SW,
  },
  {
    name: 'member-employees-off', title: 'Member, turned off by an owner: why they may not add one', url: () => '/employees', ready: 'Plan my week',
    setup: async (page) => {
      await member(page)
      await withEmployees(standing({ mayMakeEmployees: false, choices: { engines: [] }, makeRefusal: { code: 'employees_off', message: 'Your owners have turned your assistants off. Ask one of them to turn them on again.' } }))(page)
    },
    prepare: async (page) => { await page.getByTestId('add-employee-why').scrollIntoViewIfNeeded() },
    ...BLOCK_SW,
  },
  {
    name: 'member-employees-checking', title: 'Member, the engines are still being checked: why they may not add one', url: () => '/employees', ready: 'Plan my week',
    setup: async (page) => { await member(page); await withEmployees(standing({ mayMakeEmployees: false, makeRefusal: WHY.checking }))(page) },
    prepare: async (page) => { await page.getByTestId('add-employee-why').scrollIntoViewIfNeeded() },
    ...BLOCK_SW,
  },
  {
    name: 'member-employees-full', title: 'Member, at ten employees: why they may not add one', url: () => '/employees', ready: 'Plan my week',
    setup: async (page) => { await member(page); await withEmployees(standing({ mayMakeEmployees: false, makeRefusal: WHY.full }))(page) },
    prepare: async (page) => { await page.getByTestId('add-employee-why').scrollIntoViewIfNeeded() },
    ...BLOCK_SW,
  },
  {
    name: 'member-employee-chat', title: 'Member, a chat that an owner stopped', url: () => '/employees/chat-week', ready: 'Friday, then. Put it in.',
    setup: onlyChat(opened({ status: 'idle', stopped: { by: 'owner', reason: 'turned-off', at: ago(3) } })), ...BLOCK_SW,
  },
  {
    name: 'member-employee-chat-limit', title: 'Member, a message refused at the limit', url: () => '/employees/chat-week', ready: 'Friday, then. Put it in.',
    setup: async (page) => {
      await onlyChat(opened())(page)
      await page.route('**/api/member/chats/chat-week/message', (route) => route.fulfill({
        status: 409, json: { error: LIMIT_WORDS(MONTH.startsAgain), code: 'limit', status: 'not_delivered' },
      }))
    },
    prepare: async (page) => {
      await page.getByPlaceholder("Write to Sam's planner").fill('And Sunday as well?')
      await page.getByRole('button', { name: 'Send' }).click()
      await page.getByTestId('chat-refusal').waitFor()
    },
    ...BLOCK_SW,
  },
  {
    name: 'member-employee-chat-checking', title: 'Member, a chat that waits for the engine check', url: () => '/employees/chat-week', ready: 'is being checked',
    setup: onlyChat(opened({ status: 'idle' }, [
      message('m1', 'user', 'Good morning. What is on today?'),
      message('m2', 'assistant', 'This assistant is being checked and cannot answer yet. Try again in a few minutes.'),
    ])),
    ...BLOCK_SW,
  },
  {
    // A turn running in an open chat: the chat says it is working (Stop is offered), the question has no answer yet, and the employee's words
    // arrive as they are written, from the member's socket (`chat:delta`). The sandbox has no engine, so the one frame is sent by the screen.
    name: 'member-employee-chat-running', title: 'Member, a turn running in an open chat: the words so far, as they are written', url: () => '/employees/chat-week', ready: 'Friday, then. Put it in.',
    setup: async (page) => {
      await onlyChat(opened({ status: 'running' }))(page)
      await page.routeWebSocket(/\/ws$/, (socket) => { runningSockets.set(page, socket) })
    },
    prepare: async (page) => {
      runningSockets.get(page).send(JSON.stringify({ event: 'chat:delta', payload: { id: 'chat-week', type: 'text', content: 'Friday morning is clear, so I have put a long run in from 07:30 to 08:30 and moved the', streamBlock: 0, offset: 0 } }))
      await page.getByTestId('live-words').waitFor()
    },
    ...BLOCK_SW,
  },
  {
    name: 'member-employees-unreadable', title: 'Member, one whose file can no longer be read: no name, and Remove', url: () => '/employees', ready: 'Plan my week',
    setup: async (page) => { await member(page); await withEmployees(standing({ employees: [OWN(PLANNER), { name: 'assistant-3f9a1c', unreadable: true }, OWN(RESEARCHER)] }))(page) },
    prepare: async (page) => { await page.getByRole('button', { name: /^Remove An employee that can no longer be read/ }).click(); await page.getByRole('group').first().scrollIntoViewIfNeeded() },
    ...BLOCK_SW,
  },
  {
    name: 'member-employee-chat-removed', title: 'Member, a chat with an employee they removed: kept to read, no place to write', url: () => '/employees/chat-week', ready: 'You removed this employee',
    setup: onlyChat(opened({ status: 'interrupted', closed: true, employeeRemoved: true, employeeName: 'A removed employee', stopped: { by: 'you', reason: 'removed', at: ago(2) } }, [
      message('m1', 'user', 'What is on this week?'),
      message('m2', 'assistant', 'Two meetings and the dentist on Friday.'),
    ])),
    ...BLOCK_SW,
  },
  { name: 'people-employees-off', title: 'People, a member whose employees were never allowed', ...PEOPLE, setup: owner(null, MONTH, { ...USE, employees: [], chats: [] }), prepare: openEmployees },
  { name: 'people-employees', title: 'People, a member whose employees are allowed and in use', ...PEOPLE, setup: owner(ALLOWED, { ...MONTH, costUsd: 27.75, chatsCostUsd: 24.2, runsCostUsd: 3.55, chats: 5, runs: 12 }, USE), prepare: openEmployees },
  {
    name: 'people-employees-limit', title: 'People, a member at the limit', ...PEOPLE,
    setup: owner(ALLOWED, { ...MONTH, costUsd: 40.2, chatsCostUsd: 36.1, runsCostUsd: 4.1, chats: 7, runs: 15, hold: { reason: 'limit', message: OWNER_LIMIT_WORDS(MONTH.startsAgain) } }, { ...USE, chats: USE.chats.map((one) => ({ ...one, running: false })), employees: USE.employees.map((one) => ({ ...one, running: false })) }),
    prepare: openMonth,
  },
  // What the same addresses give on a build without these screens, for the before half of the sheets: a member's /employees goes to their
  // boards, and a member's row in People has no Employees button.
  { name: 'member-employees-before', title: 'Member, /employees before the screens', url: () => '/employees', ready: 'Your boards', setup: member, ...BLOCK_SW },
  { name: 'people-employees-before', title: 'People, a member row before the panel', ...PEOPLE, setup: owner(ALLOWED, MONTH, USE), prepare: async (page) => { await page.waitForTimeout(500) } },
]
