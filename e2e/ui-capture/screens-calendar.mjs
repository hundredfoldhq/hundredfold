// The calendar's shell (specs/013-todo-calendar): the rail section and its sidebar, the calendar's tab, the phone's
// calendar and More sheet, and the calendar-off state. screens.mjs spreads them into SCREENS.
//
// The screens marked `calendar` need a sandbox with the calendar on, which capture-ui.sh seeds when one of them is named.
// `calendar-off` needs the other sandbox, the one every other screen reads, where it is switched off.

import { asMember } from './screens-admin.mjs'

const PLAN_READY = 'Add a step for the changelog'

/** The day, inside `place`. The person's own calendar starts off, and the first of these captures turns it on. */
async function showDay(place) {
  const day = place.getByTestId('time-grid').first()
  const enable = place.getByRole('button', { name: 'Turn on calendar' })
  await day.or(enable).waitFor({ timeout: 10_000 })
  if (await enable.isVisible()) await enable.click()
  await day.waitFor({ timeout: 10_000 })
}

async function openCalendarSection(page) {
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Calendar' }).click()
  await showDay(page.getByRole('complementary', { name: 'Calendar' }))
  await putDown(page)
}

/** Takes the pointer and the focus off the rail, whose label would otherwise cover the sidebar. */
async function putDown(page) {
  await page.mouse.move(700, 450)
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur())
  await page.waitForTimeout(400)
}

const turnOn = (page) => page.getByRole('button', { name: 'Turn calendar on' })
const configFile = (page) => page.getByRole('textbox', { name: 'Config file' })

/** The planning settings show once the person's own calendar is on, which the first of these captures turns on. */
async function openPlanSettings(page) {
  if (await turnOn(page).isVisible()) await turnOn(page).click()
  await configFile(page).waitFor({ timeout: 10_000 })
  await putDown(page)
}

/**
 * An owner account signed in on one browser (the sandbox answers every browser as the operator, with no account), and
 * what the gateway says of which account is the operator's. Two owners, so the choice is real.
 */
const OWNER = { kind: 'operator', user: { id: 'sample-owner', displayName: 'Sample Owner' } }
const OTHER_OWNER = { kind: 'operator', user: { id: 'sample-second', displayName: 'Sample Second' } }
const OWNERS = [{ id: 'sample-owner', displayName: 'Sample Owner' }, { id: 'sample-second', displayName: 'Sample Second' }]
const operatorAccount = (patch) => ({
  accountId: null, lapsed: false, state: 'unset', keptFor: [], choices: OWNERS,
  choice: 'never', chosenBy: null, chosenAt: null, confirmed: false, confirmedAt: null, events: [], secondOwnerBlocked: true, ...patch,
})
/** What confirming would close, as the gateway lists it, with made-up people only. */
const CLOSING = {
  accountId: 'sample-owner',
  otherOwners: [{ id: 'sample-second', displayName: 'Sample Second' }],
  boards: [{ department: 'personal', kind: 'personal', closesTo: 'other-owners' }, { department: 'garden', kind: 'private', closesTo: 'other-owners' }],
  browsers: [{ id: 'd1', name: 'Kitchen tablet', kind: 'remote', lastSeenAt: '2026-12-14T09:30:00.000Z' }],
  connectors: [{ email: 'phone@example.test' }],
  messaging: [{ id: 'telegram', type: 'telegram', answers: '1 account' }],
  chatsActingForNobody: 2,
  resetLinks: 0,
  ownBrowsers: [{ id: 'd2', name: 'Laptop', lastSeenAt: '2026-12-15T09:30:00.000Z' }],
  cannotStop: 'This keeps things private between people who trust each other. An owner runs the company, and so can reach round it: on the gateway\'s machine, in its database or its configuration, or by asking an agent that has a shell to look there. Somebody who sets out to read another person\'s things should be a board member, not an owner.',
}
const asOwnerAccount = (setting, principal = OWNER) => async (page) => {
  await page.route('**/api/auth/state', async (route) => {
    const response = await route.fetch()
    await route.fulfill({ response, json: { ...await response.json(), principal } })
  })
  await page.route('**/api/calendar/operator-account', (route) => route.fulfill({ json: setting }))
  await page.route('**/api/calendar/operator-account/closing**', (route) => route.fulfill({ json: CLOSING }))
}
const CONFIRMED = operatorAccount({
  accountId: 'sample-owner', choice: 'chosen', state: 'merged', confirmed: true, chosenBy: 'user:sample-owner',
  chosenAt: '2026-12-16T09:00:00.000Z', confirmedAt: '2026-12-16T09:00:00.000Z',
  events: [{ id: 2, at: '2026-12-16T09:00:00.000Z', kind: 'confirmed', by: 'user:sample-owner', accountId: 'sample-owner', detail: null }],
})

