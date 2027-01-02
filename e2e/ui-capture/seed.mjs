// Neutral fixtures for UI captures. Every string here ends up in a screenshot
// attached to a public pull request, so it must stay generic: no real names,
// hosts, paths, ids or tokens.
//
//   node seed.mjs db  <sandbox-home> <repo>   before the gateway starts
//   node seed.mjs api <sandbox-home> <base-url> <repo> after it is healthy
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import zlib from 'node:zlib'
import { createRequire } from 'node:module'
import { CHAT_ROWS_FIXTURES, seedChatRows } from './seed-chat-rows.mjs'
import { writeOrg } from './seed-org.mjs'
import { writePages } from './seed-pages.mjs'
import { switchCalendarOff, writeCalendar } from './seed-calendar.mjs'

const [mode, sandboxHome, third, fourth] = process.argv.slice(2)
if (!mode || !sandboxHome || !third) {
  throw new Error('usage: seed.mjs db <sandbox-home> <repo> | seed.mjs api <sandbox-home> <base-url> <repo>')
}

const ASSISTANT_REPLY = [
  'Here is the plan for the release checklist.',
  '',
  '1. **Freeze** the branch and tag a release candidate.',
  '2. Run the smoke suite against the candidate.',
  '3. Publish the notes once the checks are green.',
  '',
  '```ts',
  'export function nextVersion(current: string): string {',
  "  const [major, minor] = current.split('.').map(Number)",
  '  return `${major}.${minor + 1}.0`',
  '}',
  '```',
  '',
  'I have left the rollout window open so the team can pick a time.',
].join('\n')

const CONVERSATION = [
  ['user', 'Can you draft the release checklist for the next minor version?'],
  ['assistant', ASSISTANT_REPLY],
  ['user', 'Looks good. Add a step for the changelog.'],
  ['assistant', 'Added: **4. Update the changelog** with the user-facing changes, grouped by area.'],
]

// HUNDREDFOLD_CAPTURE_MESSAGES=<n> pads the chat with generic filler up to n messages, for the scroll
// measurement. The extra turns vary in length and shape (prose, lists, code) like a real thread.
const FILLER = [
  ['user', 'Can you walk me through the next step?'],
  ['assistant', ['Sure. There are three things to settle first:', '', '- the order the checks run in', '- which checks may run in parallel', '- what blocks the release if one fails', '', 'I would start with the first and confirm it before moving on.'].join('\n')],
  ['user', 'Show me how the check could be written.'],
  ['assistant', ['Something like this:', '', '```ts', 'export async function runChecks(checks: Array<() => Promise<boolean>>): Promise<boolean> {', '  for (const check of checks) {', '    if (!(await check())) return false', '  }', '  return true', '}', '```', '', 'It stops at the first failure, which keeps the output short.'].join('\n')],
  ['user', 'What if two of them are independent?'],
  ['assistant', 'Then they can share a batch and run together. The batch passes only when every check in it passes, and the next batch starts after that. I would keep the batches small so a failure is easy to place.'],
]

function conversation() {
  const wanted = Number(process.env.HUNDREDFOLD_CAPTURE_MESSAGES ?? 0)
  const rows = [...CONVERSATION]
  for (let i = 0; rows.length < wanted; i += 1) rows.push(FILLER[i % FILLER.length])
  return rows
}

// The "Delegation flow" chat: a short exchange with delegation cards in each state, for the card's
// capture. The cards open the "Design pass" chat, so the block needs its id.
function delegationBlocks(childId, now) {
  const card = (id, status, title, extra) => ({
    id, type: 'delegation', version: 1, status, title,
    payload: { employee: 'reviewer', employeeDisplay: 'Reviewer', title, childSessionId: childId, workItemId: 'fixture-item', dispatchedAt: now - 5 * 60_000, ...extra },
  })
  return [
    card('card-done', 'done', 'Review the release checklist for gaps', { repliedAt: now - 2 * 60_000 }),
    card('card-running', 'running', 'Check the changelog wording against the style notes'),
    {
      id: 'row-follow-up', type: 'dispatch', version: 1,
      payload: { targetSessionId: childId, employee: 'reviewer', employeeDisplay: 'Reviewer', preview: 'Any word on the changelog notes?', sentAt: now - 60_000 },
    },
    {
      id: 'activity-todo', type: 'todo-activity', version: 1, status: 'running', title: 'Draft the release checklist',
      payload: { todoId: 'SAN-1', action: 'status', status: 'executing', assignee: 'reviewer', updatedAt: new Date(now - 90_000).toISOString(), preview: 'Moved to executing' },
    },
  ]
}

