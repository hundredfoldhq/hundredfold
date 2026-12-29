// The calendar's screens over the days its mock-ups draw (calendar-look/wire.mjs), one for each of theirs, so that the two
// can be laid side by side. What the gateway would say is answered in the browser, at that Tuesday's 10:40, and nothing is
// written: they need no seed, and they read the same against a build from before the look.
import { AGENDA, AGENDA_SERIES, AWAY, calendar, FULL, MOVED, NOW, SERIES_REPLY, SETTINGS, todoSchedule } from './calendar-look/wire.mjs'

const PLAN_READY = 'Add a step for the changelog'

/** Answers the calendar's reads. `data` patches the calendar, and `slow` holds it back, for what is drawn before it comes. */
export const answering = ({ data = {}, slow = 0, series = SERIES_REPLY } = {}) => async (page) => {
  await page.clock.setFixedTime(NOW)
  const late = () => new Promise((resolve) => { setTimeout(resolve, slow) })
  const json = (url, body) => page.route(url, async (route) => {
    if (slow) await late()
    return (route.request().method() === 'GET' ? route.fulfill({ json: body }) : route.abort()).catch(() => {})
  })
  await json('**/api/calendar/series**', series)
  await json('**/api/calendar/settings**', SETTINGS)
  await page.route(/\/api\/calendar(\?|$)/, async (route) => {
    if (slow) await late()
    await route.fulfill({ json: calendar(data) }).catch(() => {})
  })
  await page.route(/\/api\/work-items\/(STU|SUP|RSH|MEE)-\d+\/schedule/, (route) => route.fulfill({ json: todoSchedule(route.request().url().split('/').at(-2)) }))
  await page.route(/\/api\/work-items\/(STU|SUP|RSH|MEE)-\d+(\?|$)/, (route) => {
    const id = route.request().url().split('/').at(-1).split('?')[0]
    return route.fulfill({ json: { workItem: { id, title: 'Sample', status: 'backlog', parentId: null, dueAt: new Date(2026, 9, 14, 23, 59).toISOString(), dueDateOnly: false } } })
  })
}

async function putDown(page) {
  await page.mouse.move(700, 20)
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur())
  await page.waitForTimeout(400)
}

const sidebar = (page) => page.getByRole('complementary', { name: 'Calendar' })

export async function openSection(page) {
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Calendar' }).click()
  await sidebar(page).waitFor()
}

export async function openTab(page) {
  await openSection(page)
  await page.getByRole('link', { name: 'View all: open the Calendar tab' }).click()
  const tab = page.getByTestId('pane-calendar-view')
  await tab.getByRole('button', { name: /Write the onboarding guide/ }).first().waitFor({ timeout: 15_000 })
  await page.waitForTimeout(400)
  return tab
}

const view = async (page, tab, name) => {
  await tab.getByRole('radio', { name, exact: true }).check({ force: true })
  await page.waitForTimeout(700)
}

/** Puts an hour a little under the top of the hours. */
export const scrollTo = (place, hour) => place.getByTestId('hours-scroll').first().evaluate((el, at) => { el.scrollTop = (el.scrollHeight / 24) * at - 8 }, hour)

/** Where a minute of a day's column is on the screen. */
async function atMinute(place, day, minute) {
  const box = await place.locator(`[data-cal-column="${day}"]`).first().boundingBox()
  return { x: box.x + box.width / 2, y: box.y + (minute / 1440) * box.height }
}

async function dragSlot(page, tab) {
  await scrollTo(tab, 8.75)
  const from = await atMinute(tab, '2026-10-08', 16 * 60 + 16)
  const to = await atMinute(tab, '2026-10-08', 17 * 60 + 5)
  await page.mouse.move(from.x, from.y)
  await page.mouse.down()
  await page.mouse.move(from.x, (from.y + to.y) / 2, { steps: 4 })
  await page.mouse.move(to.x, to.y, { steps: 4 })
  await page.mouse.up()
  await page.waitForTimeout(600)
}

export const PLAN = PLAN_READY