/** The operator's own account, confirmed, while its own-name calendar is kept for what was typed on it. */
const KEPT = operatorAccount({
  ...CONFIRMED, state: 'kept', keptFor: ['busy time', 'changed days', 'schedules you changed', 'a Google connection'], ownCalendarOn: false,
})

/** What Bring over would do, as the gateway lists it: counts, names and a file, and never a word anybody typed. */
const BRING_OVER_PREVIEW = {
  fingerprint: '0123456789abcdef0123456789abcdef',
  from: 'user:sample-owner',
  moves: {
    calendar_busy_blocks: 4, calendar_busy_kinds: 2, calendar_day_overrides: 2, calendar_schedules: 1, calendar_work_blocks: 1,
    calendar_series: 1, calendar_connections: 1, calendar_external_events: 12, calendar_google_events: 3, calendar_private_words: 5,
  },
  deleted: { calendar_deadline_states: 1, calendar_causes: 0 },
  left: [
    { what: 'The changed day 2026-12-24', why: "The Operator's calendar has one that day, which stays" },
    { what: 'Past scheduler runs', why: 'They are never moved: they stay readable through your own name' },
    { what: 'The record of earlier changes', why: 'It is not moved, and undoing one of them is refused afterwards' },
  ],
  named: { schedules: ['Mornings'], file: { text: '---\nruns:\n  hourly: false\n---\nPlan deep work before lunch.\n', replaces: true } },
  privateWords: 5,
  zones: { from: 'Asia/Tokyo', to: 'Europe/London', differ: true },
  keepsClockTime: { workHours: ['Mornings'], changedDays: 2, repeats: 1 },
  turnsOnOperator: false,
  closesOnly: false,
  replacedReasons: 1,
  takesZone: true,
}

/**
 * Settings → Calendar in one of the states the limits and the AI runs switch have. The sandbox has spent nothing, so what the
 * gateway would say of a month's spend is routed in; `limit` is the instance's monthly limit (null: none, a number: that), and
 * what it says in config.yaml follows it. A build before this change reads the same replies and shows its own limit.
 */
/** The Scheduler section at the top of the window, with Run limits under it. */
async function showScheduler(page) {
  await openPlanSettings(page)
  await page.getByRole('heading', { name: 'Scheduler', exact: true }).evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await page.waitForTimeout(500)
}

const SPEND = [
  { owner: '@operator', name: 'You', runs: 18, costUsd: 4.62, costUnknownRuns: 0 },
  { owner: 'user:sample-member', name: 'Sample Member', runs: 9, costUsd: 1.18, costUnknownRuns: 3 },
]
const limitsState = ({ limit, used, runsEnabled = true, spend = SPEND }) => async (page) => {
  await page.route('**/api/calendar/config*', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const response = await route.fetch()
    const body = await response.json()
    await route.fulfill({
      response,
      json: {
        ...body,
        caps: { runsPerDay: { used: 4, limit: 30 }, monthlyUsd: { used, limit } },
        spend,
        settings: { ...body.settings, runs: { ...body.settings.runs, enabled: runsEnabled } },
      },
    })
  })
  await page.route('**/api/config', async (route) => {
    if (route.request().method() !== 'GET') return route.continue()
    const response = await route.fetch()
    const body = await response.json()
    const runs = { ...(body.calendar?.runs ?? {}), ...(limit === null ? {} : { monthlyUsdPerUser: limit }) }
    await route.fulfill({ response, json: { ...body, calendar: { ...body.calendar, runs } } })
  })
}

/** Scrolls the Repeating list into view, if the build has one for this person yet: the base build draws it only with a repeat. */
async function showRepeating(place) {
  await place.getByRole('region', { name: 'Repeating' }).first().scrollIntoViewIfNeeded({ timeout: 3_000 }).catch(() => {})
}