function seedDelegationChat(db) {
  const session = db.prepare("SELECT id FROM sessions WHERE source_ref = 'sandbox:2'").get()
  const child = db.prepare("SELECT id FROM sessions WHERE source_ref = 'sandbox:3'").get()
  if (!session || !child) return
  const now = Date.now()
  const insert = db.prepare('INSERT INTO messages (id, session_id, role, content, timestamp, seq, blocks) VALUES (?, ?, ?, ?, ?, ?, ?)')
  const rows = [
    ['user', 'Ask the reviewer to look over the checklist and check the changelog wording too.', null],
    ['assistant', 'Done. I handed both to the reviewer:', JSON.stringify(delegationBlocks(child.id, now))],
    ['assistant', 'I will fold their notes into the checklist when they reply.', null],
  ]
  rows.forEach(([role, content, blocks], i) => insert.run(crypto.randomUUID(), session.id, role, content, now - (rows.length - i) * 60_000, i + 1, blocks))
  db.prepare('UPDATE sessions SET total_turns = 2, last_activity = ? WHERE id = ?').run(new Date().toISOString(), session.id)
}

// A follow-up into a delegated session, as the gateway records it: a dispatch block beside the call.
const FOLLOW_UP = ['Round 2. Thanks for the first pass; two things before you start:', '', '1. Check the print stylesheet at A4 and Letter.', '2. Make sure the footer does not overlap the last table row.', '3. Compare the headings with the screen version.', '4. Note anything that looks different in dark mode.', '', 'Send me what you find when you have it.'].join('\n')

// The gateway's one-line preview (word-boundary trim at 220), which is also the block's fallback text.
function oneLine(message) {
  const line = message.replace(/\s+/g, ' ').trim()
  if (line.length <= 220) return line
  const cut = line.slice(0, 220)
  const space = cut.lastIndexOf(' ')
  return `${(space > 132 ? cut.slice(0, space) : cut).trimEnd()}…`
}

function dispatchBlockJson(id, targetSessionId, message) {
  return JSON.stringify([{ id, type: 'dispatch', version: 1, status: 'done', payload: { targetSessionId, employee: 'reviewer', employeeDisplay: 'Reviewer', preview: oneLine(message), message, sentAt: Date.now() } }])
}