/** The Agenda's days: the fortnight, an all-day event on Monday the 12th, and a repeat that is overdue. */
const agenda = answering({ data: AGENDA, series: AGENDA_SERIES })

async function openAgenda(page) {
  const tab = await openTab(page)
  await view(page, tab, 'Agenda')
  await page.getByTestId('agenda-list').getByRole('region', { name: 'Overdue' }).waitFor()
  return tab
}

/** The list, scrolled this many pixels from its top. */
export const scrollAgenda = async (page, top) => {
  await page.getByTestId('agenda-list').evaluate((el, at) => { el.scrollTop = at }, top)
  await page.waitForTimeout(600)
}
const desktop = { calendar: true, url: (f) => `/?session=${f.chatSession}`, ready: PLAN_READY, viewports: ['desktop'], setup: answering(), serviceWorkers: 'block' }
const phone = { calendar: true, url: () => '/calendar', readyLocator: (page) => page.getByTestId('hours-scroll'), viewports: ['narrow'], setup: answering(), serviceWorkers: 'block' }

/** Opens the block named, wherever the hours have to be. */
async function openItem(page, tab, name, index = 0) {
  await scrollTo(tab, 8.75)
  await tab.getByRole('button', { name }).nth(index).click()
  await page.waitForTimeout(700)
}

/** The sidebar in another of its views, at a width a person may drag it to. */
async function sideView(page, name, width) {
  if (width) {
    await page.evaluate((px) => localStorage.setItem('hundredfold-chat-sidebar-width', String(px)), width)
    await page.reload()
  }
  await openSection(page)
  const side = sidebar(page)
  await side.getByRole('button', { name: /^View: / }).click()
  await page.getByRole('menuitemradio', { name, exact: true }).click()
  await side.getByTestId(name === 'Agenda' ? 'agenda-list' : 'small-month').waitFor({ timeout: 15_000 })
  await page.waitForTimeout(700)
  await putDown(page)
}

async function stepSide(page, day) {
  await openSection(page)
  const side = sidebar(page)
  await side.getByRole('button', { name: /Draft the release notes/ }).first().waitFor({ timeout: 15_000 })
  for (let step = 0; step < day; step += 1) await side.getByRole('button', { name: 'Next day' }).click()
  await page.waitForTimeout(600)
  await putDown(page)
}

const pickDay = async (page, day) => {
  await page.getByRole('group', { name: 'Day' }).getByRole('button').nth(day).click()
  await page.waitForTimeout(600)
}

const openDay = async (page, tab, name) => {
  await tab.getByRole('button', { name: new RegExp(`^${name}.*Open the day$`) }).click()
  await page.waitForTimeout(700)
}

/** The phone's view: a menu, or the radios there were before it. */
async function phoneView(page, name) {
  const menu = page.getByRole('button', { name: /^View: / })
  if (await menu.count()) {
    await menu.click()
    await page.getByRole('menuitemradio', { name, exact: true }).click()
  } else await page.getByRole('radio', { name, exact: true }).check({ force: true })
  await page.waitForTimeout(800)
}