/* ── The grid's screens: the 24-hour grid, its views, a slot, blocked time (seed.mjs, seedGrid) ───────────────────────── */

/** The time in the browser is mid-morning, so the grid opens on the day's start whatever hour the capture runs at. */
const midMorning = async (page) => {
  const now = new Date()
  now.setHours(10, 30, 0, 0)
  await page.clock.setFixedTime(now)
}

/** The calendar's tab, opened by View all. */
async function openTab(page) {
  await openCalendarSection(page)
  await page.getByRole('link', { name: 'View all: open the Calendar tab' }).click()
  const tab = page.getByTestId('pane-calendar-view')
  await showDay(tab)
  await tab.getByRole('button', { name: /Write the quarterly summary/ }).first().waitFor({ timeout: 10_000 })
  return tab
}

/** A view of the tab, or of a phone, which has a menu of them: a build before the Month view has no such radio and is left on its week. */
async function chooseView(page, place, name) {
  const radio = place.getByRole('radio', { name, exact: true })
  const menu = place.getByRole('button', { name: /^View: / })
  if (await menu.count()) {
    await menu.click()
    await page.getByRole('menuitemradio', { name, exact: true }).click()
  } else if (await radio.count()) await radio.check({ force: true })
  await page.waitForTimeout(800)
}

/** Where `minute` of a day's column is on screen, for the pointer. A grid that scrolls in its own area is scrolled to put it in view. */
async function atMinute(place, index, minute, scroll = true) {
  const column = place.locator('[data-cal-column]').nth(index)
  const scroller = place.getByTestId('hours-scroll')
  const [from, to] = await column.evaluate((el) => [Number(el.dataset.calFrom), Number(el.dataset.calTo)])
  if (scroll && (await scroller.count())) {
    const [height, view] = await Promise.all([column.evaluate((el) => el.getBoundingClientRect().height), scroller.evaluate((el) => el.clientHeight)])
    await scroller.evaluate((el, top) => { el.scrollTop = top }, Math.max(0, ((minute - from) / (to - from)) * height - view / 2))
  } else if (scroll) {
    await column.scrollIntoViewIfNeeded()
  }
  const box = await column.boundingBox()
  return { x: box.x + box.width / 2, y: box.y + ((minute - from) / (to - from)) * box.height }
}

const GRID = { calendar: true, url: (f) => `/?session=${f.chatSession}`, ready: PLAN_READY, setup: midMorning }

/** The phone's card under way at the time these are photographed (seed.mjs, seedGrid). */
const UNDER_WAY = /^Answer the open questions,/

/** Answers a swipe's write in the browser, and shows it in the reads that follow: the next theme's capture finds the block not done. */
async function keepDoneHere(page) {
  const done = new Map()
  await page.route(/\/api\/calendar\/blocks\/[^/?]+$/, async (route) => {
    if (route.request().method() !== 'PATCH') return route.continue()
    done.set(route.request().url().split('/').pop(), route.request().postDataJSON().doneMin)
    await route.fulfill({ json: {} })
  })
  await page.route(/\/api\/calendar\?/, async (route) => {
    const response = await route.fetch()
    const body = await response.json()
    await route.fulfill({ response, json: { ...body, blocks: body.blocks.map((block) => (done.has(block.id) ? { ...block, doneMin: done.get(block.id) } : block)) } })
  })
}

/** A finger across `card`, left where it is, or lifted. The events are made in the page, so either browser takes them. */
async function swipeCard(card, dx, { lift = false } = {}) {
  await card.evaluate((el, [across, up]) => {
    const box = el.getBoundingClientRect()
    const from = box.left + box.width / 2
    const send = (type, x) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      const at = [{ clientX: x, clientY: box.top + box.height / 2 }]
      Object.defineProperty(event, 'touches', { value: type === 'touchend' ? [] : at })
      Object.defineProperty(event, 'changedTouches', { value: at })
      el.dispatchEvent(event)
    }
    send('touchstart', from)
    send('touchmove', from + across / 2)
    send('touchmove', from + across)
    if (up) send('touchend', from + across)
  }, [dx, lift])
}

