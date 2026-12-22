// The company's Tuesday morning: its Todos, chats, decisions and the owner's calendar, made through the gateway's routes.
import fs from 'node:fs'
import { createRequire } from 'node:module'
import path from 'node:path'
import { clientFor, operatorHeaders, sessionHeaders, until } from '../ui-capture/calendar/client.mjs'
import { CHATS, DAY, LABELS, LETTER_DECISION, MY_TIME, MY_WEEK, SPRINT, TODOS } from './company.mjs'

/** What the shots need to know, kept in the instance: never printed where a shot could show it. */
export function remember(home, facts) {
  const file = path.join(home, 'site-shots.json')
  const known = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : {}
  fs.writeFileSync(file, JSON.stringify({ ...known, ...facts }, null, 2))
}

/** Waits until a chat has had `turns` answers and is at rest. */
export const answered = (call, id, turns = 1) => until('the answer', async () => {
  const session = await call('GET', `/api/sessions/${id}`)
  return session.status === 'idle' && (session.messages ?? []).filter((message) => message.role === 'assistant').length >= turns
}, 90_000)

/** Starts a chat with an agent, waits for the answer and names it. */
export async function chat(call, employee, prompt, title) {
  const { id } = await call('POST', '/api/sessions', { prompt, employee })
  await answered(call, id)
  if (title) await call('PUT', `/api/sessions/${id}`, { title })
  return id
}

const day = (n) => `${DAY.slice(0, 8)}${String(n).padStart(2, '0')}`

async function board(call) {
  const ids = {}
  for (const [name, color] of Object.entries(LABELS)) await call('POST', '/api/labels', { name, color })
  for (const todo of TODOS) {
    const { workItem } = await call('POST', '/api/work-items', {
      title: todo.title, department: todo.department, priority: todo.priority,
      ...(todo.body ? { body: todo.body } : {}), ...(todo.labels ? { labels: todo.labels } : {}),
      ...(todo.under ? { parentId: ids[todo.under] } : {}), ...(todo.due ? { dueAt: day(todo.due) } : {}),
    })
    ids[todo.key] = workItem.id
    await call('POST', `/api/work-items/${workItem.id}/assign`, { assignee: todo.agent })
  }
  const { sprint } = await call('POST', '/api/sprints', { name: SPRINT.name, goal: SPRINT.goal })
  for (const key of SPRINT.holds) await call('PUT', `/api/work-items/${ids[key]}/sprint`, { sprint: sprint.id })
  await call('POST', `/api/sprints/${sprint.id}/start`)
  return ids
}

/** Puts a Todo in its column, the way it gets there: an agent works on it, hands it over, or is held up. */
async function settle(call, as, todo, id) {
  const status = (body, headers) => call('POST', `/api/work-items/${id}/status`, body, headers)
  const working = todo.running || todo.status === 'in_review'
  if (working) {
    const task = `${todo.running ? 'Carry on with' : 'Finish'} this Todo: ${todo.title}.`
    const { sessionId } = await call('POST', '/api/delegations', { employee: todo.agent, workItemId: id, task })
    await call('PUT', `/api/sessions/${sessionId}`, { title: todo.title })
    if (todo.status !== 'in_review') return null
    await status({ status: 'in_review', note: todo.note }, await as(sessionId))
    await answered(call, sessionId) // a turn that ended later would put its chat back at the top of the list
    return sessionId
  }
  if (todo.waits) await call('POST', `/api/work-items/${id}/comments`, { body: todo.waits })
  if (todo.waits || todo.status === 'done') await status({ status: todo.status })
  return null
}

/** Settles the whole board, and returns the chats of what was handed over: only what is still at work stays at the top of the list. */
async function columns(call, as, ids) {
  const finished = []
  for (const todo of TODOS) finished.push(await settle(call, as, todo, ids[todo.key]))
  return finished.filter((id) => id !== null)
}

const start = async (call, list) => Object.fromEntries(await Promise.all(list.map(async ({ key, agent, ask, title }) => [key, await chat(call, agent, ask, title)])))

