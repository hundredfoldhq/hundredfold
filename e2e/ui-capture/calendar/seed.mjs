// The calendar's sandbox for check.mjs: every state its screens can be in, made through the gateway's own routes.
// Every string ends up in a screenshot on a public pull request, so it stays generic.
//
//   node seed.mjs config <sandbox-home> <repo> <claude-bin>   before the gateway starts
//   node seed.mjs world  <sandbox-home> <repo> <base-url>     once it is healthy
//
// One person per state that would spoil another's: the operator has the full week, and each member one thing that is
// wrong, missing or empty.
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'
import { clientFor, dayFrom, operatorHeaders, saturday, until, workday, WORLD_FILE } from './client.mjs'

const [mode, home, repo, last] = process.argv.slice(2)
if (!last) throw new Error('usage: seed.mjs config <home> <repo> <claude-bin> | seed.mjs world <home> <repo> <base-url>')
const requireFrom = createRequire(path.join(repo, 'packages/hundredfold/package.json'))

/** A model no price table will have an entry for, which holds the runs of whoever picks it. */
const UNPRICED = 'sample-unpriced'
const ZONE = 'Europe/London'

function writeConfig() {
  const yaml = requireFrom('js-yaml')
  const file = path.join(home, 'config.yaml')
  const config = yaml.load(fs.readFileSync(file, 'utf8'))
  config.engines.default = 'claude'
  config.engines.claude = { ...config.engines.claude, bin: last, model: 'opus' }
  config.models = { ...config.models, claude: { default: 'opus', models: [{ id: UNPRICED, label: 'Sample' }] } }
  // The members sign in with accounts, which need the gateway's own sign-in on.
  config.gateway = { ...config.gateway, notesEnabled: true, authRequired: true }
  config.calendar = {
    enabled: true,
    timeZone: ZONE,
    // One each, which the seed uses up: no run starts by itself while the screens are being looked at.
    maxRunsPerUserPerDay: 1,
    google: { clientId: 'sandbox-client', clientSecret: 'sandbox-secret' },
    // With no monthly limit nothing is held for want of a price, so the held screens need one; none is near it.
    runs: { concurrency: 10, deadlineMin: 600, monthlyUsdPerUser: 1000, allowed: { engines: ['claude'], models: ['opus', UNPRICED], employees: [] } },
  }
  // What an employee does to a Todo's scheduling starts a session, whose own edit may not start another.
  config.hooks = [
    { name: 'check-the-estimate', event: 'todo.scheduling_changed', match: { actor: 'assistant' }, action: { spawn: { employee: 'assistant', prompt: 'Check the new estimate.' } } },
    { name: 'note-the-change', event: 'todo.scheduling_changed', match: { actor: 'assistant' }, action: { command: { run: 'true' } } },
    { name: 'watch-busy-time', event: 'calendar.busy_changed', action: { command: { run: 'true' } } },
  ]
  fs.writeFileSync(file, yaml.dump(config))
  fs.writeFileSync(path.join(home, '.claude-sandbox', '.credentials.json'), '{"fake":true}')
  const studio = path.join(home, 'org', 'studio')
  fs.mkdirSync(studio, { recursive: true })
  fs.writeFileSync(path.join(studio, 'department.yaml'), 'name: studio\ndisplayName: Studio\ndescription: Makes things.\n')
  // Somebody left to choose when an employee is added to a board.
  fs.writeFileSync(path.join(home, 'org', 'general', 'illustrator.yaml'), 'name: illustrator\ndisplayName: Illustrator\ndepartment: general\nrank: employee\nengine: claude\nmodel: sonnet\npersona: You draw things.\n')
}

/* ── Building blocks ────────────────────────────────────────────────────────── */

/** A Todo, with its scheduling fields when it has any.
 *  @param {Function} call @param {string} title @param {Record<string, any>} [wanted] */