/** The phone's day, or another of its views, with a finger on the card under way. A build before the swipe shows what it did then. */
const swipeScreen = (name, title, { view = '', dx, lift = false }) => ({
  calendar: true,
  name,
  viewports: ['narrow'],
  title,
  // It rewrites reads with page.route, which a service worker would answer first (capture.mjs).
  serviceWorkers: 'block',
  url: () => '/calendar',
  readyLocator: (page) => page.getByTestId(/^scheduler-(bar|status)$/).or(page.getByRole('button', { name: 'Turn on calendar' })).first(),
  setup: async (page) => { await midMorning(page); await keepDoneHere(page) },
  prepare: async (page) => {
    await showDay(page)
    if (view) await chooseView(page, page, view)
    const card = page.getByRole('button', { name: UNDER_WAY }).first()
    await card.waitFor({ timeout: 10_000 })
    await swipeCard(card, dx, { lift })
    await page.waitForTimeout(800)
  },
})

export const GRID_SCREENS = [
  swipeScreen('calendar-grid-phone-swipe', 'Phone: a finger across a row of the Agenda, far enough to mark it done', { view: 'Agenda', dx: 180 }),
  swipeScreen('calendar-grid-phone-swipe-short', 'Phone: a finger partway across a row of the Agenda, not yet far enough', { view: 'Agenda', dx: -70 }),
  swipeScreen('calendar-grid-phone-swipe-done', 'Phone: the row swiped and let go, with Undo', { view: 'Agenda', dx: 180, lift: true }),
  swipeScreen('calendar-grid-phone-swipe-day', 'Phone: the same finger across a block in the day, which is not swiped done', { dx: 180 }),
  {
    ...GRID,
    name: 'calendar-preferred-week',
    viewports: ['desktop'],
    title: 'Calendar tab, week: walking the dog around lunchtime, where there is room and where a meeting takes it',
    prepare: async (page) => {
      const tab = await openTab(page)
      await tab.getByRole('button', { name: /Walk the dog/ }).first().waitFor({ timeout: 10_000 })
      await putDown(page)
    },
  },
  {
    ...GRID,
    name: 'calendar-preferred-editor',
    viewports: ['desktop'],
    title: 'The repeat editor: a preferred time, and how far it may move',
    prepare: async (page) => {
      await openCalendarSection(page)
      const place = page.getByRole('complementary', { name: 'Calendar' })
      await place.getByRole('button', { name: 'New repeating Todo' }).first().click({ timeout: 10_000 }).catch(async () => {
        await page.getByRole('button', { name: 'Add to the calendar' }).click()
        await page.getByRole('menuitem', { name: /Repeating Todo/ }).click()
      })
      const dialog = page.getByRole('dialog', { name: 'New repeating Todo' })
      await dialog.waitFor({ timeout: 10_000 })
      await dialog.getByLabel('Title').fill('Walk the dog')
      // A build from before the editor had the Todo rail's rows has a switch for it instead.
      const around = dialog.getByRole('switch', { name: 'Around a time' })
      if (await around.count()) {
        await around.click({ force: true })
        await dialog.getByTestId('series-preferred-time').fill('12:30')
      } else {
        await dialog.getByRole('button', { name: /^Preferred time/ }).click()
        await dialog.getByTestId('schedule-preferred-time').fill('12:30')
      }
      await page.mouse.move(700, 450)
      await page.waitForTimeout(500)
    },
  },
  {
    ...GRID,
    name: 'calendar-grid-week',
    viewports: ['desktop'],
    title: 'Calendar tab, week at 1440 wide: all 24 hours, opening at the day\'s start, with Due and Any time above the hours',
    prepare: async (page) => {
      await openTab(page)
      await putDown(page)
    },
  },
  {
    ...GRID,
    name: 'calendar-grid-week-wide',
    viewports: ['desktop'],
    widths: { desktop: 2200 },
    title: 'Calendar tab, week at 2200 wide: as many days as fit at about 132px',
    prepare: async (page) => {
      await openTab(page)
      await putDown(page)
    },
  },
  {
    ...GRID,
    name: 'calendar-grid-day',
    viewports: ['desktop'],
    title: 'Calendar tab, day',
    prepare: async (page) => {
      const tab = await openTab(page)
      await chooseView(page, tab, 'Day')
      await putDown(page)
    },
  },
  {
    ...GRID,
    name: 'calendar-grid-month',
    viewports: ['desktop'],
    title: 'Calendar tab, month: Monday first, a few lines in each day and "N more"',
    prepare: async (page) => {
      const tab = await openTab(page)
      await chooseView(page, tab, 'Month')
      await putDown(page)
    },
  },
  {
    ...GRID,
    name: 'calendar-grid-slot-menu',
    viewports: ['desktop'],
    title: 'Calendar tab: a drag on empty hours, and the menu beside the slot',
    prepare: async (page) => {
      const tab = await openTab(page)
      await atMinute(tab, 4, 11 * 60 + 40)
      const from = await atMinute(tab, 4, 11 * 60, false)
      const to = await atMinute(tab, 4, 12 * 60 + 20, false)
      await page.mouse.move(from.x, from.y)
      await page.mouse.down()
      await page.mouse.move(to.x, (from.y + to.y) / 2, { steps: 4 })
      await page.mouse.move(to.x, to.y, { steps: 4 })
      await page.mouse.up()
      await page.waitForTimeout(600)
    },
  },
  {
    ...GRID,
    name: 'calendar-grid-blocked',
    viewports: ['desktop'],
    title: 'Calendar tab: blocked time with its note, selected, beside a Fixed event and Unavailable',
    prepare: async (page) => {
      const tab = await openTab(page)
      await tab.getByRole('button', { name: /^Writing/ }).first().focus()
      await page.keyboard.press('Enter')
      await page.waitForTimeout(600)
    },
  },
  {
    ...GRID,
    name: 'calendar-grid-side',
    viewports: ['desktop'],
    title: 'Calendar sidebar: the day, all 24 hours, scrolling under its deadlines',
    prepare: async (page) => {
      await openCalendarSection(page)
      await page.getByRole('complementary', { name: 'Calendar' }).getByRole('button', { name: 'Next day' }).click()
      await page.waitForTimeout(800)
      await putDown(page)
    },
  },
  {
    calendar: true,
    name: 'calendar-grid-phone-day',
    viewports: ['narrow'],
    title: 'Phone: the day as the grid, at 88px an hour',
    url: () => '/calendar',
    readyLocator: (page) => page.getByTestId(/^scheduler-(bar|status)$/).or(page.getByRole('button', { name: 'Turn on calendar' })).first(),
    setup: midMorning,
    prepare: async (page) => {
      await showDay(page)
      await page.waitForTimeout(600)
    },
  },
  {
    calendar: true,
    name: 'calendar-grid-phone-month',
    viewports: ['narrow'],
    title: 'Phone: a small month, a mark on the days that hold something, and the picked day under it',
    url: () => '/calendar',
    readyLocator: (page) => page.getByTestId(/^scheduler-(bar|status)$/).or(page.getByRole('button', { name: 'Turn on calendar' })).first(),
    setup: midMorning,
    prepare: async (page) => {
      await showDay(page)
      await chooseView(page, page, 'Month')
    },
  },
  {
    calendar: true,
    name: 'calendar-grid-phone-menu',
    viewports: ['narrow'],
    title: 'Phone: a tap on an empty hour opens the menu as a bottom sheet',
    url: () => '/calendar',
    readyLocator: (page) => page.getByTestId(/^scheduler-(bar|status)$/).or(page.getByRole('button', { name: 'Turn on calendar' })).first(),
    setup: midMorning,
    prepare: async (page) => {
      await showDay(page)
      await page.waitForTimeout(600)
      // A build whose phone day is a list has no empty hours to tap.
      if (await page.locator('[data-cal-column]').count()) {
        const at = await atMinute(page, 0, 18 * 60)
        await page.mouse.click(at.x, at.y)
        await page.waitForTimeout(600)
      }
    },
  },
]

