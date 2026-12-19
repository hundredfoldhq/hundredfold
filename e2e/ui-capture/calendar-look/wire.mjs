// The fortnight the calendar's mock-ups draw (docs/design/hero-theme/mockups, calendar-kit/data.mjs), as the gateway would send
// it, so that the app and the mock-up can be laid side by side over the same days. Everything in it is invented. Today is
// Tuesday 6 October 2026, 10:40, wherever the browser is.
import { BOARDS, DAYS, MONTH_DUE, MONTH_EXTRA, MONTH_OFF, UNSCHEDULED, freeMinutes } from '../../../docs/design/hero-theme/mockups/concepts/calendar-kit/data.mjs'

const YEAR = 2026
const MONTH = 9
export const NOW = new Date(YEAR, MONTH, 6, 10, 40)
const ZONE = Intl.DateTimeFormat().resolvedOptions().timeZone

const iso = (day, minute, month = MONTH) => new Date(YEAR, month, day, 0, minute).toISOString()
const pad = (n) => String(n).padStart(2, '0')
const date = (day, month = MONTH) => `${YEAR}-${pad(month + 1)}-${pad(day)}`
const minutes = (text) => Number(text.split(':')[0]) * 60 + Number(text.split(':')[1])

const HUE = { studio: 1, support: 2, research: 3, personal: 0 }
const PREFIX = { studio: 'STU', support: 'SUP', research: 'RSH', personal: 'MEE' }
const boards = Object.entries(BOARDS).map(([slug, displayName]) => ({ slug, displayName, hue: HUE[slug], ...(slug === 'personal' ? { personal: true } : {}) }))

let next = 100
const ids = new Map()
/** One number for a Todo, however many blocks it has. */
const idOf = (title, board, known) => {
  const key = `${board} ${title}`
  if (!ids.has(key)) ids.set(key, known?.replace(/^ME-/, 'MEE-') ?? `${PREFIX[board]}-${(next += 1)}`)
  return ids.get(key)
}

const block = (day, item, month = MONTH) => ({
  id: `wb_${month}_${day}_${item.start}_${item.title.length}`, board: item.board, todoId: idOf(item.title, item.board, item.todo), title: item.title,
  start: iso(day, item.start, month), end: iso(day, item.end, month), source: 'placer', pinned: item.pinned === true,
  doneMin: item.done ? item.end - item.start : 0, deadlineState: item.risk ? 'will_miss' : null,
  estimateMin: item.guess ? 45 : null, estimateKind: item.guess ? 'suggested' : null, private: false, reason: 'The first free time that suits it',
})
const external = (day, item, month = MONTH) => ({
  id: `ev_${month}_${day}_${item.start}`, calendarId: 'main', eventId: `e${day}${item.start}`, title: item.title, start: iso(day, item.start, month), end: iso(day, item.end, month),
  allDay: false, busy: true, ignored: false, calendarIgnored: false, editable: true,
})
const busy = (day, item) => {
  const span = { start: iso(day, item.start), end: iso(day, item.end) }
  const kind = { fixed: 'event', off: 'unavailable', block: 'block' }[item.kind]
  return {
    id: `busy_${day}_${item.start}`, kind, title: kind === 'block' ? null : item.title, note: item.note ?? null, ...span, allDay: false,
    repeat: item.repeat ? { freq: 'weekly', interval: 1 } : null, bufferBeforeMin: null, bufferAfterMin: null, seriesStart: span.start, seriesEnd: span.end,
  }
}

const SERIES = { 'Morning walk': 'ser_morning', 'Evening walk': 'ser_evening', 'Water the plants': 'ser_plants' }
const preview = (day, title, span) => ({
  seriesId: SERIES[title], board: 'personal', date: date(day), start: span ? iso(day, span.start) : null, end: span ? iso(day, span.end) : null, title, private: false,
})
/** @param {number} day @param {{ title: string, board: string, time?: string, late?: boolean, planned?: string }} item */
const deadline = (day, { title, board, time, late, planned }) => ({
  todoId: idOf(title, board), board, title, dueAt: time ? iso(day, minutes(time)) : `${date(day)}T00:00:00.000Z`, dateOnly: !time, kind: 'soft', state: late ? 'will_miss' : 'on_track',
  employee: null, nextBlock: planned ? iso(day, minutes(planned.slice(0, 5))) : null,
})