async function todo(call, title, wanted = {}) {
  const { schedule, ...fields } = wanted
  const { workItem } = await call('POST', '/api/work-items', { title, autoStart: false, ...fields })
  if (schedule) {
    const { version } = await call('GET', `/api/work-items/${workItem.id}/schedule`)
    await call('PATCH', `/api/work-items/${workItem.id}/schedule`, { expectedVersion: version, ...schedule })
  }
  return workItem.id
}

const planned = (estimateMin, more = {}) => ({ autoSchedule: true, ...(estimateMin ? { estimateMin, estimateKind: 'confirmed' } : {}), ...more })
const dayAfter = (day) => new Date(Date.parse(day) + 86_400_000).toISOString().slice(0, 10)
const span = (day, from, to) => ({ start: `${day}T${from}`, end: `${day}T${to}` })

/** Connects an account and syncs until its connection reads as `wanted`. */
async function connectGoogle(call, baseUrl, code, wanted = (status) => status.lastSyncAt !== null) {
  const { state } = await call('POST', '/api/calendar/google/start', {})
  const redirectedUrl = `${baseUrl}/api/calendar/google/callback?state=${state}&code=${code}`
  const { account } = await call('POST', '/api/calendar/google/finish', { state, redirectedUrl })
  const read = () => call('GET', '/api/calendar/google/status')
  await until(`the first sync of ${code}`, async () => (await read()).lastSyncAt)
  // Refused once the grant is gone, which is what that account is for.
  const ask = (method, url, body) => call(method, url, body).catch(() => {})
  await ask('PATCH', '/api/calendar/google', { readCalendars: [{ id: account }, { id: 'team@group.example.com', ignore: true }] })
  await ask('POST', '/api/calendar/google/sync', {})
  await until(`the sync of ${code}`, async () => wanted(await read()))
  return account
}

const calendarOf = (call) => call('GET', `/api/calendar?from=${dayFrom(-1)}&to=${dayFrom(20)}`)

/* ── The operator's full week ───────────────────────────────────────────────── */

async function operatorTodos(call) {
  const ids = {}
  const make = async (key, title, fields) => { ids[key] = await todo(call, title, fields) }
  await make('release', 'Draft the release notes', { priority: 1, dueAt: workday(2), schedule: planned(180, { deadlineKind: 'hard' }) })
  await make('guide', 'Write the onboarding guide', { dueAt: `${workday(3)}T16:00:00Z`, schedule: planned(240) })
  await make('report', 'Prepare the quarterly report with figures from every department', { dueAt: workday(2), schedule: planned(1500) })
  await make('review', 'Review the pricing page', { schedule: planned(null) })
  await make('rehearsal', 'Rehearse the whole talk in one go', { dueAt: workday(4), schedule: planned(900, { noChunks: true }) })
  await make('sort', 'Sort out the insurance renewal', { dueAt: workday(5) })
  await make('interview', 'Team interview', { schedule: { fixedStart: `${workday(1)}T14:00`, fixedDurationMin: 45 } })
  await make('clash', 'Call the supplier', { schedule: { fixedStart: `${workday(1)}T11:00`, fixedDurationMin: 30 } })
  await make('tidy', 'Tidy the shared drive', { priority: 3, schedule: planned(60) })
  await make('book', 'Book the venue', { priority: 2, schedule: planned(45) })
  // With the two above, more deadlines on one day than its strip shows.
  for (const title of ['Reply to the venue', 'Order the name badges', 'Send the agenda round', 'Confirm the catering']) await todo(call, title, { dueAt: workday(2) })
  await make('survey', 'Send the survey', { department: 'studio', priority: 1, schedule: planned(30) })
  await call('POST', `/api/work-items/${ids.survey}/dispatch`, { at: `${workday(2)}T09:00:00Z` })
  ids.child = await todo(call, 'Collect the changelog entries', { parentId: ids.release, schedule: planned(60) })
  return ids
}

