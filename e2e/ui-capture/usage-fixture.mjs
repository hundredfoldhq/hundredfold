// What `GET /api/usage/analytics` answers (packages/hundredfold/src/shared/usage-analytics-wire.ts), made up for the
// Token analytics captures: neutral names, and the shape of a real Claude day, where cache reads are over 95% of the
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
    }
  })
}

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
  }
}

/** Each key takes half what the one before it did: a ranking with a clear order. */
function groupsOf(keys, totals) {
  return keys.map((key, rank) => {
    const part = (value) => Math.round(value * 0.5 ** (rank + 1))
    const { input, output, cacheRead, cacheWrite } = totals.tokens
    return { key, tokens: kinds(part(input), part(output), part(cacheRead), part(cacheWrite)), cost: Number(part(totals.cost ?? 0).toFixed(2)), turns: part(totals.turns), turnsWithoutTokens: 0 }
  })
}

/** `scenario`: data (a month of days), dense (long model names, the buckets the range asks for) or empty. */
export function usageAnswer(url, scenario = 'data') {
  const params = new URL(url, 'http://sandbox').searchParams
  const from = params.get('from')
  const to = params.get('to')
  const bucket = params.get('bucket') || 'day'
  const models = scenario === 'dense' ? LONG_MODELS : SHORT_MODELS
  const empty = scenario === 'empty'
  const buckets = bucketRows(from, to, bucket, empty)
  const totals = totalsOf(buckets, empty)
  return {
    range: { from, to, timeZone: params.get('tz') || 'UTC', bucket },
    tokensSince: empty ? null : '2026-12-01T09:00:00.000Z',
    totals,
    buckets,
    byEngine: empty ? [] : groupsOf(['claude', 'codex'], totals),
    byModel: empty ? [] : groupsOf(models, totals),
    options: empty
      ? { engine: [], model: [], employee: [], department: [], source: [] }
      : { engine: ['claude', 'codex'], model: models, employee: ['__none__', 'analyst', 'builder'], department: ['__none__', 'platform'], source: ['agent', 'cron', 'todo', 'web'] },
  }
}