const CLOSED = new Set(['sat', 'sun'])
const weekly = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].filter((day) => !CLOSED.has(day)).map((day) => [day, [['09:00', '18:00']]]))
const schedules = [{ id: 'work', name: 'Work hours', timeZone: null, weekly }]

/** The days of the month outside the fortnight, which have lines and no hours of their own. */
function monthOnly() {
  const out = { blocks: [], external: [] }
  for (const [key, items] of Object.entries(MONTH_EXTRA)) {
    const month = key.endsWith('s') ? MONTH - 1 : key.endsWith('n') ? MONTH + 1 : MONTH
    for (const item of items) {
      const start = minutes(item.time)
      const timed = { ...item, start, end: start + 60 }
      if (item.kind === 'work') out.blocks.push(block(parseInt(key, 10), timed, month))
      else out.external.push(external(parseInt(key, 10), timed, month))
    }
  }
  return out
}

const dayItems = (kinds, make) => DAYS.flatMap((day) => day.items.filter((item) => kinds.includes(item.kind)).map((item) => make(day.n, item)))
const load = (day) => {
  const free = freeMinutes(day)
  return { date: date(day.n), freeMin: day.closed ? 0 : 300, plannedMin: day.closed ? 0 : 300 - free, loadPercent: 80, level: free < 0 ? 'over' : 'ok' }
}
const dayOff = (day) => ({ date: date(day), kind: 'off', ranges: [], reason: null })

const monthDue = Object.entries(MONTH_DUE).filter(([day]) => !DAYS.some((other) => other.key === day)).flatMap(([day, titles]) => titles.map((title) => deadline(Number(day), { title, board: 'studio' })))

/** `GET /api/calendar`, with `patch` over it. */
export function calendar(patch = {}) {
  const rest = monthOnly()
  return {
    owner: '@operator', timeZone: ZONE, from: iso(-3, 0), to: iso(38, 0), schedules, boards, overrides: [...MONTH_OFF].map((day) => dayOff(Number(day))),
    busy: dayItems(['fixed', 'off', 'block'], busy), external: [...dayItems(['event'], external), ...rest.external], blocks: [...dayItems(['work'], block), ...rest.blocks],
    deadlines: [...DAYS.flatMap((day) => day.deadlines.map((item) => deadline(day.n, item))), ...monthDue],
    previews: DAYS.flatMap((day) => [
      ...day.items.filter((item) => item.kind === 'preview').map((item) => preview(day.n, item.title, item)),
      ...day.anytime.filter((item) => !item.real).map((item) => preview(day.n, item.title)),
    ]),
    // Past their deadline, whatever days are read. The first fell due in an earlier year, so its date says the year, and has no time planned. The second is planned for Thursday (its block is on that day below); the repeat, a Todo
    // that has none, is the one row of the Weekly review's Todos (SERIES_REPLY's `weekly review`).
    overdue: [{
      todoId: idOf('Renew the office lease', 'personal'), board: 'personal', title: 'Renew the office lease', dueAt: iso(30, 17 * 60, MONTH - 13), dateOnly: false, kind: 'hard', state: 'missed',
      employee: null, nextBlock: null,
    }, {
      todoId: idOf('Send the supplier forms', 'support'), board: 'support', title: 'Send the supplier forms', dueAt: iso(2, 17 * 60), dateOnly: false, kind: 'soft', state: 'missed',
      employee: null, nextBlock: iso(8, 16 * 60 + 15),
    }],
    unscheduled: UNSCHEDULED.map(({ title, todo, board, why }) => ({
      todoId: idOf(title, board, todo), board, title, dueAt: null, estimateKind: 'confirmed', remainingMin: why.startsWith('Needs') ? null : 45, reason: why.startsWith('Its sprint') ? 'sprint_not_started' : null,
    })),
    atRisk: [{ kind: 'deadline', board: 'studio', todoId: idOf('Prepare the quarterly report', 'studio', 'STU-22'), title: 'Prepare the quarterly report', state: 'will_miss', shortfallMin: 60, dueAt: iso(8, 16 * 60) }],
    days: DAYS.map(load),
    lastRun: { id: 'run_1', trigger: 'hourly', status: 'applied', failReason: null, startedAt: iso(6, 638), endedAt: iso(6, 639), changeCount: 0 },
    sync: { connected: true, lastSyncAt: iso(6, 637), status: 'ok', lastError: null }, changedSinceSeen: [], enabled: true, nextRunAt: iso(6, 698), ...patch,
  }
}