export const CALENDAR_SCREENS = [
  {
    name: 'calendar-repeat-week',
    calendar: true,
    viewports: ['desktop'],
    title: 'Calendar tab, week: a habit three times a day, one with no set time, and what the repeats leave for work',
    url: (f) => `/?session=${f.chatSession}`,
    ready: PLAN_READY,
    prepare: async (page) => {
      await openCalendarSection(page)
      await page.getByRole('link', { name: 'View all: open the Calendar tab' }).click()
      const tab = page.getByTestId('pane-calendar-view')
      await showDay(tab)
      await tab.getByRole('button', { name: /Stretch break/ }).first().waitFor({ timeout: 10_000 })
      await putDown(page)
    },
  },
  {
    name: 'calendar-repeat-day',
    calendar: true,
    viewports: ['desktop'],
    title: 'Calendar sidebar, a day with repeats to come, as dashed previews',
    url: (f) => `/?session=${f.chatSession}`,
    ready: PLAN_READY,
    prepare: async (page) => {
      await openCalendarSection(page)
      await page.getByRole('complementary', { name: 'Calendar' }).getByRole('button', { name: 'Next day' }).click()
      await page.getByRole('complementary', { name: 'Calendar' }).getByRole('button', { name: 'Next day' }).click()
      await page.waitForTimeout(800)
      await putDown(page)
    },
  },
  {
    name: 'calendar-repeat-phone',
    calendar: true,
    viewports: ['narrow'],
    title: 'Phone: a day with repeats to come',
    url: () => '/calendar',
    readyLocator: (page) => page.getByTestId(/^scheduler-(bar|status)$/).or(page.getByRole('button', { name: 'Turn on calendar' })).first(),
    prepare: async (page) => {
      await showDay(page)
      await page.getByRole('group', { name: 'Day' }).getByRole('button').nth(2).click()
      await page.waitForTimeout(800)
    },
  },
  {
    name: 'calendar-repeating-empty',
    calendar: true,
    viewports: ['desktop'],
    title: 'Calendar sidebar: the Repeating list with no repeating Todo yet',
    url: (f) => `/?session=${f.chatSession}`,
    ready: PLAN_READY,
    prepare: async (page) => {
      await openCalendarSection(page)
      await showRepeating(page.getByRole('complementary', { name: 'Calendar' }))
      await putDown(page)
    },
  },
  {
    name: 'calendar-side',
    calendar: true,
    viewports: ['desktop'],
    title: 'Calendar section: its sidebar beside the open chat',
    url: (f) => `/?session=${f.chatSession}`,
    ready: PLAN_READY,
    prepare: openCalendarSection,
  },
  {
    name: 'calendar-side-narrow',
    calendar: true,
    viewports: ['desktop'],
    title: 'Calendar section: its sidebar dragged narrow, View all and Add on a row beneath the title',
    url: (f) => `/?session=${f.chatSession}`,
    ready: PLAN_READY,
    // The sidebar's own saved width, so the window stays desktop-wide and only the sidebar is narrow.
    setup: (page) => page.addInitScript(() => localStorage.setItem('hundredfold-chat-sidebar-width', '200')),
    prepare: openCalendarSection,
  },
  {
    name: 'calendar-tab',
    calendar: true,
    viewports: ['desktop'],
    title: 'Calendar tab, opened by View all',
    url: (f) => `/?session=${f.chatSession}`,
    ready: PLAN_READY,
    prepare: async (page) => {
      await openCalendarSection(page)
      await page.getByRole('link', { name: 'View all: open the Calendar tab' }).click()
      await showDay(page.getByTestId('pane-calendar-view'))
      await putDown(page)
    },
  },
  {
    name: 'calendar-phone',
    calendar: true,
    viewports: ['narrow'],
    title: 'Phone: the calendar, over the bottom bar',
    url: () => '/calendar',
    readyLocator: (page) => page.getByTestId(/^scheduler-(bar|status)$/).or(page.getByRole('button', { name: 'Turn on calendar' })).first(),
    prepare: async (page) => {
      await showDay(page)
      await page.waitForTimeout(600)
    },
  },
  {
    name: 'calendar-more',
    calendar: true,
    viewports: ['narrow'],
    title: 'Phone: More with Notes moved into it',
    url: () => '/more',
    ready: 'Notes',
  },
  {
    name: 'calendar-settings',
    calendar: true,
    title: 'Settings, calendar: the planning form and the config file',
    url: () => '/settings/calendar',
    readyLocator: (page) => turnOn(page).or(configFile(page)),
    prepare: openPlanSettings,
  },
  {
    name: 'calendar-member-settings',
    calendar: true,
    title: 'Member, their own calendar settings',
    url: () => '/calendar/settings',
    readyLocator: (page) => turnOn(page).or(configFile(page)),
    prepare: openPlanSettings,
    setup: async (page) => {
      await asMember(page)
      // The sandbox answers as the operator; a member's reply leaves out what the operator allows.
      await page.route('**/api/calendar/config*', async (route) => {
        const response = await route.fetch()
        await route.fulfill({ response, json: { ...await response.json(), allowed: undefined } })
      })
    },
    // The service worker would answer the routed requests itself (capture.mjs).
    serviceWorkers: 'block',
  },
  {
    name: 'calendar-settings-limits',
    calendar: true,
    title: 'Settings, calendar: Scheduler and Run limits as an instance that set no limit has them',
    url: () => '/settings/calendar',
    readyLocator: (page) => turnOn(page).or(configFile(page)),
    prepare: showScheduler,
  },
  {
    name: 'calendar-member-limits',
    calendar: true,
    title: 'Member: Scheduler and Run limits on their own settings',
    url: () => '/calendar/settings',
    readyLocator: (page) => turnOn(page).or(configFile(page)),
    prepare: showScheduler,
    setup: async (page) => {
      await asMember(page)
      await page.route('**/api/calendar/config*', async (route) => {
        const response = await route.fetch()
        await route.fulfill({ response, json: { ...await response.json(), allowed: undefined } })
      })
    },
    serviceWorkers: 'block',
  },
  {
    name: 'calendar-settings-no-limit',
    calendar: true,
    title: 'Settings, calendar: no monthly limit, with what each person has spent',
    url: () => '/settings/calendar',
    readyLocator: (page) => turnOn(page).or(configFile(page)),
    prepare: showScheduler,
    setup: limitsState({ limit: null, used: 5.8 }),
    serviceWorkers: 'block',
  },
  {
    name: 'calendar-settings-limit-reached',
    calendar: true,
    title: 'Settings, calendar: a monthly limit that is reached',
    url: () => '/settings/calendar',
    readyLocator: (page) => turnOn(page).or(configFile(page)),
    prepare: showScheduler,
    setup: limitsState({ limit: 10, used: 10.4 }),
    serviceWorkers: 'block',
  },
  {
    name: 'calendar-settings-runs-off',
    calendar: true,
    title: 'Settings, calendar: AI runs switched off',
    url: () => '/settings/calendar',
    readyLocator: (page) => turnOn(page).or(configFile(page)),
    prepare: showScheduler,
    setup: limitsState({ limit: null, used: 5.8, runsEnabled: false }),
    serviceWorkers: 'block',
  },
  {
    name: 'calendar-member-settings-spend',
    calendar: true,
    title: 'Member, their own calendar settings: their own spend and the operator\'s limit',
    url: () => '/calendar/settings',
    readyLocator: (page) => turnOn(page).or(configFile(page)),
    prepare: showScheduler,
    setup: async (page) => {
      await asMember(page)
      await limitsState({ limit: null, used: 1.18, spend: [SPEND[1]] })(page)
      await page.route('**/api/calendar/config*', async (route) => {
        if (route.request().method() !== 'GET') return route.continue()
        const response = await route.fetch()
        await route.fulfill({ response, json: { ...await response.json(), allowed: undefined } })
      })
    },
    serviceWorkers: 'block',
  },
  {
    name: 'calendar-owner',
    calendar: true,
    title: 'The calendar of the owner account that is the operator: no switch between Operator and their name',
    url: () => '/calendar',
    readyLocator: (page) => page.getByTestId(/^scheduler-(bar|status)$/).or(page.getByRole('button', { name: 'Turn on calendar' })).first(),
    prepare: async (page) => {
      await showDay(page)
      await page.waitForTimeout(600)
    },
    setup: asOwnerAccount(operatorAccount({ accountId: 'sample-owner', state: 'merged' })),
    serviceWorkers: 'block',
  },
  {
    name: 'calendar-owner-kept',
    calendar: true,
    title: 'The same, while typed rows keep the own-name calendar on: the switch stays',
    url: () => '/calendar',
    readyLocator: (page) => page.getByTestId(/^scheduler-(bar|status)$/).or(page.getByRole('button', { name: 'Turn on calendar' })).first(),
    prepare: async (page) => {
      await showDay(page)
      await page.waitForTimeout(600)
    },
    setup: asOwnerAccount(operatorAccount({ accountId: 'sample-owner', state: 'kept', keptFor: ['busy time'] })),
    serviceWorkers: 'block',
  },
  {
    name: 'calendar-settings-operator',
    calendar: true,
    title: 'Settings, calendar: which account is the operator',
    url: () => '/settings/calendar',
    ready: 'Which account is the operator?',
    setup: asOwnerAccount(operatorAccount()),
    serviceWorkers: 'block',
  },
  {
    name: 'calendar-settings-operator-confirm',
    calendar: true,
    title: 'Settings, calendar: the list of what confirming closes, before its button',
    url: () => '/settings/calendar',
    ready: 'Which account is the operator?',
    setup: asOwnerAccount(operatorAccount({ accountId: 'sample-owner', choice: 'chosen', state: 'merged', chosenBy: 'user:sample-owner', chosenAt: '2026-12-16T09:00:00.000Z' })),
    prepare: async (page) => {
      await page.getByRole('button', { name: /Confirm this is my account/ }).click()
      await page.getByTestId('closing-list').waitFor({ timeout: 10_000 })
    },
    serviceWorkers: 'block',
  },
  {
    name: 'calendar-settings-bring-over',
    calendar: true,
    title: 'Settings, calendar: Bring over, offered to the operator\'s own account while its other calendar holds what was typed',
    url: () => '/settings/calendar',
    ready: 'Bring over what you typed on your other calendar',
    setup: asOwnerAccount(KEPT),
    serviceWorkers: 'block',
  },
  {
    name: 'calendar-settings-bring-over-dialog',
    calendar: true,
    title: 'Settings, calendar: what Bring over will do, before its button: what moves, what becomes private, what others read, what stays',
    url: () => '/settings/calendar',
    ready: 'Bring over what you typed on your other calendar',
    setup: async (page) => {
      await asOwnerAccount(KEPT)(page)
      await page.route('**/api/calendar/bring-over', (route) => route.fulfill({ json: BRING_OVER_PREVIEW }))
    },
    prepare: async (page) => {
      await page.getByRole('button', { name: 'Bring over…' }).click()
      await page.getByTestId('bring-over-plan').waitFor({ timeout: 10_000 })
      await page.waitForTimeout(400)
    },
    serviceWorkers: 'block',
  },
  {
    name: 'calendar-settings-bring-over-unfinished',
    calendar: true,
    title: 'Settings, calendar: Bring over, when everything but the calendar file could be moved',
    url: () => '/settings/calendar',
    ready: 'Bring over what you typed on your other calendar',
    setup: async (page) => {
      await asOwnerAccount(KEPT)(page)
      const rest = { ...BRING_OVER_PREVIEW, moves: {}, privateWords: 0, replacedReasons: 0 }
      let moved = false
      await page.route('**/api/calendar/bring-over', (route) => {
        const { preview } = route.request().postDataJSON()
        if (preview) return route.fulfill({ json: moved ? rest : { ...BRING_OVER_PREVIEW, replacedReasons: 2 } })
        moved = true
        return route.fulfill({ json: { ...BRING_OVER_PREVIEW, moved: true, unfinished: ['calendar file'] } })
      })
    },
    prepare: async (page) => {
      await page.getByRole('button', { name: 'Bring over…' }).click()
      await page.getByRole('button', { name: 'Bring over', exact: true }).click()
      await page.getByText('Everything else has moved').waitFor({ timeout: 10_000 })
      await page.waitForTimeout(600)
    },
    serviceWorkers: 'block',
  },
  {
    name: 'calendar-settings-operator-confirmed',
    calendar: true,
    title: 'Settings, calendar: the operator is confirmed, as the other owner account reads it',
    url: () => '/settings/calendar',
    ready: 'Which account is the operator?',
    setup: asOwnerAccount(CONFIRMED, OTHER_OWNER),
    serviceWorkers: 'block',
  },
  {
    name: 'calendar-other-owner',
    calendar: true,
    title: 'The calendar of another owner account once the operator is confirmed: their own, with no switch to the Operator\'s',
    url: () => '/calendar',
    readyLocator: (page) => page.getByTestId(/^scheduler-(bar|status)$/).or(page.getByRole('button', { name: 'Turn on calendar' })).first(),
    prepare: async (page) => {
      await showDay(page)
      await page.waitForTimeout(600)
    },
    setup: asOwnerAccount(CONFIRMED, OTHER_OWNER),
    serviceWorkers: 'block',
  },
  {
    name: 'calendar-off',
    title: 'Calendar switched off: its address',
    url: () => '/calendar',
    ready: 'Calendar is off',
  },
]
