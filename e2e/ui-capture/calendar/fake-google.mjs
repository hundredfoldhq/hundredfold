// A stand-in for Google's token and Calendar endpoints, loaded into the sandbox gateway with `node --import`. Nothing
// here reaches the network. It remembers calendars and events for as long as the gateway runs.
//
// The code a connection was made with decides how the account behaves from then on: one that starts with `failing` has
// every event read refused, and one that starts with `expired` has its grant taken back, each after a first good sync.
const SCOPES = ['calendar.app.created', 'calendar.calendarlist.readonly', 'calendar.events.readonly', 'calendar.events.owned']
  .map((scope) => `https://www.googleapis.com/auth/${scope}`).join(' ')
const DAY = 86_400_000

const accounts = new Map()
const day = (offset) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10)
const at = (offset, time) => ({ dateTime: `${day(offset)}T${time}:00Z` })
const whole = (offset) => ({ date: day(offset) })

/** One account: its calendars, and the events on them. The part of the code after its mode names it. */
function makeAccount(mode, who) {
  const PRIMARY = `${who}@example.com`
  const OWN = { organizer: { self: true } }
  const THEIRS = { organizer: { email: 'host@example.com' }, attendees: [{ email: 'host@example.com' }, { email: PRIMARY, self: true, responseStatus: 'accepted' }] }
  const account = { mode, primary: PRIMARY, seq: 0, wrong: false, made: 0, calendars: new Map() }
  const calendar = (id, summary, accessRole, primary = false) => account.calendars.set(id, { id, summary, accessRole, primary, events: new Map() })
  const event = (calendarId, id, summary, [start, end], more) => account.calendars.get(calendarId).events.set(id, {
    id, status: 'confirmed', seq: ++account.seq, updated: new Date().toISOString(), body: { summary, start, end, ...more },
  })
  calendar(PRIMARY, 'Sample calendar', 'owner', true)
  calendar('team@group.example.com', 'Team events and company-wide holidays', 'reader')
  event(PRIMARY, 'standup', 'Stand-up', [at(0, '09:00'), at(0, '09:15')], THEIRS)
  event(PRIMARY, 'standup2', 'Stand-up', [at(1, '09:00'), at(1, '09:15')], THEIRS)
  event(PRIMARY, 'partner', 'Partner call', [at(0, '13:00'), at(0, '14:00')], THEIRS)
  event(PRIMARY, 'outline', 'Draft the keynote outline', [at(1, '13:30'), at(1, '14:30')], OWN)
  event(PRIMARY, 'planning', 'Quarterly planning with every department lead in one room', [at(2, '10:00'), at(2, '12:00')], THEIRS)
  event(PRIMARY, 'free', 'Optional lunch talk', [at(2, '12:30'), at(2, '13:15')], { ...THEIRS, transparency: 'transparent' })
  event(PRIMARY, 'venue', 'Walk round the venue', [at(2, '16:00'), at(2, '16:45')], OWN)
  event(PRIMARY, 'offsite', 'Team offsite', [whole(2), whole(4)], THEIRS)
  event('team@group.example.com', 'fair', 'Open day', [at(1, '15:00'), at(1, '16:00')], { organizer: { email: 'events@example.com' } })
  return account
}

const view = ({ id, status, seq, updated, body }) => (status === 'cancelled' ? { id, status } : { id, status, etag: `"${seq}"`, updated, ...body })
const refused = (status, reason) => ({ status, body: { error: { code: status, errors: [{ reason }] } } })
/** Nulls clear a field, as Google's patch reads them. */
const applied = (body, { id: _id, status: _status, ...patch }) => ({ ...body, ...Object.fromEntries(Object.entries(patch).map(([key, value]) =>
  [key, key === 'start' || key === 'end' ? Object.fromEntries(Object.entries(value).filter(([, part]) => part !== null)) : value])) })

function listEvents(account, calendar, url) {
  // The first sync reads a calendar from the start; a read that goes on from there is when the account goes wrong.
  if (url.searchParams.get('syncToken')) account.wrong = true
  if (account.mode === 'failing' && account.wrong) return refused(403, 'forbidden')
  const since = Number(url.searchParams.get('syncToken')?.slice(1) ?? -1)
  const items = [...calendar.events.values()].filter((event) => event.seq > since && (since >= 0 || event.status !== 'cancelled')).map(view)
  return { body: { items, nextSyncToken: `s${account.seq}` } }
}

function writeEvent(account, calendar, method, eventId, json) {
  const touch = (event) => Object.assign(event, { seq: ++account.seq, updated: new Date().toISOString() })
  if (method === 'POST') {
    if (calendar.events.has(json.id)) return refused(409, 'duplicate')
    calendar.events.set(json.id, touch({ id: json.id, status: 'confirmed', body: applied({}, json) }))
    return { body: view(calendar.events.get(json.id)) }
  }
  const event = calendar.events.get(eventId)
  if (!event) return refused(404, 'notFound')
  if (method === 'GET') return { body: view(event) }
  if (method === 'DELETE') { touch(Object.assign(event, { status: 'cancelled' })); return { status: 204 } }
  touch(Object.assign(event, { status: 'confirmed', body: applied(event.body, json) }))
  return { body: view(event) }
}

function calendarApi(account, url, method, json) {
  const [first, calendarId, events, eventId] = url.pathname.split('/').slice(3).map(decodeURIComponent)
  if (first === 'users') {
    return { body: { items: [...account.calendars.values()].map(({ id, summary, accessRole, primary }) =>
      ({ id, summary, accessRole, primary, ...(accessRole === 'owner' && !primary ? { dataOwner: account.primary } : {}) })) } }
  }
  if (!events && method === 'POST') {
    const id = `made-${++account.made}@group.calendar.google.com`
    account.calendars.set(id, { id, summary: json.summary, accessRole: 'owner', primary: false, events: new Map() })
    return { body: { id } }
  }
  if (!events) return account.calendars.delete(calendarId) ? { status: 204 } : refused(404, 'notFound')
  const calendar = account.calendars.get(calendarId)
  if (!calendar) return refused(404, 'notFound')
  return eventId || method !== 'GET' ? writeEvent(account, calendar, method, eventId, json) : listEvents(account, calendar, url)
}

/** The account's key travels as its access and refresh token. A grant that is to expire is given a token that does at once. */
function tokens(form) {
  const key = form.get('code') ?? form.get('refresh_token')
  const [mode, who] = key.split('-')
  if (!accounts.has(key)) accounts.set(key, makeAccount(mode, who))
  const account = accounts.get(key)
  if (mode === 'expired' && form.get('grant_type') === 'refresh_token' && account.wrong) return { status: 400, body: { error: 'invalid_grant' } }
  return { body: { access_token: key, refresh_token: key, expires_in: mode === 'expired' ? 1 : 3600, scope: SCOPES, token_type: 'Bearer' } }
}

function answer(url, init) {
  if (url.hostname === 'oauth2.googleapis.com') return tokens(new URLSearchParams(String(init.body)))
  const account = accounts.get(new Headers(init.headers).get('authorization')?.replace(/^Bearer /, ''))
  if (!account) return refused(401, 'authError')
  return calendarApi(account, url, init.method ?? 'GET', init.body ? JSON.parse(String(init.body)) : undefined)
}

const realFetch = globalThis.fetch
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input instanceof Request ? input.url : String(input))
  if (!/(^|\.)google(apis)?\.com$/.test(url.hostname)) return realFetch(input, init)
  const { status = 200, body } = answer(url, init)
  return new Response(status === 204 ? null : JSON.stringify(body ?? {}), { status })
}