async function operatorTime(call) {
  await call('POST', '/api/calendar/busy', { title: 'Lunch', ...span(workday(1), '12:00', '13:00'), repeat: { freq: 'weekly', interval: 1, days: ['mon', 'tue', 'wed', 'thu', 'fri'] } })
  await call('POST', '/api/calendar/busy', { title: 'Dentist', ...span(workday(1), '10:30', '11:15'), bufferAfterMin: 15 })
  // With no title, which both show as Busy: a stretch of a day, and a whole one.
  await call('POST', '/api/calendar/busy', { title: null, ...span(workday(2), '17:00', '17:45') })
  await call('POST', '/api/calendar/busy', { title: null, ...span(saturday(), '00:00', '00:00'), end: `${dayAfter(saturday())}T00:00`, allDay: true })
  await call('POST', '/api/calendar/time-off', { from: workday(4), to: workday(4), note: 'Away', reason: 'Away' })
  // A Block time with a note, and a Fixed event, which each have an editor of their own.
  await call('POST', '/api/calendar/busy', { kind: 'block', ...span(workday(1), '14:00', '15:30'), note: 'Deep work on the report' })
  await call('POST', '/api/calendar/busy', { kind: 'event', title: 'Team standup', ...span(workday(3), '09:30', '09:45'), repeat: { freq: 'weekly', interval: 1, days: [['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'][new Date(`${workday(3)}T12:00:00Z`).getUTCDay()]] }, note: 'Same room every week' })
  await call('PUT', `/api/calendar/overrides/${workday(3)}`, { kind: 'stop_early', ranges: [['00:00', '15:00']] })
}

/** Not every day: a month leaves out what happens every day. */
const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri']
const EVERY_DAY = ['mon', 'wed', 'fri', 'sat', 'sun', 'tue', 'thu']

/** Repeating Todos: one with a stack, one with its stack full, one skipped when missed, a paused one and a monthly one. */
async function series(call, board) {
  const make = async (title, fields) => (await call('POST', '/api/calendar/series', { board, kind: 'must_do', startsOn: dayFrom(0), ...fields, template: { title, estimateMin: 30, ...fields.template } })).series.id
  return {
    stacked: await make('Weekly review of everything still open', { rule: { freq: 'daily', interval: 1 }, startsOn: dayFrom(-2), stackLimit: 5 }),
    full: await make('Check the backups', { rule: { freq: 'daily', interval: 1 }, startsOn: dayFrom(-4), stackLimit: 2 }),
    everyDay: await make('Water the plants', { rule: { freq: 'weekly', interval: 1, days: EVERY_DAY }, kind: 'skippable', fixedTime: '07:00' }),
    outOfOrder: await make('Stretch', { rule: { freq: 'weekly', interval: 1, days: ['fri', 'mon', 'wed'] }, kind: 'skippable', endsOn: dayFrom(60) }),
    paused: await make('Send the newsletter', { rule: { freq: 'monthly', interval: 1, monthDay: 1 }, paused: true }),
  }
}

/** A series made today owes nothing for the days before it. These two were made days ago, so what was missed has stacked up. */
async function letStacksBuild(call, made) {
  const Database = requireFrom('better-sqlite3')
  const db = new Database(path.join(home, 'sessions', 'registry.db'))
  for (const [id, days] of [[made.stacked, 2], [made.full, 4]]) db.prepare('UPDATE calendar_series SET owed_from = ? WHERE id = ?').run(dayFrom(-days), id)
  db.close()
  // Any edit that leaves the periods alone makes what is owed, oldest first.
  for (const [id, title] of [[made.stacked, 'Weekly review of everything still open'], [made.full, 'Check the backups']]) await call('PATCH', `/api/calendar/series/${id}`, { template: { title } })
}

/** Blocks a person placed on today, one done and one part done, so today's column says something at any hour. */
async function todaysBlocks(call, ids) {
  const today = dayFrom(0)
  const place = async (todoId, from, to, patch) => {
    const { block } = await call('POST', '/api/calendar/blocks', { todoId, ...span(today, from, to) })
    if (patch) await call('PATCH', `/api/calendar/blocks/${block.id}`, patch)
    return block.id
  }
  return {
    done: await place(ids.release, '09:30', '10:30', { doneMin: 60 }),
    part: await place(ids.guide, '10:45', '12:00', { doneMin: 30 }),
    pinned: await place(ids.book, '17:00', '17:45'),
  }
}

