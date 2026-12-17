// What `GET /api/usage/analytics` answers (packages/hundredfold/src/shared/usage-analytics-wire.ts), made up for the
// Statistics captures: neutral names, and the shape of a real Claude day, where cache reads are over 95% of the
// tokens and the rest are slivers beside them. A screen reads the range, bucket and zone it was asked for, so the
// screen and the fixture agree on what is on show.

const DAY_MS = 86_400_000
const ms = (iso) => Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, Number(iso.slice(8, 10)))
const iso = (value) => new Date(value).toISOString().slice(0, 10)
const addDays = (day, n) => iso(ms(day) + n * DAY_MS)
const weekStart = (day) => addDays(day, -((new Date(ms(day)).getUTCDay() + 6) % 7))

function starts(from, to, bucket) {
  const out = []
  let at = from
  while (at <= to) {
    out.push(at)
    if (bucket === 'day') at = addDays(at, 1)
    else if (bucket === 'week') at = addDays(weekStart(at), 7)
    else {
      const [year, month] = [Number(at.slice(0, 4)), Number(at.slice(5, 7))]
      at = `${month === 12 ? year + 1 : year}-${String(month === 12 ? 1 : month + 1).padStart(2, '0')}-01`
    }
  }
  return out
}
function endOf(start, bucket, to) {
  const last = bucket === 'day' ? start : bucket === 'week' ? addDays(start, 6) : iso(Date.UTC(Number(start.slice(0, 4)), Number(start.slice(5, 7)), 0))
  return last > to ? to : last
}
const kinds = (input, output, cacheRead, cacheWrite) => ({ input, output, cacheRead, cacheWrite, total: input + output + cacheRead + cacheWrite })

const LONG_MODELS = [
  'provider/experimental-reasoning-model-with-a-very-long-identifier-2026-12-01-preview',
  'claude-opus-5-5',
  'claude-sonnet-5-5',
  'another-provider/instruction-tuned-mixture-of-experts-large-0613',
  'claude-haiku-5-5',
  'gpt-codex-latest',
]
const SHORT_MODELS = ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']

function bucketRows(from, to, bucket, empty) {
  return starts(from, to, bucket).map((start, index) => {
    const wave = empty ? 0 : 1 + ((index * 7) % 5) + (index % 11 === 0 ? 4 : 0)
    const total = wave * 900_000
    const cacheRead = Math.round(total * 0.965)
    const rest = total - cacheRead
    return {
      start,
      end: endOf(start, bucket, to),
      tokens: kinds(Math.round(rest * 0.2), Math.round(rest * 0.62), cacheRead, Math.round(rest * 0.18)),
      cost: empty ? null : Number((wave * 1.9).toFixed(2)),
      turns: wave * 4,
      turnsWithoutTokens: 0,
      sessions: wave * 2,
      activeMs: wave * 14 * 60_000,
      messages: { toAgents: wave * 6, fromAgents: wave * 5 },
      messageKinds: kindCounts(wave, start < KINDS_SINCE.slice(0, 10)),
      problems: { notDelivered: wave % 3, turnError: wave % 4, limitStop: wave % 2 },
      comments: { byOperator: wave, byAgents: wave * 3 },
    }
  })
}

/** When message kinds began to be recorded; the days before it have only messages of no known kind. */
const KINDS_SINCE = '2026-12-05T09:00:00.000Z'
const kindCounts = (wave, before) => before
  ? { operatorToAgent: 0, agentToOperator: 0, agentToAgent: 0, systemToAgent: 0, unrecorded: wave * 11 }
  : { operatorToAgent: wave * 3, agentToOperator: wave * 3, agentToAgent: wave * 4, systemToAgent: wave, unrecorded: 0 }
/** The sum of every field of one group of counts. */
const summed = (rows, group) => Object.fromEntries(Object.keys(rows[0][group]).map((key) => [key, rows.reduce((total, row) => total + row[group][key], 0)]))

function totalsOf(rows, empty) {
  const sum = (pick) => rows.reduce((total, row) => total + pick(row), 0)
  return {
    tokens: kinds(sum((r) => r.tokens.input), sum((r) => r.tokens.output), sum((r) => r.tokens.cacheRead), sum((r) => r.tokens.cacheWrite)),
    cost: empty ? null : Number(sum((r) => r.cost ?? 0).toFixed(2)),
    turns: sum((r) => r.turns),
    turnsWithoutTokens: empty ? 0 : 3,
    sessions: sum((r) => r.sessions),
    activeMs: sum((r) => r.activeMs),
    messages: { toAgents: sum((r) => r.messages.toAgents), fromAgents: sum((r) => r.messages.fromAgents) },
    messageKinds: summed(rows, 'messageKinds'),
    problems: summed(rows, 'problems'),
    comments: summed(rows, 'comments'),
  }
}

/** Each key takes half what the one before it did: a ranking with a clear order. */
function groupsOf(keys, totals, buckets) {
  return keys.map((key, rank) => {
    const share = 0.5 ** (rank + 1)
    return { key, ...spendOf(totals, share), perBucket: perBucketOf(buckets, share, rank) }
  })
}