// The "Session messages" chat: a message this session sent into another one, and what came back (a short
// reply and a long one), for the capture of how session-to-session messages read in the thread.
function seedSessionMessagesChat(db) {
  const now = Date.now()
  const stamp = new Date(now).toISOString()
  const insertSession = db.prepare(`
    INSERT INTO sessions (
      id, engine, source, source_ref, connector, session_key, model, title,
      prompt_excerpt, status, total_cost, total_turns, last_context_tokens,
      created_at, last_activity
    ) VALUES (?, 'claude', 'web', ?, 'web', ?, 'opus', ?, ?, 'idle', 0, 2, 900, ?, ?)
  `)
  const chatId = crypto.randomUUID()
  const peerId = crypto.randomUUID()
  insertSession.run(chatId, 'sandbox:4', 'web:sandbox:4', 'Session messages', 'Session messages', stamp, stamp)
  insertSession.run(peerId, 'sandbox:5', 'web:sandbox:5', 'Review the changelog wording', 'Review the changelog wording', stamp, stamp)
  // A title as long as a pasted prompt makes one: the outgoing row has to keep its own width for it.
  const longTitle = 'Review the changelog wording against the style notes and the release checklist before the candidate ships to everyone'
  const longPeerId = crypto.randomUUID()
  insertSession.run(longPeerId, 'sandbox:6', 'web:sandbox:6', longTitle, longTitle, stamp, stamp)
  const insert = db.prepare('INSERT INTO messages (id, session_id, role, content, timestamp, seq, tool_call, tool_id, meta, blocks) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
  const workerId = crypto.randomUUID()
  insertSession.run(workerId, 'sandbox:7', 'web:sandbox:7', 'Check the print stylesheet', 'Check the print stylesheet', stamp, stamp)
  const followUp = FOLLOW_UP
  const dispatch = (id, message) => dispatchBlockJson(id, workerId, message)
  const longReport = [
    'I read through the changelog and found three places to tighten:',
    '',
    '1. The summary line says "various fixes" without naming any of them.',
    '2. The migration note is in the middle of the list; it belongs first.',
    '3. Two entries describe the same change in different words.',
    '',
    'I also checked the style notes: headings should be sentence case, and every entry should start with a verb.',
    'Nothing else needs to change before the release candidate.',
  ].join('\n')
  const relay = (text) => JSON.stringify({ kind: 'agent-relay', fromSessionId: peerId, fromLabel: 'reviewer', hops: 1, maxHops: 12, fullMessage: text })
  const rows = [
    ['user', 'Ask the changelog reviewer for a wording pass, then tell me what they said.', null, null, null],
    ['assistant', 'Used mcp__hundredfold__send_to_session', 'mcp__hundredfold__send_to_session', 'tool-1', JSON.stringify({ tool: { input: { sessionId: peerId, message: ['Could you review the changelog wording against the style notes?', '', 'Things to check:', '1. Every entry starts with a verb.', '2. Headings are sentence case.', '3. The migration note comes first.', '4. No two entries describe the same change.'].join('\n') }, output: 'queued' } })],
    ['notification', '📨 From reviewer: Looking now.', null, null, relay('Looking now.')],
    ['notification', '📨 From reviewer: I read through the changelog…', null, null, relay(longReport)],
    ['assistant', 'Used mcp__hundredfold__send_to_session', 'mcp__hundredfold__send_to_session', 'tool-2', JSON.stringify({ tool: { input: { sessionId: longPeerId, message: 'Please also check the release checklist.' }, output: 'queued' } })],
    ['notification', '📩 Reviewer replied\nThe checklist is complete.', null, null, JSON.stringify({ kind: 'child-reply', employee: 'reviewer', employeeDisplay: 'Reviewer', childSessionId: peerId, fullMessage: 'The checklist is complete; nothing is missing.' })],
    ['notification', '📩 Reviewer replied\n' + longReport.slice(0, 200), null, null, JSON.stringify({ kind: 'child-reply', employee: 'reviewer', employeeDisplay: 'Reviewer', childSessionId: peerId, fullMessage: longReport })],
    ['assistant', 'Used mcp__hundredfold__send_to_session', 'mcp__hundredfold__send_to_session', 'tool-3', JSON.stringify({ tool: { input: { sessionId: workerId, message: followUp }, output: 'queued' } })],
    ['assistant', `Followed up: ${oneLine(followUp)}`, null, null, null, dispatch('dp-seed-1', followUp)],
    ['assistant', 'Followed up: Also the cover page.', null, null, null, dispatch('dp-seed-2', 'Also the cover page.')],
    ['assistant', 'The reviewer found three places to tighten and says nothing else blocks the release candidate.', null, null, JSON.stringify({ assistantPhase: 'final' })],
  ]
  rows.forEach(([role, content, toolCall, toolId, meta, blocks], i) => insert.run(crypto.randomUUID(), chatId, role, content, now - (rows.length - i) * 60_000, i + 1, toolCall, toolId, meta, blocks ?? null))
}

// A family of chats for the session tree: a plan, two chats under it, and under the first of those a chat that is
// working now and one that is not. The chat the capture opens is the first child, so the tree has a parent above it,
// a sibling beside it and a working chat below it.
function seedSessionTreeChats(db) {
  const now = Date.now()
  const stamp = (offsetMs) => new Date(now - offsetMs).toISOString()
  const insert = db.prepare(`
    INSERT INTO sessions (
      id, engine, source, source_ref, connector, session_key, model, title,
      prompt_excerpt, parent_session_id, status, total_cost, total_turns, last_context_tokens,
      created_at, last_activity
    ) VALUES (?, 'claude', 'web', ?, 'web', ?, 'opus', ?, ?, ?, ?, 0, 2, 900, ?, ?)
  `)
  const ids = Object.fromEntries(['plan', 'endpoint', 'changelog', 'tests', 'notes'].map((key) => [key, crypto.randomUUID()]))
  /** @type {[string, number, string, string | null, string, number][]} */
  const rows = [
    ['plan', 8, 'Plan the export feature', null, 'idle', 600_000],
    ['endpoint', 9, 'Build the export endpoint', 'plan', 'idle', 300_000],
    ['changelog', 10, 'Review the changelog entry', 'plan', 'idle', 240_000],
    ['tests', 11, 'Write the endpoint tests', 'endpoint', 'running', 5_000],
    ['notes', 12, 'Draft the release notes', 'endpoint', 'idle', 180_000],
  ]
  for (const [key, n, title, parent, status, age] of rows) {
    insert.run(ids[key], `sandbox:${n}`, `web:sandbox:${n}`, title, title, parent ? ids[parent] : null, status, stamp(age + 60_000), stamp(age))
  }
  const message = db.prepare('INSERT INTO messages (id, session_id, role, content, timestamp, seq) VALUES (?, ?, ?, ?, ?, ?)')
  const thread = [
    ['user', 'Build the endpoint that exports a chat as markdown.'],
    ['assistant', 'The route is in place and returns the transcript. Which endpoint shape do you prefer: one call for the whole chat, or a page at a time?'],
  ]
  thread.forEach(([role, content], i) => message.run(crypto.randomUUID(), ids.endpoint, role, content, now - 290_000 + i * 60_000, i + 1))
}

function openDb(repo) {
  const requireFromHundredfold = createRequire(path.join(repo, 'packages/hundredfold/package.json'))
  const Database = requireFromHundredfold('better-sqlite3')
  return new Database(path.join(sandboxHome, 'sessions', 'registry.db'))
}

function seedDb(repo) {
  if (process.env.HUNDREDFOLD_CAPTURE_SEED_ORG) writeOrg(sandboxHome)
  if (process.env.HUNDREDFOLD_CAPTURE_SEED_PAGES) writePages(sandboxHome)
  if (process.env.HUNDREDFOLD_CAPTURE_SEED_CALENDAR) writeCalendar(sandboxHome)
  else switchCalendarOff(sandboxHome)
  const db = openDb(repo)
  const session = db.prepare("SELECT id FROM sessions WHERE source_ref = 'sandbox:1'").get()
  if (!session) throw new Error('the sandbox --seed session sandbox:1 is missing')
  const insert = db.prepare('INSERT INTO messages (id, session_id, role, content, timestamp, seq) VALUES (?, ?, ?, ?, ?, ?)')
  const start = Date.now() - 10 * 60_000
  conversation().forEach(([role, content], i) => {
    insert.run(crypto.randomUUID(), session.id, role, content, start + i * 60_000, i + 1)
  })
  db.prepare('UPDATE sessions SET total_turns = ?, last_activity = ? WHERE id = ?').run(conversation().length === CONVERSATION.length ? 2 : Math.ceil(conversation().length / 2), new Date().toISOString(), session.id)
  seedDelegationChat(db)
  seedSessionMessagesChat(db)
  seedSessionTreeChats(db)
  seedChatRows(db)
  db.close()
}

// A closing turn that names a Todo, so the thread has a mention to hover. It can only be written
// once the Todo exists, hence from the api step; the gateway has the database open and reads the
// message from it on the next load.
function mentionTodo(repo, sessionId, todoId) {
  if (!repo) throw new Error('seed.mjs api needs the repo to write the mention')
  const db = openDb(repo)
  const last = db.prepare('SELECT MAX(seq) AS seq, MAX(timestamp) AS at FROM messages WHERE session_id = ?').get(sessionId)
  db.prepare('INSERT INTO messages (id, session_id, role, content, timestamp, seq) VALUES (?, ?, ?, ?, ?, ?)')
    .run(crypto.randomUUID(), sessionId, 'assistant', `Tracking the checklist in ${todoId}, which is in progress.`, last.at + 1_000, last.seq + 1)
  db.close()
}

const TODOS = [
  { title: 'Draft the release checklist', priority: 1, status: 'executing' },
  { title: 'Review the onboarding copy', priority: 2, status: 'in_review' },
  { title: 'Tidy the settings layout', priority: 2 },
  { title: 'Add keyboard shortcuts to the board', priority: 3 },
  { title: 'Investigate slow search results', priority: 1, status: 'blocked' },
  { title: 'Write the accessibility notes', priority: 2 },
  { title: 'Publish the changelog', priority: 2, status: 'done' },
  { title: 'Retire the old export option', priority: 3, status: 'cancelled' },
]

// A plain gradient picture, written as a PNG so the lightbox has something to show without a binary in the
// repository. `hue` tells two apart.
function gradientPng(width, height, hue) {
  const rows = []
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 3)
    for (let x = 0; x < width; x += 1) {
      const t = (x / width + y / height) / 2
      row[1 + x * 3] = Math.round(40 + 160 * t * (hue === 0 ? 1 : 0.4))
      row[2 + x * 3] = Math.round(90 + 110 * (1 - t))
      row[3 + x * 3] = Math.round(200 - 120 * t * (hue === 0 ? 0.5 : 1.2))
    }
    rows.push(row)
  }
  const chunk = (type, data) => {
    const head = Buffer.alloc(8)
    head.writeUInt32BE(data.length, 0)
    head.write(type, 4, 'ascii')
    const crc = Buffer.alloc(4)
    crc.writeUInt32BE(zlib.crc32(Buffer.concat([head.subarray(4), data])), 0)
    return Buffer.concat([head, data, crc])
  }
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', header),
    chunk('IDAT', zlib.deflateSync(Buffer.concat(rows))),
    chunk('IEND', Buffer.alloc(0)),
  ])
}