/* ── Scheduler runs ─────────────────────────────────────────────────────────── */

/** The headers that say a call comes from a session, which is how a run's own two tools are answered. */
async function sessionHeaders(sessionId) {
  process.env.HUNDREDFOLD_HOME = home
  const identity = await import(pathToFileURL(path.join(repo, 'packages/hundredfold/dist/src/mcp/identity.js')).href)
  return {
    [identity.TOOL_CALL_HEADER]: identity.TOOL_CALL_HEADER_VALUE,
    [identity.CALLER_SESSION_HEADER]: sessionId,
    [identity.CALLER_SESSION_CAPABILITY_HEADER]: identity.ensureSessionCapability(sessionId),
  }
}

async function startRun(call) {
  const { runId, ...refused } = await call('POST', '/api/calendar/runs', {})
  if (!runId) throw new Error(`the run was not started: ${JSON.stringify(refused)}`)
  return until('the run to have a session', async () => {
    const run = await call('GET', `/api/calendar/runs/${runId}`)
    return run.sessionId && run
  })
}

const shifted = (instant, minutes) => new Date(Date.parse(instant) + minutes * 60_000).toISOString()

/** A run that did something: it moves blocks, guesses an estimate, and asks for what the rules refuse. */
async function appliedRun(call, ids) {
  const { blocks } = await calendarOf(call)
  const free = blocks.filter((block) => block.source === 'placer' && !block.pinned && block.doneMin === 0 && Date.parse(block.start) > Date.now() + 2 * 3_600_000)
  const movable = free.filter((block) => [ids.tidy, ids.review, ids.child, ids.guide].includes(block.todoId)).slice(0, 3)
  const { sessionId, id } = await startRun(call)
  const move = (block, days, why) => ({ op: 'move', todoId: block.todoId, blockId: block.id, start: shifted(block.start, days * 1440), end: shifted(block.end, days * 1440), why })
  await call('POST', '/api/calendar/run-turn/submit', {
    summary: 'Moved the drive tidy-up and the pricing review later, so that the onboarding guide gets the mornings before it is due.',
    decidedAgainst: ['Moving the team interview, which has a fixed time.'],
    changes: [
      ...movable.map((block) => move(block, 7, 'There is more room next week, and nothing waits on it.')),
      { op: 'estimate', todoId: ids.review, estimateMin: 75, why: 'The last three page reviews took about this long.' },
      ...(free[0] ? [{ op: 'move', todoId: free[0].todoId, blockId: free[0].id, start: `${workday(1)}T12:00:00.000Z`, end: `${workday(1)}T13:00:00.000Z`, why: 'The middle of the day is quiet.' }] : []),
    ],
  }, await sessionHeaders(sessionId))
  await call('POST', `/api/sessions/${sessionId}/stop`, {}).catch(() => {})
  return id
}

/** A run with nothing to change. Its session is the gateway's own, so it is answered and stopped with the operator's token. */
async function quietRun(operator, call) {
  const { sessionId } = await startRun(call)
  await operator('POST', '/api/calendar/run-turn/submit', { summary: 'The plan holds.', changes: [] }, await sessionHeaders(sessionId))
  await operator('POST', `/api/sessions/${sessionId}/stop`, {}).catch(() => {})
}