const MAX_SERIES = 7
// `writes` false is an engine whose provider reports cache hits only (opencode on DeepSeek): its cache writes are 0.
const spendOf = (totals, share, writes = true) => {
  const part = (value) => Math.round(value * share)
  const { input, output, cacheRead, cacheWrite } = totals.tokens
  return { tokens: kinds(part(input), part(output), part(cacheRead), writes ? part(cacheWrite) : 0), cost: Number(part(totals.cost ?? 0).toFixed(2)), turns: part(totals.turns), turnsWithoutTokens: 0 }
}
const perBucketOf = (buckets, share, rank) => (rank >= MAX_SERIES ? null : buckets.map((row) => kinds(...['input', 'output', 'cacheRead', 'cacheWrite'].map((kind) => Math.round(row.tokens[kind] * share)))))

/** Every login: engine, key, share of everything, what Engines calls it (name, host) and the models it ran. Ten, so the split has an Other. */
const LONG_NAME = 'Analytics team shared workstation login with an unreasonably long display name'
const LONG_HOST = 'analyst@build-runner-number-seven.internal.example.invalid'
/** @typedef {[engine: string, key: string, share: number, name: string | null, host: string | null, models: [string, number][]]} Login */
/**
 * @param {string[]} models
 * @param {boolean} dense
 * @returns {Login[]}
 */
function loginsOf(models, dense) {
  const [m1, m2, m3] = models
  return [
    ['claude', 'claude', 0.3, null, null, [[m1, 0.6], [m2, 0.4]]],
    ['claude', 'claude:work', 0.18, dense ? LONG_NAME : 'Work', null, [[m1, 0.5], [m3, 0.5]]],
    ['codex', 'codex', 0.14, null, null, [['gpt-codex-latest', 1]]],
    ['opencode', 'opencode/alpha', 0.09, 'alpha', null, [[m2, 1]]],
    ['claude', 'claude@ci@build-host.example', 0.08, dense ? LONG_NAME : 'CI runner', dense ? LONG_HOST : 'build-host.example', [[m2, 1]]],
    ['opencode', 'opencode/beta', 0.07, 'beta', null, [[m3, 1]]],
    ['opencode', 'opencode/gamma', 0.05, 'gamma', null, [[m3, 1]]],
    ['claude', '__none__', 0.04, null, null, [[m1, 1]]],
    ['opencode', '__none__', 0.03, null, null, [[m2, 1]]],
    ['codex', 'codex@build-host.example', 0.02, null, dense ? LONG_HOST : 'build-host.example', [['gpt-codex-latest', 1]]],
  ]
}

/** What each filter can be set to: everything the answer holds, or nothing for an empty range. */
function optionsOf(empty, logins, models) {
  if (empty) return { engine: [], account: [], model: [], employee: [], department: [], source: [] }
  return {
    engine: ['claude', 'codex', 'opencode'],
    account: [...new Set(logins.map(([, key]) => key))].sort(),
    model: models,
    employee: ['__none__', 'analyst', 'builder'],
    department: ['__none__', 'platform'],
    source: ['agent', 'cron', 'todo', 'web'],
  }
}

/** `scenario`: data (a month of days), dense (long model and account names, the buckets the range asks for) or empty. */
export function usageAnswer(url, scenario = 'data') {
  const params = new URL(url, 'http://sandbox').searchParams
  const from = params.get('from')
  const to = params.get('to')
  const bucket = params.get('bucket') || 'day'
  const models = scenario === 'dense' ? LONG_MODELS : SHORT_MODELS
  const empty = scenario === 'empty'
  const buckets = bucketRows(from, to, bucket, empty)
  const totals = totalsOf(buckets, empty)
  const logins = loginsOf(models, scenario === 'dense')
  const engineShares = ['claude', 'opencode', 'codex'].map((engine) => [engine, logins.filter(([name]) => name === engine).reduce((sum, [, , share]) => sum + share, 0)])
  return {
    range: { from, to, timeZone: params.get('tz') || 'UTC', bucket },
    tokensSince: empty ? null : '2026-12-01T09:00:00.000Z',
    messageKindsSince: KINDS_SINCE,
    totals,
    buckets,
    byEngine: empty ? [] : engineShares.map(([key, share], rank) => ({ key, ...spendOf(totals, share, key !== 'opencode'), perBucket: perBucketOf(buckets, share, rank) })),
    byModel: empty ? [] : groupsOf(models, totals, buckets),
    byAccount: empty
      ? []
      : logins.map(([engine, key, share, , , byModel], rank) => ({
          engine,
          key,
          ...spendOf(totals, share, engine !== 'opencode'),
          perBucket: perBucketOf(buckets, share, rank),
          byModel: byModel.map(([model, part]) => ({ key: model, ...spendOf(totals, share * part, engine !== 'opencode') })),
        })),
    accounts: empty ? [] : logins.filter(([, key]) => key !== '__none__').map(([engine, key, , name, host]) => ({ key, engine, name, host })),
    options: optionsOf(empty, logins, models),
  }
}