async function chats(call, as) {
  const early = await start(call, CHATS.filter((one) => one.first))
  // From here the studio account answers with its limit, until its reset in the afternoon.
  fs.writeFileSync(path.join(String(process.env.DEMO_ROOT), 'limited.json'), JSON.stringify({ '.claude-studio': Date.parse(`${DAY}T14:00:00Z`) / 1000 }))
  const ids = { ...early, ...await start(call, CHATS.filter((one) => !one.first)) }
  for (const { key, decision } of CHATS) if (decision) await call('POST', '/api/decisions', decision, await as(ids[key]))
  return ids
}

/** The newsletter waits on an answer: its writer, at work on the Todo, asks there and leaves it blocked. */
async function askAboutTheLetter(call, as, todo) {
  const { sessionId } = await call('POST', '/api/delegations', { employee: 'news-quill', workItemId: todo, task: 'Draft the spring launch newsletter.' })
  await call('POST', '/api/decisions', { ...LETTER_DECISION, workItemId: todo }, await as(sessionId))
  await call('POST', `/api/work-items/${todo}/status`, { status: 'blocked' })
  await answered(call, sessionId)
  return sessionId
}

async function myWeek(call) {
  await call('PATCH', '/api/calendar/settings', { enabled: true, timeZone: 'Europe/London' })
  for (const time of MY_TIME) await call('POST', '/api/calendar/busy', time)
  const { department: personal } = await call('GET', '/api/boards/personal')
  for (const { title, department = personal, minutes, due, priority, at } of MY_WEEK) {
    const { workItem } = await call('POST', '/api/work-items', { title, department, ...(priority ? { priority } : {}), ...(due ? { dueAt: day(due) } : {}) })
    const { version } = await call('GET', `/api/work-items/${workItem.id}/schedule`)
    const plan = at ? { fixedStart: at, fixedDurationMin: minutes } : { autoSchedule: true, estimateMin: minutes, estimateKind: 'confirmed', minChunkMin: 45 }
    await call('PATCH', `/api/work-items/${workItem.id}/schedule`, { expectedVersion: version, ...plan })
  }
}

/** The chats were all made in the last half minute: moves each one back by its minutes, so that the list reads like a morning. */
export function moveBack({ home, repo }, minutesBack) {
  const db = new (createRequire(path.join(repo, 'packages/hundredfold/package.json'))('better-sqlite3'))(path.join(home, 'sessions', 'registry.db'))
  for (const [id, minutes] of minutesBack) {
    const back = minutes * 60_000
    db.prepare('UPDATE messages SET timestamp = timestamp - ? WHERE session_id = ?').run(back, id)
    const { created_at, last_activity } = db.prepare('SELECT created_at, last_activity FROM sessions WHERE id = ?').get(id)
    const earlier = (at) => new Date(Date.parse(at) - back).toISOString()
    db.prepare('UPDATE sessions SET created_at = ?, last_activity = ? WHERE id = ?').run(earlier(created_at), earlier(last_activity), id)
  }
  db.close()
}

/** A usage reading's age is its file's, which the real clock stamped: it gets the company's time. */
async function freshReadings(home, call) {
  const dir = path.join(home, 'tmp/engine-limits/claude')
  for (const name of fs.readdirSync(dir)) fs.utimesSync(path.join(dir, name), new Date(), new Date())
  await call('POST', '/api/engine-limits/refresh', {})
}

export async function seedDay({ home, repo, baseUrl }) {
  const call = clientFor(baseUrl, operatorHeaders(home))
  const as = (sessionId) => sessionHeaders({ home, repo }, sessionId)
  const [todos, sessions] = await Promise.all([board(call), chats(call, as), myWeek(call)])
  const handedOver = await columns(call, as, todos)
  handedOver.push(await askAboutTheLetter(call, as, todos.letter))
  moveBack({ home, repo }, [...Object.values(sessions).map((id, i) => [id, 17 * (i + 1)]), ...handedOver.map((id, i) => [id, 17 * (i + 1) + 8])])
  await freshReadings(home, call)
  const terminal = await call('POST', '/api/terminals', { hostId: 'local' })
  remember(home, { todos, chats: sessions, terminal: terminal.id })
}