export const CALENDAR_LOOK_SCREENS = [
  { ...desktop, name: 'look-week', title: 'Week at 1440', prepare: async (page) => { await openTab(page); await putDown(page) } },
  { ...desktop, name: 'look-agenda', title: 'Agenda at 1440', setup: agenda, prepare: async (page) => { await openAgenda(page); await putDown(page) } },
  { ...desktop, name: 'look-agenda-down', title: 'Agenda at 1440, scrolled: a day off, an all-day event, every-day repeats', setup: agenda, prepare: async (page) => { await openAgenda(page); await scrollAgenda(page, 1500); await putDown(page) } },
  { ...desktop, name: 'look-agenda-narrow', widths: { desktop: 1120 }, title: 'Agenda in a narrow pane: the fourth choice, and the bar wrapping', setup: agenda, prepare: async (page) => { await openAgenda(page); await putDown(page) } },
  { ...desktop, name: 'look-week-wide', widths: { desktop: 2200 }, title: 'Week at 2200', prepare: async (page) => { await openTab(page); await putDown(page) } },
  { ...desktop, name: 'look-week-late', title: 'Week, scrolled to the evening', prepare: async (page) => { const tab = await openTab(page); await scrollTo(tab, 13.3); await putDown(page) } },
  { ...desktop, name: 'look-day', title: 'Day', prepare: async (page) => { const tab = await openTab(page); await view(page, tab, 'Day'); await putDown(page) } },
  { ...desktop, name: 'look-month', title: 'Month', prepare: async (page) => { const tab = await openTab(page); await view(page, tab, 'Month'); await putDown(page) } },
  { ...desktop, name: 'look-slot', title: 'A drag on empty hours, and its menu', prepare: async (page) => dragSlot(page, await openTab(page)) },
  {
    ...desktop, name: 'look-form', title: 'A fixed event made beside its slot, with the day picker open',
    prepare: async (page) => {
      await dragSlot(page, await openTab(page))
      await page.getByRole('menuitem', { name: /Fixed event/ }).click()
      const form = page.getByRole('dialog', { name: 'Fixed event' })
      await form.getByLabel('Title').fill('Open evening at the school')
      const day = form.getByRole('button', { name: /^Day: / })
      if (await day.count()) await day.click()
      await page.waitForTimeout(500)
    },
  },
  {
    ...desktop, name: 'look-blocked', title: 'Blocked time, selected, with the list of times open',
    prepare: async (page) => {
      await openItem(page, await openTab(page), /School play/)
      const end = page.getByRole('dialog').getByRole('combobox', { name: 'End' })
      if (await end.count()) await end.click()
      await page.waitForTimeout(500)
    },
  },
  { ...desktop, name: 'look-open', title: 'A block, opened', prepare: async (page) => openItem(page, await openTab(page), /^Write the onboarding guide/, 1) },
  {
    ...desktop, name: 'look-status', title: 'The scheduler: what it moved', setup: answering({ data: MOVED }),
    prepare: async (page) => {
      const tab = await openTab(page)
      const status = tab.getByTestId('scheduler-status')
      if (await status.count()) await status.click()
      else await tab.getByRole('button', { name: 'Review' }).first().click()
      await page.waitForTimeout(600)
    },
  },
  {
    ...desktop, name: 'look-lists', title: 'At risk, unscheduled and repeating, from the tab',
    prepare: async (page) => {
      const tab = await openTab(page)
      const lists = tab.getByRole('button', { name: /^At risk, unscheduled and repeating/ })
      if (await lists.count()) await lists.click()
      else await tab.getByRole('region', { name: 'Repeating' }).scrollIntoViewIfNeeded()
      await putDown(page)
    },
  },
  { ...desktop, name: 'look-side', title: 'Sidebar: several due', prepare: (page) => stepSide(page, 0) },
  { ...desktop, name: 'look-side-late', title: 'Sidebar: one will be missed', prepare: (page) => stepSide(page, 2) },
  { ...desktop, name: 'look-side-none', title: 'Sidebar: nothing due', prepare: (page) => stepSide(page, 4) },
  { ...desktop, name: 'look-side-load', title: 'Sidebar, the moment it opens', setup: answering({ slow: 20_000 }), prepare: async (page) => { await openSection(page); await page.waitForTimeout(500); await putDown(page) } },
  {
    ...desktop, name: 'look-full', title: 'A full day: long titles, eight things at once, all-day events, and a block kept under a meeting', setup: answering({ data: FULL }),
    prepare: async (page) => { const tab = await openTab(page); await scrollTo(tab, 7.4); await putDown(page) },
  },
  { ...desktop, name: 'look-off', title: 'Day: a day off with a name', setup: answering({ data: AWAY }), prepare: async (page) => { const tab = await openTab(page); await openDay(page, tab, 'Thursday 8 Oct'); await putDown(page) } },
  { ...desktop, name: 'look-off-week', widths: { desktop: 2200 }, title: 'Week at 2200: a day off with a name', setup: answering({ data: AWAY }), prepare: async (page) => { await openTab(page); await putDown(page) } },
  { ...desktop, name: 'look-side-off', title: 'Sidebar: a day off with a name, and Google access that has expired', setup: answering({ data: AWAY }), prepare: (page) => stepSide(page, 2) },
  { ...desktop, name: 'look-side-views', title: 'Sidebar: the menu of its views', prepare: async (page) => { await stepSide(page, 0); await sidebar(page).getByRole('button', { name: 'View: Day' }).click(); await page.waitForTimeout(500) } },
  { ...desktop, name: 'look-side-agenda', title: 'Sidebar: Agenda', setup: agenda, prepare: (page) => sideView(page, 'Agenda') },
  { ...desktop, name: 'look-side-agenda-wide', title: 'Sidebar: Agenda, in a wide sidebar', setup: agenda, prepare: (page) => sideView(page, 'Agenda', 440) },
  { ...desktop, name: 'look-side-agenda-narrow', title: 'Sidebar: Agenda, in the narrowest sidebar', setup: agenda, prepare: (page) => sideView(page, 'Agenda', 160) },
  { ...desktop, name: 'look-side-agenda-slim', title: 'Sidebar: Agenda, at 220 wide', setup: agenda, prepare: (page) => sideView(page, 'Agenda', 220) },
  { ...desktop, name: 'look-side-month', title: 'Sidebar: Month', prepare: (page) => sideView(page, 'Month') },
  { ...phone, name: 'look-phone-day', title: 'Phone: day' },
  { ...phone, name: 'look-phone-tabs', title: 'Phone: day, with other tabs open', url: (f) => `/?session=${f.chatSession}`, ready: PLAN_READY, readyLocator: undefined, prepare: async (page) => { await page.goto(new URL('/calendar', page.url()).href); await page.getByTestId('hours-scroll').waitFor(); await page.waitForTimeout(800) } },
  { ...phone, name: 'look-phone-menu', title: 'Phone: the menu of the view', prepare: async (page) => { await page.getByRole('button', { name: /^View: / }).click(); await page.waitForTimeout(500) } },
  { ...phone, name: 'look-phone-off', title: 'Phone: a day off with a name', setup: answering({ data: AWAY }), prepare: (page) => pickDay(page, 2) },
  { ...phone, name: 'look-phone-day-late', title: 'Phone: a day with a deadline that will be missed', prepare: (page) => pickDay(page, 2) },
  { ...phone, name: 'look-phone-day-none', title: 'Phone: a day with nothing due', prepare: (page) => pickDay(page, 4) },
  {
    ...phone, name: 'look-phone-due', title: 'Phone: everything due that day',
    prepare: async (page) => { const rows = page.getByRole('button', { name: /Show the list/ }); if (await rows.count()) await rows.click(); await page.waitForTimeout(600) },
  },
  {
    ...phone, name: 'look-phone-due-late', title: 'Phone: that list, with a deadline that will be missed',
    prepare: async (page) => { await pickDay(page, 2); const rows = page.getByRole('button', { name: /Show the list/ }); if (await rows.count()) await rows.click(); await page.waitForTimeout(600) },
  },
  { ...phone, name: 'look-phone-agenda', title: 'Phone: Agenda', setup: agenda, prepare: async (page) => { await phoneView(page, 'Agenda'); await putDown(page) } },
  {
    ...phone, name: 'look-phone-agenda-down', title: 'Phone: Agenda, scrolled: a day off, an all-day event, every-day repeats', setup: agenda,
    prepare: async (page) => { await phoneView(page, 'Agenda'); await scrollAgenda(page, 1650); await putDown(page) },
  },
  {
    ...phone, name: 'look-phone-month', title: 'Phone: month',
    prepare: async (page) => { await phoneView(page, 'Month'); await page.getByTestId('small-month').locator('button', { hasText: /^8/ }).first().click(); await page.waitForTimeout(500) },
  },
  { ...phone, name: 'look-phone-add', title: 'Phone: Add', prepare: async (page) => { await page.getByRole('button', { name: 'Add to the calendar' }).click(); await page.waitForTimeout(600) } },
  { ...phone, name: 'look-phone-open', title: 'Phone: a block, opened', prepare: async (page) => { await page.getByRole('button', { name: /^Write the onboarding guide/ }).first().click(); await page.waitForTimeout(700) } },
]