/** Runs from before today in every way one can end, as their rows keep them. */
function pastRuns(ids) {
  const Database = requireFrom('better-sqlite3')
  const db = new Database(path.join(home, 'sessions', 'registry.db'))
  const insert = db.prepare(`INSERT INTO calendar_runs (id, owner, "trigger", status, skip_reason, fail_reason, fingerprint, engine, model, cost_usd, started_at, ended_at, summary, changes)
    VALUES (@id, '@operator', @trigger, @status, @skip, @fail, 'seed', @engine, @model, @cost, @start, @end, @summary, @changes)`)
  const from = `${workday(1)}T09:00:00.000Z`
  const placed = JSON.stringify([{ op: 'place', todoId: ids.tidy, blockId: 'blk_000000000001', before: null, after: { start: from, end: shifted(from, 60) }, why: 'It had no place yet.' }])
  const rows = [
    ['time_off', 'applied', null, null, 0.04, placed], ['hourly', 'applied', null, null, 0.004, '[]'], ['busy', 'undone', null, null, 0.05, placed],
    ['hourly', 'failed', null, 'deadline', 0.31], ['sync', 'failed', null, 'no_submit', 0.02], ['edit', 'failed', null, 'session_error', null],
    ['override', 'interrupted', null, null, null], ['hook', 'refused', null, null, null],
    ['hourly', 'skipped', 'unchanged'], ['hourly', 'skipped', 'unchanged'], ['hourly', 'skipped', 'unchanged'], ['hourly', 'skipped', 'daily_cap'],
    ['hourly', 'skipped', 'monthly_cost_cap'], ['hourly', 'skipped', 'concurrency'], ['hourly', 'skipped', 'engine_unavailable'],
    ['hourly', 'skipped', 'config_problem'], ['hourly', 'skipped', 'unpriced_model'],
  ]
  const ids0 = rows.map(([trigger, status, skip = null, fail = null, cost = null, changes = '[]'], index) => {
    const start = new Date(Date.now() - (26 + index) * 3_600_000).toISOString()
    const ran = status !== 'skipped'
    const id = `run_${String(index + 1).padStart(12, '0')}`
    insert.run({ id, trigger, status, skip, fail, cost, changes, start, end: shifted(start, ran ? 2 : 0), engine: ran ? 'claude' : null, model: ran ? 'opus' : null, summary: status === 'applied' ? 'Placed what had no time yet.' : null })
    return id
  })
  db.close()
  return { failed: ids0[3], older: ids0[0] }
}

/* ── What others changed ────────────────────────────────────────────────────── */

const inSandboxDb = (write) => {
  const Database = requireFrom('better-sqlite3')
  const db = new Database(path.join(home, 'sessions', 'registry.db'))
  try { return write(db) } finally { db.close() }
}

/** A member's runs wait for the check of their engine's version, which a stand-in engine cannot sit: it is recorded as passed. */
async function passEngineCheck() {
  process.env.HUNDREDFOLD_HOME = home
  const built = (file) => import(pathToFileURL(path.join(repo, 'packages/hundredfold/dist/src', file)).href)
  const [{ readEngineVersion }, { writeGate }] = await Promise.all([built('engines/engine-version.js'), built('sessions/held/version-gate.js')])
  const { engines } = requireFrom('js-yaml').load(fs.readFileSync(path.join(home, 'config.yaml'), 'utf8'))
  writeGate('claude', readEngineVersion('claude', engines.claude.bin), 'passed')
}

/** A session to act as the sandbox's employee with. */
const employeeSession = () => inSandboxDb((db) => {
  const { id } = db.prepare("SELECT id FROM sessions WHERE title LIKE '%Design pass'").get()
  db.prepare("UPDATE sessions SET employee = 'assistant' WHERE id = ?").run(id)
  return id
})

/** An employee edits a Todo's estimate, which runs a hook; the session that hook starts edits it too, which is suppressed. */
async function hookRuns(call) {
  const id = await todo(call, 'Print the flyers', { department: 'studio', schedule: planned(30) })
  const edit = async (sessionId, estimateMin) => {
    const { version } = await call('GET', `/api/work-items/${id}/schedule`)
    await call('PATCH', `/api/work-items/${id}/schedule`, { expectedVersion: version, estimateMin, estimateKind: 'suggested' }, await sessionHeaders(sessionId))
  }
  const runOf = (status) => async () => (await call('GET', '/api/hooks/runs')).runs.find((run) => run.hook === 'check-the-estimate' && (status ? run.status === status : run.sessionId))
  await edit(employeeSession(), 45)
  const { sessionId } = await until('the hook to start a session', runOf())
  await edit(sessionId, 60)
  await until('the hook to be suppressed', runOf('suppressed'))
  await call('POST', `/api/sessions/${sessionId}/stop`, {}).catch(() => {})
}