async function seedAttachments(baseUrl, token, todoId) {
  for (const [index, name] of ['overview.png', 'detail.png'].entries()) {
    const form = new FormData()
    form.append('file', new File([gradientPng(960, 600, index)], name, { type: 'image/png' }))
    const res = await fetch(`${baseUrl}/api/work-items/${todoId}/attachments`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: form,
    })
    if (!res.ok) console.warn(`attachment ${name} skipped: ${res.status}`)
  }
}

// A Todo with enough files to show the Files tab's cards: several pictures,
// three documents whose long names differ only at the end, and one file with an earlier version.
async function seedFilesTab(baseUrl, token, todoId) {
  const post = async (name, type, content) => {
    const form = new FormData()
    form.append('file', new File([content], name, { type }))
    const res = await fetch(`${baseUrl}/api/work-items/${todoId}/attachments`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}` },
      body: form,
    })
    if (!res.ok) console.warn(`attachment ${name} skipped: ${res.status}`)
  }
  for (const [index, name] of ['home-screen.png', 'settings-page.png', 'checkout-step-one.png', 'checkout-step-two.png', 'order-summary.png', 'confirmation.png'].entries()) {
    await post(name, 'image/png', gradientPng(960, 600, index))
  }
  const stem = 'Quarterly-planning-proposal-final-v3-with-review-comments'
  for (const suffix of ['', '-second-pass', '-signed-copy']) await post(`${stem}${suffix}.pdf`, 'application/pdf', `%PDF-1.4 neutral fixture ${suffix}`)
  await post('release-notes.md', 'text/markdown', '# Release notes\n\nFirst draft.\n')
  await post('release-notes.md', 'text/markdown', '# Release notes\n\nSecond draft, with the changelog added.\n')
}

// Two sprints, one running with a Todo in it, so the planner has a list to show.
async function seedSprints(call, todoIds) {
  const active = await call('POST', '/api/sprints', { name: 'Sprint 1', goal: 'Ship the release candidate' })
  await call('POST', '/api/sprints', { name: 'Sprint 2', goal: 'Polish the board' })
  await call('PUT', `/api/work-items/${todoIds[0]}/sprint`, { sprint: active.sprint.id }).catch(() => {})
  await call('POST', `/api/sprints/${active.sprint.id}/start`).catch((err) => console.warn(`sprint start skipped: ${err.message}`))
  // A second card in a sprint whose name is too long for the card, and one with sub-Todos but no sprint, so a board
  // capture shows the sprint badge with a count beside it, truncated, and a card with neither.
  const long = await call('POST', '/api/sprints', { name: 'Quarterly platform hardening and observability sprint, second half' })
  await call('PUT', `/api/work-items/${todoIds[1]}/sprint`, { sprint: long.sprint.id }).catch(() => {})
  for (const [parent, titles] of [[todoIds[0], ['Collect the open issues', 'Cut the release candidate', 'Run the smoke suite']], [todoIds[1], ['Proofread the first page']], [todoIds[2], ['Compare the spacing']]]) {
    for (const title of titles) await call('POST', '/api/work-items', { title, parentId: parent, autoStart: false }).catch((err) => console.warn(`sub-task skipped: ${err.message}`))
  }
}

const sandboxSession = (list, n, title) => list.find((s) => s.sourceRef === `sandbox:${n}` || s.title === `#${n} - ${title}`)
const idOf = (session) => session?.id ?? null

// The capture reads ids from here so screens can be addressed without printing them anywhere a
// screenshot could show.
function writeFixtures(repo, list, todos, extra = {}) {
  const chat = sandboxSession(list, 1, 'Chat layout QA')
  const delegation = sandboxSession(list, 2, 'Delegation flow')
  if (chat && todos[0]) mentionTodo(repo, chat.id, todos[0])
  const ids = {
    todos,
    chatSession: idOf(chat),
    delegationSession: idOf(delegation),
    sessionMessagesSession: idOf(sandboxSession(list, 4, 'Session messages')),
    sessionTreeSession: idOf(sandboxSession(list, 9, 'Build the export endpoint')),
    ...Object.fromEntries(CHAT_ROWS_FIXTURES.map(([key, n, title]) => [key, idOf(sandboxSession(list, n, title))])),
    ...extra,
  }
  fs.writeFileSync(path.join(sandboxHome, 'ui-capture-fixtures.json'), JSON.stringify(ids, null, 2))
}

// The operator's personal board with two Todos on it and a sub-Todo under the first, for the screens that show the person
// there (the Todo's page, its board card, the new-Todo form).
async function seedPersonalBoard(call) {
  const { department } = await call('GET', '/api/boards/personal')
  const ids = []
  for (const title of ['Sort the shopping list', 'Book the dentist']) {
    const { workItem } = await call('POST', '/api/work-items', { title, department, body: 'Neutral fixture used for interface captures.' })
    ids.push(workItem.id)
  }
  await call('POST', '/api/work-items', { title: 'Check the pantry', parentId: ids[0], body: 'Neutral fixture used for interface captures.' })
  return { personalBoard: department, personalTodos: ids }
}

async function seedApi(baseUrl, repo) {
  const { token } = JSON.parse(fs.readFileSync(path.join(sandboxHome, 'gateway.json'), 'utf8'))
  const call = async (method, url, body) => {
    const res = await fetch(baseUrl + url, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${await res.text()}`)
    return res.json()
  }
  const created = []
  for (const todo of TODOS) {
    const { workItem } = await call('POST', '/api/work-items', {
      title: todo.title,
      priority: todo.priority,
      body: 'Neutral fixture used for interface captures.',
    })
    created.push(workItem.id)
    if (todo.status) {
      // A move to blocked takes no note: the blocker is a comment, posted first.
      if (todo.status === 'blocked') await call('POST', `/api/work-items/${workItem.id}/comments`, { body: 'Waiting on a decision.' })
      const status = todo.status === 'blocked' ? { status: todo.status } : { status: todo.status, note: 'Fixture status.' }
      await call('POST', `/api/work-items/${workItem.id}/status`, status).catch((err) => {
        console.warn(`status ${todo.status} for ${workItem.id} skipped: ${err.message}`)
      })
    }
  }
  // Two open sub-Todos under the first, so closing it asks before it takes them along.
  for (const title of ['Collect the changelog entries', 'Run the smoke suite']) {
    await call('POST', '/api/work-items', { title, priority: 2, parentId: created[0], body: 'Neutral fixture used for interface captures.' })
  }
  await seedAttachments(baseUrl, token, created[0])
  await seedFilesTab(baseUrl, token, created[1])
  await seedSprints(call, created).catch((err) => console.warn(`sprints skipped: ${err.message}`))
  const sessions = await call('GET', '/api/sessions')
  const list = Array.isArray(sessions) ? sessions : sessions.sessions ?? []
  const personal = process.env.HUNDREDFOLD_CAPTURE_SEED_PERSONAL ? await seedPersonalBoard(call) : {}
  writeFixtures(repo, list, created, { ...personal, ...await seedCalendarScreens(repo, call) })
}

// What only some calendar screens need, each asked for by its own variable.
async function seedCalendarScreens(repo, call) {
  if (process.env.HUNDREDFOLD_CAPTURE_SEED_PAGES) seedCalendarHookRuns(repo)
  if (process.env.HUNDREDFOLD_CAPTURE_SEED_REPEATS) await seedRepeats(call)
  if (process.env.HUNDREDFOLD_CAPTURE_SEED_CRON_SERIES) await seedCronSeries(call)
  if (process.env.HUNDREDFOLD_CAPTURE_SEED_GRID) await seedGrid(call)
  const planned = process.env.HUNDREDFOLD_CAPTURE_SEED_PLANNED ? await seedPlanned(call) : {}
  return process.env.HUNDREDFOLD_CAPTURE_SEED_PREFERRED ? { ...planned, ...await seedPreferred(call) } : planned
}

// Walking the dog around lunchtime, as a Todo on each of three days: two where the time is free and one where a meeting
// takes it, so the Todo says where it went and why. On a build from before the preferred time they are ordinary Todos and
// the screens show them as they are placed there.
async function seedPreferred(call) {
  await call('PATCH', '/api/calendar/settings', { enabled: true })
  const { timeZone } = await call('GET', '/api/calendar/settings')
  const day = (offset) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(Date.now() + offset * 86_400_000))
  const body = 'Neutral fixture used for interface captures.'
  const made = []
  // The next three days that have work hours, whatever day the capture runs on, and that the grid's fixtures leave open (a day
  // that stops early on its third day, and a day off on its fifth).
  const working = []
  for (let offset = 1; working.length < 3; offset++) {
    if (offset === 3 || offset === 5) continue
    const weekday = new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short' }).format(new Date(Date.now() + offset * 86_400_000))
    if (weekday !== 'Sat' && weekday !== 'Sun') working.push(offset)
  }
  for (const [offset, flexMin] of [[working[0], 60], [working[1], 60], [working[2], 30]]) {
    const { workItem } = await call('POST', '/api/work-items', { title: 'Walk the dog', body, startAt: day(offset) })
    const { version } = await call('GET', `/api/work-items/${workItem.id}/schedule`)
    const plan = { expectedVersion: version, autoSchedule: true, estimateMin: 30, estimateKind: 'confirmed' }
    await call('PATCH', `/api/work-items/${workItem.id}/schedule`, { ...plan, preferredTime: '12:30', preferredFlexMin: flexMin })
      .catch(() => call('PATCH', `/api/work-items/${workItem.id}/schedule`, plan))
    made.push(workItem.id)
  }
  // A meeting over lunch on the third day, which a half hour either way does not clear.
  await call('POST', '/api/calendar/busy', { kind: 'event', title: 'Lunch with the team', start: `${day(working[2])}T11:30`, end: `${day(working[2])}T14:00` })
  return { preferredTodos: { free: made[0], taken: made[2] } }
}

// A fortnight for the grid screens (the 24-hour grid, Week, Month, blocked time): planned work, deadlines, and each kind of
// blocked time, with a day an earlier release changed. Days are counted from today in the calendar's zone.
async function seedGrid(call) {
  await call('PATCH', '/api/calendar/settings', { enabled: true })
  const { timeZone } = await call('GET', '/api/calendar/settings')
  const day = (offset) => new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(Date.now() + offset * 86_400_000))
  const span = (offset, from, to) => ({ start: `${day(offset)}T${from}`, end: `${day(offset)}T${to}` })
  const work = [['Write the quarterly summary', 150, 1], ['Review the design notes', 90, 2], ['Prepare the demo', 120, 2], ['Reply to the survey', 45, 3], ['Plan the offsite', 60, 2]]
  for (const [index, [title, estimateMin, priority]] of work.entries()) {
    const { workItem } = await call('POST', '/api/work-items', { title, priority, dueAt: day(2 + index), body: 'Neutral fixture used for interface captures.' })
    const { version } = await call('GET', `/api/work-items/${workItem.id}/schedule`)
    await call('PATCH', `/api/work-items/${workItem.id}/schedule`, { expectedVersion: version, autoSchedule: true, estimateMin, estimateKind: 'confirmed', minChunkMin: 30 })
  }
  // One under way at the 10:30 the grid's screens are photographed at, so that the time now is seen beside a card.
  const { workItem: going } = await call('POST', '/api/work-items', { title: 'Answer the open questions', priority: 2, body: 'Neutral fixture used for interface captures.' })
  await call('POST', '/api/calendar/blocks', { todoId: going.id, ...span(0, '10:00', '11:15') })
  await call('POST', '/api/calendar/busy', { kind: 'block', ...span(1, '13:00', '14:30'), title: 'Writing', note: 'Deep work on the summary, no meetings please' })
  await call('POST', '/api/calendar/busy', { kind: 'event', title: 'Team standup', ...span(1, '09:30', '09:45') })
  await call('POST', '/api/calendar/busy', { kind: 'event', title: 'Planning meeting', ...span(2, '11:00', '12:00') })
  await call('POST', '/api/calendar/busy', { kind: 'unavailable', title: 'School run', ...span(1, '15:00', '15:45') })
  await call('POST', '/api/calendar/busy', { kind: 'unavailable', title: 'School run', ...span(2, '15:00', '15:45') })
  await call('POST', '/api/calendar/time-off', { from: day(5), to: day(5), note: 'Away' })
  await call('PUT', `/api/calendar/overrides/${day(3)}`, { kind: 'stop_early', ranges: [['00:00', '15:00']] })
}

// The Todos the Planned line is photographed on: one planned over three days, one with no plan, one made by a repeating
// Todo (whose page says it repeats, and whose Activity says who made it), and the board that holds them.
async function seedPlanned(call) {
  await call('PATCH', '/api/calendar/settings', { enabled: true })
  const body = 'Neutral fixture used for interface captures.'
  const make = async (title) => (await call('POST', '/api/work-items', { title, body })).workItem
  const schedule = async (id, patch) => {
    const { version } = await call('GET', `/api/work-items/${id}/schedule`)
    await call('PATCH', `/api/work-items/${id}/schedule`, { expectedVersion: version, ...patch })
  }
  const scheduled = await make('Prepare the quarterly summary')
  await schedule(scheduled.id, { autoSchedule: true, estimateMin: 180, estimateKind: 'confirmed', minChunkMin: 30, dailyCapMin: 60 })
  const none = await make('Book the venue')
  const { timeZone } = await call('GET', '/api/calendar/settings')
  const today = new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date())
  const board = (await call('GET', '/api/calendar/series')).boards?.[0]?.value ?? 'general'
  const { series } = await call('POST', '/api/calendar/series', {
    board, kind: 'must_do', rule: { freq: 'daily', interval: 1 }, startsOn: today, fixedTime: '09:00', stackLimit: 5, template: { title: 'Stretch break', estimateMin: 15 },
  })
  return { plannedTodos: { scheduled: scheduled.id, none: none.id, occurrence: series.occurrences[0].todoId } }
}

// Repeats for the calendar-repeat screens: one habit three times a day (three repeats, as the editor makes them), one
// with no set time, and two Todos the planner fits around them. Today and the next day's Todos are made at once, as the
// gateway makes them; the days after are previews on the build that has them.
// The Cron page's repeating Todos that start an employee: one at a set time, one as its day begins, and a paused one.
async function seedCronSeries(call) {
  await call('PATCH', '/api/calendar/settings', { enabled: true })
  const { timeZone } = await call('GET', '/api/calendar/settings')
  const today = new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date())
  const board = (await call('GET', '/api/calendar/series')).boards?.[0]?.value ?? 'general'
  const base = { board, kind: 'skippable', startsOn: today, leadMin: 24 * 60 }
  await call('POST', '/api/calendar/series', { ...base, rule: { freq: 'daily', interval: 1 }, fixedTime: '09:30', template: { title: 'Morning triage', assignee: 'eng-web', autoStart: true } })
  await call('POST', '/api/calendar/series', { ...base, rule: { freq: 'weekly', interval: 1, days: ['mon', 'thu'] }, template: { title: 'Check the dependencies', assignee: 'eng-platform', autoStart: true } })
  const { series } = await call('POST', '/api/calendar/series', { ...base, rule: { freq: 'monthly', interval: 1, monthDay: 1 }, template: { title: 'Quarterly review', assignee: 'eng-lead', autoStart: true } })
  await call('PATCH', `/api/calendar/series/${series.id}`, { paused: true })
}

async function seedRepeats(call) {
  await call('PATCH', '/api/calendar/settings', { enabled: true })
  const { timeZone } = await call('GET', '/api/calendar/settings')
  const today = new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date())
  const board = (await call('GET', '/api/calendar/series')).boards?.[0]?.value ?? 'general'
  const base = { board, kind: 'must_do', rule: { freq: 'daily', interval: 1 }, startsOn: today, stackLimit: 20 }
  for (const fixedTime of ['09:00', '13:00', '17:00']) {
    await call('POST', '/api/calendar/series', { ...base, fixedTime, template: { title: 'Stretch break', estimateMin: 15 } })
  }
  await call('POST', '/api/calendar/series', { ...base, template: { title: 'Water the plants', estimateMin: 10 } })
  for (const [title, estimateMin] of [['Write the quarterly summary', 150], ['Review the design notes', 90]]) {
    const { workItem } = await call('POST', '/api/work-items', { title, priority: 2, body: 'Neutral fixture used for interface captures.' })
    const { version } = await call('GET', `/api/work-items/${workItem.id}/schedule`)
    await call('PATCH', `/api/work-items/${workItem.id}/schedule`, { expectedVersion: version, autoSchedule: true, estimateMin, estimateKind: 'confirmed', minChunkMin: 30 })
  }
}

// Runs of a hook on calendar events, beside the Todo runs the Hooks page already lists: one on the operator's calendar
// and one on a member's (which says whose it is and nothing of what failed). Written at the api step, once the gateway has
// made the table. Times are between the Todo runs the seed has just made, so the two kinds are seen in order.
function seedCalendarHookRuns(repo) {
  const db = openDb(repo)
  try {
    const insert = db.prepare(`INSERT INTO calendar_hook_runs (id, hook_id, event, owner, payload_digest, action, status, chain, started_at, ended_at, error)
      VALUES (?, 'calendar-watch', ?, ?, 'fixture', 'command', ?, '[]', ?, ?, ?)`)
    const ago = (seconds) => new Date(Date.now() - seconds * 1000).toISOString()
    insert.run('chf_fixture00001', 'calendar.busy_changed', '@operator', 'ok', ago(0), ago(0), null)
    insert.run('chf_fixture00002', 'calendar.block_changed', 'user:member-fixture', 'error', ago(0), ago(0), 'the action failed (its message is not shown for a member\'s calendar)')
  } finally {
    db.close()
  }
}

if (mode === 'db') seedDb(third)
else if (mode === 'api') await seedApi(third, fourth)
else throw new Error(`unknown mode ${mode}`)