const moved = (title, board, from, to, reason) => ({
  kind: 'moved', blockId: `wb_${title.length}`, todoId: idOf(title, board), board, title, start: iso(...to), end: iso(to[0], to[1] + 60), from: { start: iso(...from), end: iso(from[0], from[1] + 60) },
  reason, actor: 'run:run_1', at: iso(6, 638),
})
/** Three blocks moved, as the status button says. */
export const MOVED = {
  lastRun: { id: 'run_1', trigger: 'sync', status: 'applied', failReason: null, startedAt: iso(6, 638), endedAt: iso(6, 639), changeCount: 3 },
  changedSinceSeen: [
    moved('Rewrite the help macros', 'support', [6, 840], [7, 945], 'A call was added'),
    moved('Book the offsite trains', 'personal', [6, 915], [6, 945], null),
    moved('Write up the pricing interviews', 'research', [7, 600], [7, 570], null),
  ],
}

/** A day off with a name, and Google access that has expired. */
export const AWAY = (() => {
  const { busy: rest, sync } = calendar()
  const span = { start: iso(8, 0), end: iso(9, 0) }
  const away = { id: 'busy_away', kind: 'unavailable', title: 'Half-term', note: null, ...span, allDay: true, repeat: null, bufferBeforeMin: null, bufferAfterMin: null, seriesStart: span.start, seriesEnd: span.end }
  return { busy: [...rest, away], sync: { ...sync, status: 'auth_expired', lastError: 'Google access has expired or was removed.' } }
})()

/** Quarter hours one after another, beside a longer block and over blocked time. */
export const SHORT = (() => {
  const { blocks, busy: rest } = calendar()
  const quarter = (at, title, board) => block(8, { kind: 'work', start: at, end: at + 15, title, board })
  return {
    busy: [...rest, busy(8, { kind: 'block', start: 1200, end: 1380, note: 'Nothing new in the evening' })],
    blocks: [...blocks, block(8, { kind: 'work', start: 1170, end: 1260, title: 'A longer block', board: 'studio' }), quarter(1200, 'Reply to the venue', 'support'), quarter(1215, 'Check the total', 'research'), quarter(1230, 'Send the receipt', 'personal'), quarter(1320, 'Water the plants', 'support')],
  }
})()

/** A meeting and time away that work planned later lies over. */
export const OVER = (() => {
  const { blocks, busy: rest, external: events } = calendar()
  const work = (day, start, end, title, board) => block(day, { kind: 'work', start, end, title, board })
  return {
    busy: [...rest, busy(9, { kind: 'off', start: 1110, end: 1155, title: 'Dentist' })],
    external: [...events, external(8, { start: 1110, end: 1200, title: 'Evening call' })],
    blocks: [...blocks, work(8, 1140, 1230, 'Write up the call', 'studio'), work(9, 1140, 1170, 'Call the supplier', 'support')],
  }
})()

/** What real days hold and the mock-ups do not: long titles, many things at once, whole-day events, and a block kept where a
 *  meeting landed on it. */
export const FULL = (() => {
  const { blocks, external: events, ...rest } = calendar()
  const work = (day, [from, to], title, board, more = {}) => block(day, { kind: 'work', start: from * 60, end: to * 60, title, board, ...more })
  const meeting = (day, from, to, title) => external(day, { start: from * 60, end: to * 60, title })
  const clash = work(7, [13.5, 15.5], 'Write the onboarding guide for every new starter in the first quarter', 'studio', { pinned: true })
  const many = ['Read the notes', 'Reply to the supplier', 'Check the totals', 'Update the plan', 'Call the venue', 'Draft the agenda', 'Sort the receipts', 'Book the room']
  const boardNames = ['studio', 'support', 'research', 'personal']
  const wholeDay = (day, title) => ({ ...external(day, { start: 0, end: 1440, title }), id: `all_${title.length}`, allDay: true, start: iso(day, 0), end: iso(day + 1, 0) })
  return {
    ...rest, deadlines: [...rest.deadlines, deadline(9, { title: 'A deadline whose title goes on for longer than any column', board: 'support', time: '12:00' })],
    blocks: [...blocks.filter(({ start }) => ![iso(7, 810), iso(9, 810)].includes(start)), clash, ...many.map((title, index) => work(8, [18 + index * 0.25, 21], title, boardNames[index % 4])),
      work(9, [13.5, 14.5], 'Prepare the quarterly report with figures from every department', 'research')],
    external: [...events, meeting(7, 13.75, 14.75, 'Quarterly business review with the whole leadership team'), wholeDay(7, 'Company offsite'), wholeDay(10, 'Bank holiday')],
    atRisk: [...rest.atRisk, { kind: 'conflict', board: 'studio', todoId: clash.todoId, title: clash.title, blockId: clash.id, with: { kind: 'external' } }],
  }
})()