/** An employee's hand on the calendar, and the calendar's own: series edited, skipped and deleted, and a busy block that can be undone. */
async function changesByOthers(call, account) {
  const headers = await sessionHeaders(employeeSession())
  const employee = (method, url, body) => call(method, url, body, headers)
  const daily = async (title, kind) => {
    // On the shared board: the operator's own is private, and closed to an employee.
    await call('POST', '/api/calendar/series', { board: 'studio', kind, startsOn: dayFrom(0), rule: { freq: 'daily', interval: 1 }, template: { title, estimateMin: 15 } })
    const find = async () => (await call('GET', '/api/calendar/series')).series.find((one) => one.template.title === title && one.occurrences.length > 0)
    return until(`the first Todo of ${title}`, find)
  }
  const inbox = await daily('Clear the inbox', 'skippable')
  const news = await daily('Read the industry news', 'skippable')
  const invoices = await daily('Chase the invoices', 'must_do')
  const old = await daily('Write the stand-up notes', 'must_do')
  await employee('PATCH', `/api/calendar/series/${invoices.id}`, { template: { estimateMin: 20 }, reason: 'Twenty minutes has been enough.' })
  await employee('POST', `/api/calendar/occurrences/${inbox.occurrences[0].todoId}/skip`, { reason: 'Nothing new came in.' })
  await employee('DELETE', `/api/calendar/series/${old.id}`, { reason: 'The stand-up keeps its own notes now.' })
  // Its period is over, so the calendar skips it the next time it looks, which an edit makes it do.
  inSandboxDb((db) => db.prepare('UPDATE calendar_occurrences SET due_at = ? WHERE todo_id = ?').run(new Date(Date.now() - 60_000).toISOString(), news.occurrences[0].todoId))
  await call('PATCH', `/api/calendar/series/${news.id}`, { template: { title: 'Read the industry news' } })
  await employee('POST', '/api/calendar/busy', { owner: '@operator', title: 'Interview preparation', ...span(workday(2), '15:00', '15:30'), reason: 'The candidate asked for an earlier start.' })
  const event = (id) => `/api/calendar/events/${encodeURIComponent(account)}/${id}`
  // By the owner: an employee who is not one of their own may not read their Google events.
  await call('PATCH', event('standup2'), { ignored: true })
  await call('POST', `${event('venue')}/todo`, { board: 'studio' })
}

/* ── Members ────────────────────────────────────────────────────────────────── */

async function join(call, baseUrl, displayName, role) {
  const { link } = await call('POST', '/api/boards/studio/invites', { email: `${displayName.toLowerCase()}@example.com`, role })
  const guest = clientFor(baseUrl, {})
  await guest('POST', '/api/auth/invites/accept', { token: link.split('#')[1], displayName, password: 'sandbox-only-passphrase-4821' })
  const cookie = guest.cookies.map((entry) => entry.split(';')[0]).join('; ')
  const as = clientFor(baseUrl, { cookie })
  const { user } = await as('GET', '/api/member/me')
  return { as, cookie, id: user.id }
}

/** The member's config file with one setting changed. */
async function setConfig(as, set) {
  const { version } = await as('GET', '/api/calendar/config')
  await as('PATCH', '/api/calendar/config', { set, expectedVersion: version })
}

/** Two settings gone wrong on disk, as a hand edit would leave them: the page itself refuses to save a broken file. */
function breakConfig(owner) {
  const file = path.join(home, 'calendar', `${owner}.md`)
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('horizonDays: 14', 'horizonDays: a fortnight').replace('hourly: true', 'hourly: sometimes'))
}

async function members(call, baseUrl) {
  const people = {}
  /** @type {[string, string, boolean][]} */
  const joining = [['mia', 'collaborator', true], ['vic', 'viewer', true], ['ned', 'collaborator', false], ['hana', 'collaborator', true], ['priya', 'collaborator', true], ['ravi', 'collaborator', true]]
  for (const [key, role, enabled] of joining) {
    people[key] = await join(call, baseUrl, key[0].toUpperCase() + key.slice(1), role)
    if (enabled) await people[key].as('PATCH', '/api/calendar/settings', { enabled: true, timeZone: ZONE })
  }
  return people
}

/** A Todo on the shared board that is this member's to do, and so on their calendar. */
async function memberTodo(call, member, title, fields) {
  const { workItem } = await call('POST', '/api/work-items', { title, department: 'studio', autoStart: false, ...fields })
  await call('PATCH', `/api/work-items/${workItem.id}`, { humanAssignee: `user:${member.id}`, expectedVersion: workItem.version })
  const { version } = await member.as('GET', `/api/member/todos/${workItem.id}/schedule`)
  await member.as('PATCH', `/api/member/todos/${workItem.id}/schedule`, { expectedVersion: version, ...planned(120) })
  return workItem.id
}

async function memberStates(call, baseUrl, people) {
  const brochure = await memberTodo(call, people.mia, 'Lay out the spring brochure', { dueAt: workday(2) })
  await connectGoogle(people.mia.as, baseUrl, 'ok-mia')
  for (const [key, title] of [['hana', 'Choose the cover photo'], ['priya', 'Write the captions'], ['ravi', 'Order the paper samples']]) await memberTodo(call, people[key], title, { dueAt: workday(3) })
  // Hana's runs are held by a model with no known price; Priya's by her file, and her Google fails; Ravi's grant is gone and a run is going.
  await setConfig(people.hana.as, { model: UNPRICED })
  await connectGoogle(people.priya.as, baseUrl, 'failing-priya', (status) => status.status === 'error')
  await connectGoogle(people.ravi.as, baseUrl, 'expired-ravi', (status) => status.status === 'auth_expired')
  await startRun(people.ravi.as)
  await quietRun(call, people.mia.as)
  const { department } = await people.mia.as('GET', '/api/member/boards/personal')
  const { workItem: gift } = await people.mia.as('POST', `/api/member/boards/${department}/todos`, { title: 'Choose a birthday present' })
  return { brochure, gift: gift.id, skipped: await skippedByMember(people.mia.as) }
}

/** A repeating Todo on the member's own calendar, its first one skipped, which is the one cancelled Todo they may open again. */
async function skippedByMember(as) {
  const { series } = await as('POST', '/api/calendar/series', { board: 'studio', kind: 'skippable', startsOn: dayFrom(0), rule: { freq: 'weekly', interval: 1, days: EVERY_DAY }, template: { title: 'Sort the photo shoot', estimateMin: 30 } })
  const { todoId } = await until('the member\'s first repeating Todo', async () => (await as('GET', '/api/calendar/series')).series.find((one) => one.id === series.id)?.occurrences[0])
  await as('POST', `/api/calendar/occurrences/${todoId}/skip`, {})
  return todoId
}

/* ── Private boards ─────────────────────────────────────────────────────────── */

async function privateBoards(call) {
  const personal = (await call('GET', '/api/boards/personal')).department
  await todo(call, 'Plan the family holiday', { department: personal, dueAt: workday(3), schedule: planned(60) })
  const { department } = await call('POST', '/api/boards', { name: 'Hiring plans' })
  const slug = typeof department === 'string' ? department : department.slug
  const hiring = await todo(call, 'Compare the candidate notes', { department: slug, schedule: planned(45) })
  return { personal, hiring: slug, hiringTodo: hiring }
}

/**
 * Employees of the operator's own, on their personal board: one made here, beside the planner the calendar made when it was
 * turned on, and one lent to the board before it had employees of its own, which only the database can say now (the route
 * refuses to lend to a personal board). Two Todos of the personal board go to the first, and a repeat on it starts it.
 */