const series = (title, fixedTime, periodStart) => ({
  id: SERIES[title], owner: '@operator', board: 'personal', template: { title, estimateMin: fixedTime ? 30 : 10 }, rule: { freq: 'daily', interval: 1 }, fixedTime, kind: 'skippable', stackLimit: 3, leadMin: 720,
  startsOn: date(1), endsOn: null, paused: false, openCount: 1, overdueCount: 0, atRisk: null, problem: null, private: false, nextPeriod: date(7), version: 1,
  occurrences: periodStart ? [{ seriesId: SERIES[title], periodStart, todoId: fixedTime ? 'MEE-40' : 'MEE-41', dueAt: iso(6, 1439), outcome: null, closedAt: null, status: 'backlog' }] : [],
})
export const SERIES_REPLY = {
  owner: '@operator', series: [series('Morning walk', '07:30'), series('Evening walk', '18:30', date(6)), series('Water the plants', null, date(6))],
  boards: boards.map(({ slug, displayName, personal }) => ({ slug, displayName, ...(personal ? { personal } : {}) })),
}

export const SETTINGS = { owner: '@operator', enabled: true, timeZone: ZONE, defaultScheduleId: 'work', schedules, configPath: 'calendar.md', configProblems: [], runsHeld: null }

/** What is read of the Todo behind an opened block. */
export const todoSchedule = (todoId) => ({
  todoId, owner: '@operator', estimateMin: 345, estimateKind: 'confirmed', progressMin: 70, remainingMin: 275, autoSchedule: true, minChunkMin: null, noChunks: false, dailyCapMin: null,
  scheduleId: null, deadlineKind: 'soft', fixedStart: null, fixedDurationMin: null, deadlineState: 'on_track', riskReason: null, planned: null, repeat: null, version: 1,
})

/** The Agenda's own days: what it draws that the grid's fortnight does not, an all-day event on Monday the 12th and a repeat that was skipped this morning. */
export const AGENDA = (() => {
  const { external: events, blocks, unscheduled } = calendar()
  // The Weekly review's oldest Todo has no time, so the server lists it as needing some, which is what the repeat's row offers Place for.
  const review = { todoId: 'MEE-60', board: 'personal', title: 'Weekly review', dueAt: iso(5, 0), estimateKind: 'confirmed', remainingMin: 45, reason: null }
  const wholeDay = (day, title) => ({ ...external(day, { start: 0, end: 1440, title }), id: `all_${title.length}`, allDay: true, start: iso(day, 0), end: iso(day + 1, 0) })
  return { external: [...events, wholeDay(12, 'School holiday starts')], blocks, unscheduled: [...unscheduled, review] }
})()

/** A must-do repeat with two Todos overdue, which is one row of the Agenda's Overdue. */
export const WEEKLY_REVIEW = {
  id: 'ser_review', owner: '@operator', board: 'personal', template: { title: 'Weekly review', estimateMin: 45 }, rule: { freq: 'weekly', interval: 1, days: ['sun'] }, fixedTime: null, kind: 'must_do',
  stackLimit: 3, leadMin: 720, startsOn: date(1), endsOn: null, paused: false, openCount: 2, overdueCount: 2, atRisk: null, problem: null, private: false, nextPeriod: date(11), version: 1,
  occurrences: [
    { seriesId: 'ser_review', periodStart: date(4), todoId: 'MEE-60', dueAt: iso(4, 1439), outcome: null, closedAt: null, status: 'backlog' },
    { seriesId: 'ser_review', periodStart: date(5), todoId: 'MEE-61', dueAt: iso(5, 1439), outcome: null, closedAt: null, status: 'backlog' },
  ],
}
export const AGENDA_SERIES = { ...SERIES_REPLY, series: [...SERIES_REPLY.series, WEEKLY_REVIEW] }