async function ownEmployees(call, boards) {
  const ada = (await call('POST', '/api/personal-employees', { displayName: 'Reading helper', persona: 'You keep my reading list and say what to read next.' })).name
  const Database = requireFrom('better-sqlite3')
  const db = new Database(path.join(home, 'sessions', 'registry.db'))
  db.prepare('INSERT OR IGNORE INTO board_employee_grants (department, employee, granted_by, granted_at) VALUES (?, ?, ?, ?)').run(boards.personal, 'illustrator', 'seed', new Date().toISOString())
  db.close()
  const given = await todo(call, 'Book the dentist', { department: boards.personal })
  await call('POST', `/api/work-items/${given}/assign`, { assignee: ada })
  await call('POST', '/api/calendar/series', {
    board: boards.personal, kind: 'skippable', startsOn: dayFrom(0), rule: { freq: 'weekly', interval: 1, days: WEEKDAYS }, fixedTime: '09:30',
    template: { title: 'Tidy the reading list', assignee: ada, autoStart: true },
  })
  await call('POST', '/api/calendar/series', {
    board: boards.personal, kind: 'must_do', startsOn: dayFrom(1), rule: { freq: 'weekly', interval: 1, days: WEEKDAYS },
    template: { title: 'Sort the post', assignee: ada, autoStart: true },
  })
  return { ada, given }
}

/** Who is on them: an employee on the operator's private board and on one a member made, and a person on it who does not own it.
 *  A personal board is lent nobody's employees. */
async function onPrivateBoards(call, boards, people) {
  await call('PUT', `/api/boards/${boards.hiring}/employees/assistant`)
  await call('POST', `/api/boards/${boards.hiring}/invites`, { email: 'ned@example.com', role: 'collaborator' })
  const { department } = await people.mia.as('POST', '/api/member/boards', { name: 'Photo shoots' })
  const shoots = typeof department === 'string' ? department : department.slug
  await people.mia.as('PUT', `/api/member/boards/${shoots}/employees/assistant`)
  return { ...boards, shoots }
}

async function seedWorld() {
  const baseUrl = last
  const call = clientFor(baseUrl, operatorHeaders(home))
  await call('PATCH', '/api/calendar/settings', { enabled: true, timeZone: ZONE })
  await operatorTime(call)
  const ids = await operatorTodos(call)
  const boards = await privateBoards(call)
  ids.errand = await todo(call, 'Collect the parcel', { department: boards.personal })
  const own = await ownEmployees(call, boards)
  ids.given = own.given
  const { department: board } = (await call('GET', `/api/work-items/${ids.release}`)).workItem
  const made = await series(call, board ?? boards.personal)
  await letStacksBuild(call, made)
  const account = await connectGoogle(call, baseUrl, 'ok-sample')
  await call('POST', `/api/calendar/events/${encodeURIComponent(account)}/outline/todo`, {})
  const blocks = await todaysBlocks(call, ids)
  await until('the plan', async () => (await calendarOf(call)).blocks.some((block) => block.source === 'placer'))
  const runs = { ...pastRuns(ids), applied: await appliedRun(call, ids) }
  await passEngineCheck()
  const people = await members(call, baseUrl)
  const shared = await memberStates(call, baseUrl, people)
  const all = await onPrivateBoards(call, boards, people)
  await changesByOthers(call, account)
  await hookRuns(call)
  const cookies = Object.fromEntries(Object.entries(people).map(([key, { cookie, id }]) => [key, { cookie, id }]))
  breakConfig(`user-${people.priya.id}`)
  const world = { ids, own: own.ada, boards: { ...all, studio: 'studio' }, series: made, blocks, runs, people: cookies, shared, account }
  fs.writeFileSync(path.join(home, WORLD_FILE), JSON.stringify(world, null, 2))
  console.log('calendar seeded')
}

if (mode === 'config') writeConfig()
else await seedWorld()
