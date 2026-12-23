// Every screen and state of the calendar, and how to reach each one by hand. `who` is whose browser it is: the
// operator's, or a member's from the seed. `open` leaves the page as it is to be photographed and checked; `root`
// narrows the check to what is open over the page.
import { dayFrom, saturday, workday } from './client.mjs'

const DIALOG = '[role=dialog], [role=alertdialog]'
const MENU = '[role=menu]'
/** The shell around the page is not the calendar's: its rail, its chats, its tabs, the bars of a phone and the member app's
 *  header. Named, since the chats beside it scroll too. */
const PANE = '[data-testid=calendar-page]'
/** A member's own settings, which are a page and not a tab. */
const MEMBER_SETTINGS = '[data-scrollable][aria-label^=Calendar]'
/** Settings draws its phone rows at this height, everywhere and not only here. */
const SETTINGS_TOUCH = 40

/** The calendar on screen: the tab's pane on a desktop, the page itself on a phone. */
const ready = (page) => page.getByTestId('scheduler-status').first().waitFor()
const settle = async (page) => {
  await page.mouse.move(2, 2)
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur())
}
const calendar = async (page) => { await ready(page); await settle(page) }
const inDialog = (page) => page.getByRole('dialog').last()

/** Opens the named list: in the panel beside the grid, or in a phone's sheet. */
const toList = async (page, name) => {
  const phone = page.getByTestId('calendar-lists').getByRole('button', { name: new RegExp(`^${name}`) })
  if (await phone.count()) await phone.click()
  else await page.getByRole('button', { name: /^At risk, unscheduled and repeating/ }).click()
  await page.waitForTimeout(500)
}
/** What holds the named list, once it is open. */
const listOf = (page, name) => page.getByRole('region', { name, exact: true }).or(page.getByRole('dialog', { name, exact: true })).first()
const pickView = (page, name) => page.getByRole('radiogroup', { name: 'Calendar view' }).getByText(name, { exact: true }).click()
/** A phone steps from the menu that names its view. */
const step = async (page, name) => {
  const menu = page.getByRole('button', { name: /^View: / })
  if (!await menu.count()) return page.getByRole('button', { name }).first().click()
  await menu.click()
  return page.getByRole('menuitem', { name }).click()
}
const phoneView = async (page, name) => { await calendar(page); await page.getByRole('button', { name: /^View: / }).click(); await page.getByRole('menuitemradio', { name, exact: true }).click(); await page.waitForTimeout(500); await settle(page) }

/** A day's own view on a phone: its button in the strip. */
const goToDay = async (page, day) => { await page.getByRole('group', { name: 'Day' }).getByRole('button', { name: new RegExp(`\\b${Number(day.slice(8))} `) }).click() }

/** A press on something that may be off the screen. A popover closes when what holds its trigger scrolls, so the scroll comes first. */
const press = async (page, locator) => {
  await locator.evaluate((el) => el.scrollIntoView({ block: 'center' }))
  await page.waitForTimeout(400)
  await locator.click()
}

/** One thing on the calendar, by the words of its card and, where several have them, its look, on whichever day it is. */
const card = (page, name, look = '[data-tone]') => page.locator(look).filter({ hasText: name }).first()
const appears = (locator) => locator.waitFor({ timeout: 1500 }).then(() => true, () => false)
const WEEKS = 3
/** The day or week that has it: which one depends on the time of day the sandbox was filled at. */
const toDayOf = async (page, name) => {
  for (let offset = 0; offset < WEEKS * 7; offset += 1) {
    if (offset > 0 && offset % 7 === 0) await step(page, 'Next week')
    await goToDay(page, dayFrom(offset))
    if (await appears(card(page, name))) return
  }
}
const toWeekOf = async (page, name) => {
  for (let week = 1; week < WEEKS && !await appears(card(page, name)); week += 1) await step(page, 'Next week')
}
const openCard = (name, day, look) => async (page, { phone }) => {
  await calendar(page)
  if (phone) await (day ? goToDay(page, day()) : toDayOf(page, name))
  else await toWeekOf(page, name)
  await press(page, card(page, name, look))
  await page.getByTestId('block-detail').or(page.getByTestId('event-detail')).or(page.getByRole('dialog')).first().waitFor()
}

/** A day's deadlines past the ones it shows, opened where they are. */
const openDeadlines = async (page) => {
  await page.getByRole('button', { name: /^\d+ more deadlines/ }).first().click()
  await page.getByRole('button', { name: /^Show fewer deadlines/ }).first().waitFor()
  await settle(page)
}
const phoneAgenda = (page) => phoneView(page, 'Agenda')
/** The line a repeat that starts Reading helper at half past nine draws on a day to come. */
const startLine = (page) => page.getByRole('button', { name: /^Tidy the reading list, .*starts (Reading helper|at) .*09:30/ }).first().waitFor()
const deadlineDay = async (page) => { await calendar(page); await goToDay(page, workday(2)); await page.getByRole('button', { name: /due.*Show the list$/ }).waitFor(); await settle(page) }
const dueSheet = async (page) => { await deadlineDay(page); await page.getByRole('button', { name: /Show the list$/ }).click(); await inDialog(page).waitFor() }

const calendarTab = { url: '/calendar' }
const scene = (name, title, rest) => ({ name, title, root: PANE, ...calendarTab, open: calendar, ...rest })

const sidebar = async (page) => {
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Calendar' }).click()
  await page.getByRole('complementary', { name: 'Calendar' }).getByTestId('hours-scroll').waitFor()
  await page.mouse.move(700, 450)
  await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur())
}

const VIEWS = [
  // A phone's day opens a third of the way down from the time it is, so what the picture holds moves with the clock. This one is looked at
  // at half past five in the evening, when the hours on screen hold blocks of an hour or more, which the 44px rule is about.
  scene('tab-week', 'Week', { time: '17:30' }),
  scene('tab-month', 'Month', { at: ['desktop'], open: async (page) => { await calendar(page); await pickView(page, 'Month'); await page.getByTestId('month-grid').waitFor(); await settle(page) } }),
  scene('tab-day', 'Day', { at: ['desktop'], open: async (page) => { await calendar(page); await pickView(page, 'Day'); await settle(page) } }),
  scene('tab-next-week', 'The week after', { at: ['desktop'], open: async (page) => { await calendar(page); await step(page, 'Next week'); await page.waitForTimeout(800); await settle(page) } }),
  scene('tab-lists', 'The lists beside the grid', { at: ['desktop'], open: async (page) => { await calendar(page); await toList(page, 'At risk') } }),
  scene('phone-agenda', 'Phone: the days to come as a list', { at: ['phone'], open: phoneAgenda }),
  // A repeat that starts an employee is a line on its day: with its Todo or without one yet, in the week, the month and on a phone.
  scene('starts-week', 'Week: a repeat that starts an agent is a line', { at: ['desktop'], time: '17:30', open: async (page) => { await calendar(page); await startLine(page); await settle(page) } }),
  scene('starts-month', 'Month: the same line', { at: ['desktop'], open: async (page) => { await calendar(page); await pickView(page, 'Month'); await page.getByTestId('month-grid').waitFor(); await page.getByTestId('month-line-work').filter({ hasText: 'Tidy the reading list' }).first().waitFor(); await settle(page) } }),
  scene('starts-phone', 'Phone: the same line in the Agenda', { at: ['phone'], open: async (page) => { await phoneAgenda(page); await startLine(page); await settle(page) } }),
  scene('starts-phone-month', 'Phone: the month, and the day picked in it', { at: ['phone'], open: async (page) => { await phoneView(page, 'Month'); await page.getByTestId('small-month').waitFor() } }),
  scene('tab-week-deadlines', 'Week: the rest of a day\'s deadlines opened', { at: ['desktop'], open: async (page) => { await calendar(page); await openDeadlines(page) } }),
  scene('phone-deadlines', 'Phone: a day with more deadlines than it shows', { at: ['phone'], time: '17:30', open: deadlineDay }),
  scene('phone-due', 'Phone: everything due that day, and at any time', { at: ['phone'], root: DIALOG, open: dueSheet }),
  scene('phone-month', 'Phone: the month', { at: ['phone'], open: async (page) => { await phoneView(page, 'Month'); await page.getByTestId('small-month').waitFor() } }),
  scene('phone-day-off', 'Phone: a day off with an all-day event', { at: ['phone'], time: '17:30', open: async (page) => { await calendar(page); await goToDay(page, workday(4)); await page.waitForTimeout(500) } }),
  scene('phone-day-full', 'Phone: tomorrow', { at: ['phone'], time: '17:30', open: async (page) => { await calendar(page); await goToDay(page, dayFrom(1)); await page.waitForTimeout(500) } }),
  scene('phone-risk', 'Phone: At risk', { at: ['phone'], root: DIALOG, open: async (page) => { await calendar(page); await toList(page, 'At risk') } }),
  scene('phone-unscheduled', 'Phone: Unscheduled', { at: ['phone'], root: DIALOG, open: async (page) => { await calendar(page); await toList(page, 'Unscheduled') } }),
  scene('phone-repeating', 'Phone: Repeating', { at: ['phone'], root: DIALOG, open: async (page) => { await calendar(page); await toList(page, 'Repeating') } }),
  scene('rail', 'The rail: search at its head, and Calendar', { at: ['desktop'], url: '/', root: 'nav[aria-label=Primary]', floats: ['nav[aria-label=Primary] *'], open: async (page) => { await sidebar(page); await page.getByRole('button', { name: 'Search or run a command' }).hover(); await page.waitForTimeout(400) } }),
  scene('search', 'Finding the calendar by search', { at: ['desktop'], url: '/', root: DIALOG, open: async (page) => { await page.getByRole('button', { name: 'Search or run a command' }).click(); await inDialog(page).waitFor(); await inDialog(page).getByTestId('search-scope-pill').click(); await page.keyboard.type('calendar'); await inDialog(page).getByText('Calendar', { exact: true }).first().waitFor(); await page.waitForTimeout(600) } }),
  scene('sidebar', 'The sidebar beside the chat', { at: ['desktop'], url: '/', open: sidebar, root: 'aside[aria-label=Calendar]' }),
  scene('sidebar-lists', 'The sidebar: its lists', { at: ['desktop'], url: '/', root: 'aside[aria-label=Calendar]', open: async (page) => { await sidebar(page); for (const name of ['At risk', 'Unscheduled']) await page.getByRole('complementary', { name: 'Calendar' }).getByRole('button', { name: new RegExp(`^${name}`) }).click(); await page.waitForTimeout(500); await settle(page) } }),
]


/* ── What opens over the calendar ───────────────────────────────────────────── */

/** A popover on a desktop and a sheet on a phone: both are dialogs, and only what is in them is checked. */
const over = (name, title, open, rest) => scene(name, title, { root: DIALOG, open, ...rest })

const DETAILS = [
  over('block-risk', 'A block whose deadline will be missed', openCard('Write the onboarding guide'), { shows: 'will miss' }),
  over('block-done', 'A block that is done', openCard('Draft the release notes', undefined, '[data-tone="done"]'), { shows: 'Done: 1h counted' }),
  over('block-pinned', 'A pinned block', openCard('Book the venue')),
  over('block-guess', 'A block on a guessed estimate', openCard('Review the pricing page')),
  over('block-fixed', 'A fixed time', openCard('Team interview', () => workday(1))),
  over('block-move', 'Moving a block without dragging it', async (page, context) => {
    await openCard('Book the venue')(page, context)
    if (!context.phone) await page.getByRole('button', { name: 'Move…' }).click()
    await page.getByTestId('move-fields').scrollIntoViewIfNeeded()
    // Off the button, whose hover colour is the app's and not the calendar's.
    await page.mouse.move(2, 2)
  }),
  over('event', 'A Google event', openCard('Partner call')),
  over('event-linked', 'An event that became a Todo', openCard('Draft the keynote outline', () => dayFrom(1))),
  over('event-ignored', 'An event on an ignored calendar', openCard('Open day', () => dayFrom(1)), { shows: 'ignored in your calendar settings' }),
  over('event-free', 'An event marked free', openCard('Optional lunch talk', () => dayFrom(2)), { shows: 'marked free' }),
  over('event-all-day', 'An all-day event', async (page, { phone }) => {
    await calendar(page)
    if (phone) { await goToDay(page, dayFrom(2)); await page.getByRole('button', { name: /Show the list$/ }).click() }
    await page.getByTestId('all-day-event').first().click()
    await page.getByTestId('event-detail').waitFor()
  }),
  over('risk-detail', 'A row of At risk, opened', async (page) => {
    await calendar(page)
    await toList(page, 'At risk')
    await press(page, listOf(page, 'At risk').getByRole('button', { name: /quarterly report/ }))
    await page.getByTestId('risk-detail').waitFor()
    await page.waitForTimeout(800)
  }, { shows: 'Will miss' }),
  over('place', 'Placing an unscheduled Todo', async (page) => {
    await calendar(page)
    await toList(page, 'Unscheduled')
    await press(page, listOf(page, 'Unscheduled').getByRole('button', { name: /^Place/ }).first())
    await page.getByTestId('move-fields').waitFor()
  }),
  scene('drag', 'Dragging a block', { at: ['desktop'], open: async (page) => {
    await calendar(page)
    await card(page, 'Book the venue').evaluate((el) => el.scrollIntoView({ block: 'center' }))
    const from = await card(page, 'Book the venue').boundingBox()
    const column = await page.locator(`[data-cal-column="${workday(2)}"]`).boundingBox()
    await page.mouse.move(from.x + 30, from.y + 8)
    await page.mouse.down()
    await page.mouse.move(column.x + 40, from.y - 60, { steps: 12 })
    await page.getByTestId('drag-ghost').waitFor()
  } }),
]

/** A menu on a desktop, and on a phone a sheet of the same things. */
const openAdd = async (page, { phone }) => {
  await calendar(page)
  await page.getByRole('button', { name: 'Add to the calendar' }).click()
  await (phone ? page.getByRole('dialog') : page.getByRole('menu')).waitFor()
}
const fromAddMenu = (item) => async (page, context) => {
  await openAdd(page, context)
  await (context.phone ? page.getByRole('dialog').getByRole('button', { name: item, exact: true }) : page.getByRole('menuitem', { name: item, exact: true })).click()
  await page.getByRole('dialog', { name: new RegExp(`^(New )?${item}`, 'i') }).waitFor()
}
/** Beside the day's name, or on a phone in the menu that names the view. */
const dayMenu = (day) => async (page, { phone }) => {
  await calendar(page)
  if (phone) await goToDay(page, day)
  const [, month, date] = day.split('-')
  const short = new Intl.DateTimeFormat('en-GB', { month: 'short', timeZone: 'UTC' }).format(new Date(Date.UTC(2000, Number(month) - 1, 1)))
  if (phone) await page.getByRole('button', { name: /^View: / }).click()
  else await page.getByRole('button', { name: new RegExp(`^Change \\w+ ${Number(date)} ${short}`) }).first().click()
  await page.getByRole('menu').waitFor()
}
const fromDayMenu = (item) => async (page, context) => {
  await dayMenu(workday(2))(page, context)
  await page.getByRole('menuitem', { name: item }).click()
  await inDialog(page).waitFor()
}
const openSeries = (title) => async (page) => {
  await calendar(page)
  await toList(page, 'Repeating')
  await press(page, listOf(page, 'Repeating').getByRole('button', { name: new RegExp(title) }))
  await inDialog(page).waitFor()
}

const EDITORS = [
  scene('add-menu', 'What can be added', { root: `${MENU}, ${DIALOG}`, open: openAdd }),
  over('block-new', 'New Block time', fromAddMenu('Block time')),
  over('unavailable-new', 'New Unavailable', fromAddMenu('Unavailable')),
  over('event-new', 'New Fixed event', fromAddMenu('Fixed event')),
  over('days-off-new', 'New Days off', fromAddMenu('Days off')),
  over('block-edit', 'Editing a Block time with a note', async (page, { phone }) => { await calendar(page); if (phone) await goToDay(page, workday(1)); await press(page, page.getByRole('button', { name: /^Block time,/ }).first()); await inDialog(page).getByLabel('Note (optional)').waitFor() }),
  over('event-edit', 'Editing a Fixed event that repeats', async (page, { phone }) => { await calendar(page); if (phone) await goToDay(page, workday(3)); await press(page, card(page, 'Team standup')); await inDialog(page).getByLabel('Note (optional)').waitFor() }),
  over('busy-edit', 'Editing a busy block that repeats', async (page, { phone }) => { await calendar(page); if (phone) await goToDay(page, workday(1)); await press(page, card(page, 'Lunch')); await inDialog(page).waitFor() }),
  over('busy-untitled', 'Editing busy time with no title', async (page, { phone }) => { await calendar(page); if (phone) await goToDay(page, workday(2)); await press(page, page.getByRole('button', { name: /^Busy, Unavailable/ }).first()); await inDialog(page).getByLabel('Title (optional)').waitFor() }),
  scene('phone-day-untitled', 'Phone: a whole day blocked out with no title, which reads as Days off', { at: ['phone'], time: '17:30', open: async (page) => { await calendar(page); await goToDay(page, saturday()); await page.getByText(/, day off/).waitFor(); await settle(page) } }),
  scene('day-menu', 'A day\'s menu', { root: MENU, open: dayMenu(workday(2)) }),
  scene('day-menu-changed', 'The menu of a day with changed hours', { root: MENU, open: dayMenu(workday(3)) }),
  over('day-block', 'Block time from a day\'s menu', fromDayMenu('Block time…')),
  over('series-new', 'New repeating Todo', fromAddMenu('Repeating Todo')),
  over('series-invalid', 'New repeating Todo, saved with nothing in it', async (page, context) => { await fromAddMenu('Repeating Todo')(page, context); await page.getByRole('button', { name: 'Save', exact: true }).click(); await page.getByRole('alert').first().scrollIntoViewIfNeeded(); await page.mouse.move(2, 2) }),
  over('series-edit', 'Editing a repeating Todo with its stack full', openSeries('Check the backups'), { shows: 'waiting for room' }),
  over('series-edit-foot', 'The same, its foot', async (page) => { await openSeries('Check the backups')(page); await page.getByRole('button', { name: 'Save', exact: true }).scrollIntoViewIfNeeded() }),
  over('series-monthly', 'Editing a paused monthly one', openSeries('Send the newsletter')),
  over('series-start', 'Editing a repeat that starts an agent on each one', async (page) => { await openSeries('Tidy the reading list')(page); await inDialog(page).getByRole('switch', { name: 'Start them on each one' }).evaluate((el) => el.scrollIntoView({ block: 'center' })); await page.mouse.move(2, 2) }, { shows: 'Start them on each one' }),
  over('series-start-foot', 'The same, its help and its foot', async (page) => { await openSeries('Tidy the reading list')(page); await inDialog(page).getByText(/A change starts nobody at that moment/).scrollIntoViewIfNeeded(); await page.mouse.move(2, 2) }),
  scene('leave-question', 'Leaving the calendar with an editor that has been changed', { root: '[role="alertdialog"]', open: async (page, context) => {
    await fromAddMenu('Block time')(page, context)
    await inDialog(page).getByLabel('Note (optional)').fill('Ring the plumber about the boiler.')
    // The rail's link, pressed; a phone has none in the page, so there it is a step forward to another address, which is what
    // the router is told of Back and Forward.
    const link = page.locator('a[href="/todos"]')
    if (await link.count()) await link.first().evaluate((el) => el.click())
    else await page.evaluate(() => {
      window.history.pushState({ usr: null, key: 'leave', idx: (window.history.state?.idx ?? 0) + 1 }, '', '/todos')
      dispatchEvent(new PopStateEvent('popstate', { state: window.history.state }))
    })
    await page.getByRole('alertdialog').waitFor()
    await page.mouse.move(2, 2)
  }, shows: 'Leave the calendar?' }),
  over('series-delete', 'Deleting a repeating Todo', async (page) => { await openSeries('Check the backups')(page); await page.getByRole('button', { name: 'Delete', exact: true }).click(); // To the end of the form, where the question is the last thing in it and sits over nothing.
    await page.getByRole('button', { name: /^Delete and close/ }).evaluate((button) => { for (let el = button.parentElement; el; el = el.parentElement) if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)) { el.scrollTop = el.scrollHeight; break } })
    await page.mouse.move(2, 2) }),
]

/* ── The scheduler ──────────────────────────────────────────────────────────── */

/** The scheduler's panel, opened from its button if it is not open. */
const bar = (page) => page.getByTestId('scheduler-bar').first()
const openBar = async (page) => { await calendar(page); await page.getByTestId('scheduler-status').first().click(); await bar(page).waitFor() }
const history = async (page) => {
  await openBar(page)
  await bar(page).getByRole('button', { name: 'Calendar history' }).click()
  await page.getByTestId('runs-list').waitFor()
}
const changes = async (page) => {
  await history(page)
  await page.getByRole('tab', { name: 'Recent changes' }).click()
  await page.getByTestId('recent-changes').waitFor()
  await page.mouse.move(2, 2)
}
/** A row of what others changed, brought to the top of the list. */
const changeRow = (words) => async (page) => {
  await changes(page)
  await page.getByTestId('recent-changes').locator('li').filter({ hasText: words }).first().evaluate((el) => el.scrollIntoView({ block: 'start' }))
}
const REPEATED = /Todos? added by repeating Todos/
const openRepeated = async (page) => {
  await changes(page)
  const row = page.getByTestId('recent-changes').locator('li').filter({ hasText: REPEATED }).last()
  await row.getByRole('button', { expanded: false }).click()
  await row.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await page.mouse.move(2, 2)
}
const openRun = (words) => async (page) => {
  await history(page)
  await page.getByTestId('runs-list').getByRole('button', { name: words }).first().click()
  await page.getByTestId('run-detail').waitFor()
}
const runNow = async (page) => { await openBar(page); await bar(page).getByRole('button', { name: 'Run the scheduler now' }).click(); await bar(page).getByRole('alert').last().waitFor() }
/** The gateway's answer with parts of it changed, for a state that would take hours to come about. */
const answering = (pattern, change) => async (page) => {
  await page.route(pattern, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback()
    const response = await route.fetch()
    return route.fulfill({ response, json: change(await response.json()) })
  })
}
const refusing = (pattern, status, body, method = 'POST') => async (page) => {
  await page.route(pattern, (route) => (route.request().method() === method ? route.fulfill({ status, json: body }) : route.fallback()))
}
const CALENDAR_READ = /\/api\/calendar\?/
const lastRun = (run) => answering(CALENDAR_READ, (body) => ({ ...body, changedSinceSeen: [], lastRun: { ...body.lastRun, changeCount: 0, ...run } }))

/** Looked at before the rest: the gateway gives a run that says nothing up as failed some minutes after the seed starts it. */
const RUN_GOING = [
  over('bar-running', 'The scheduler running, and Google to be reconnected', openBar, { who: 'ravi', shows: 'Running' }),
  over('bar-follow-up', 'Run now while a run is going', runNow, { who: 'ravi', shows: 'A run is already going' }),
]

const SCHEDULER = [
  over('review', 'What changed since you last looked', async (page) => { await openBar(page); await page.getByTestId('changes-review').waitFor() }),
  over('runs', 'Calendar history: the runs', history),
  over('runs-foot', 'Calendar history: skipped runs', async (page) => { await history(page); await page.getByTestId('runs-list').locator('li').last().scrollIntoViewIfNeeded() }),
  over('changes', 'Recent changes by others', changes),
  over('changes-series', 'Recent changes: repeating Todos edited, skipped and deleted', changeRow('Clear the inbox')),
  over('changes-calendar', 'Recent changes: one the calendar skipped itself', changeRow('Read the industry news')),
  over('changes-repeated', 'Recent changes: the Todos repeating ones made, folded', changeRow(REPEATED)),
  over('changes-repeated-open', 'The same, opened', openRepeated),
  over('changes-undo', 'Recent changes: one with Undo', changeRow('Interview preparation')),
  over('changes-member', 'Recent changes, a member', changes, { who: 'mia' }),
  over('runs-member', 'Calendar history, a member', history, { who: 'mia' }),
  over('run-applied', 'A run that changed something', openRun(/2 changes|3 changes|4 changes|1 change/)),
  over('run-failed', 'A run stopped at its deadline', openRun(/Stopped at its deadline/), { shows: 'Stopped at its deadline' }),
  over('undo', 'Undoing a run, told before it is done', async (page) => { await openBar(page); await bar(page).getByRole('button', { name: 'Undo the last run' }).click(); await page.getByTestId('undo-preview').waitFor() }),
  over('undo-refused', 'An undo the gateway refuses', async (page) => {
    await openBar(page)
    await bar(page).getByRole('button', { name: 'Undo the last run' }).click()
    await page.getByRole('button', { name: 'Undo run', exact: true }).click()
    await inDialog(page).getByRole('alert').waitFor()
    await page.mouse.move(2, 2)
  }, { setup: refusing('**/api/calendar/runs/*/undo*', 409, { error: 'A later run has changed the calendar since', code: 'calendar_run_not_latest' }), shows: 'A later run has changed' }),
  over('bar-held', 'Held: the model has no known price', openBar, { who: 'hana', shows: 'price is not known' }),
  over('bar-held-run-now', 'Held, after Run now', runNow, { who: 'hana', shows: 'Not started: it is on hold' }),
  over('bar-problem', 'Held by the config file, and Google failing', openBar, { who: 'priya', shows: 'config file has a problem' }),
  over('bar-not-run', 'Nothing on the calendar yet', openBar, { who: 'vic', shows: 'Not run yet' }),
  over('bar-failed', 'The last run failed', openBar, { setup: lastRun({ status: 'failed', failReason: 'no_submit' }), shows: 'Ended without a plan' }),
  over('bar-interrupted', 'The last run was cut off by a restart', openBar, { setup: lastRun({ status: 'interrupted', failReason: null }), shows: 'The gateway restarted during it' }),
  over('runs-none', 'Calendar history with no runs', async (page) => { await openBar(page); await bar(page).getByRole('button', { name: 'Calendar history' }).click(); await inDialog(page).getByText('has not run yet').waitFor() }, {
    who: 'vic',
    // The sandbox's own scheduler ticks on the hour and files a skip, which would end the empty state at 08:00, 09:00 and so on.
    setup: answering(/\/api\/calendar\/runs\?/, () => ({ runs: [] })),
  }),
]

/* ── Off, empty and failing ─────────────────────────────────────────────────── */

const showing = (words) => async (page) => { await page.getByText(words).first().waitFor(); await settle(page) }

/** A notification as the gateway sends one to the page, worded as calendar/notices.ts words them. */
const NOTICES = {
  block_start: { title: 'Starting at 14:10: Draft the release notes', body: 'SAN-1 · until 14:45' },
  daily_plan: { title: "Today's plan: 12 blocks", body: ['09:30–10:30 Draft the release notes', '10:45–12:00 Write the onboarding guide', '12:00–12:20 Draft the release notes', '12:20–13:00 Write the onboarding guide', '14:10–14:45 Prepare the quarterly report with figures from every department', '14:45–15:00 Check the backups', '15:00–15:15 Chase the invoices', '15:15–15:30 Busy', '15:30–16:15 Review the pricing page', '16:15–16:45 Weekly review of everything still open', 'and 2 more'].join('\n') },
}
/** The app's own notices draw their button at this height, whatever they are about. */
const NOTICE_TOUCH = 34
const sockets = new WeakMap()
/** Stands in for the gateway's end of the socket, which takes no sign-in from this browser's headers. */
const listening = async (page) => { await page.routeWebSocket(/\/ws$/, (socket) => { sockets.set(page, socket) }) }
const notice = (kind) => async (page) => {
  await calendar(page)
  const payload = { entity: 'calendar', owner: '@operator', kind: 'notice', notice: { kind, key: 'check', at: new Date().toISOString(), ...NOTICES[kind] } }
  sockets.get(page).send(JSON.stringify({ event: 'company:changed', payload }))
  await page.locator('[data-notices]').waitFor()
}

const hooks = (name, title, query, rest) => ({
  name, title, url: `/hooks${query}`, root: '[data-testid=run-log]', touch: null,
  open: async (page) => { await page.getByRole('table', { name: 'Hook run log' }).waitFor(); await page.getByTestId('run-log').evaluate((el) => { el.style.scrollMarginTop = '96px'; el.scrollIntoView({ block: 'start' }) }); await settle(page) }, ...rest,
})

const STATES = [
  hooks('hooks-runs', 'The hook history', ''),
  hooks('hooks-suppressed', 'The hook history: a run held back from a loop', '?outcome=suppressed', { shows: 'suppressed' }),
  hooks('hooks-calendar', 'A hook that only hears calendar events, and has fired: its runs say whose calendar', '?hook=watch-busy-time', {
    root: ':has(> [data-testid=run-log])',
    open: async (page) => { await page.getByTestId('hook-row-watch-busy-time').getByText(/^fired /).waitFor(); await page.getByTestId('run-log').getByText(/calendar of /).first().waitFor(); await settle(page) },
  }),
  scene('notice-block-member', 'The same for a member', { who: 'mia', root: '[data-notices]', touch: NOTICE_TOUCH, setup: listening, open: notice('block_start') }),
  scene('notice-plan-member', 'The day\'s plan for a member', { who: 'mia', root: '[data-notices]', touch: NOTICE_TOUCH, setup: listening, open: notice('daily_plan') }),
  scene('notice-block', 'A notification that work starts soon', { root: '[data-notices]', touch: NOTICE_TOUCH, setup: listening, open: notice('block_start') }),
  scene('notice-plan', 'A notification of the day\'s plan', { root: '[data-notices]', touch: NOTICE_TOUCH, setup: listening, open: notice('daily_plan') }),
  scene('turn-on', 'A calendar its owner has not turned on', { who: 'ned', root: '[data-calendar-placeholder=turn-on]', open: showing('Your calendar is not turned on') }),
  scene('load-failed', 'The calendar could not be read', { open: showing("Couldn't load the calendar"), setup: refusing(CALENDAR_READ, 500, { error: 'The calendar could not be read' }, 'GET') }),
  scene('write-refused', 'A re-plan the gateway refuses', {
    at: ['desktop'], root: DIALOG, setup: refusing('**/api/calendar/replan-from-now', 409, { error: 'Your calendar is off', code: 'calendar_owner_off' }),
    open: async (page) => { await openBar(page); await page.getByRole('button', { name: 'Re-plan from now' }).click(); await page.getByRole('alert').first().waitFor() },
  }),
  scene('member', 'A member\'s own calendar', { who: 'mia', time: '17:30' }),
  scene('member-lists', 'A member\'s lists', { who: 'mia', open: async (page) => { await calendar(page); await toList(page, 'Repeating') } }),
]

/* ── Settings → Calendar ────────────────────────────────────────────────────── */

const settings = (name, title, open, rest = {}) => {
  const member = rest.who !== undefined
  return { name, title, url: member ? '/calendar/settings' : '/settings/calendar', root: member ? MEMBER_SETTINGS : '[data-settings-section=calendar]', touch: SETTINGS_TOUCH, open, ...rest }
}
const section = (title) => async (page) => {
  const heading = page.getByText(title, { exact: true }).first()
  await heading.waitFor()
  await page.waitForTimeout(600)
  await heading.evaluate((el) => el.scrollIntoView({ block: 'start' }))
  await settle(page)
}
const status = (change) => answering('**/api/calendar/google/status*', (body) => ({ ...body, ...change }))
const DISCONNECTED = { connected: false, account: undefined, status: null, lastSyncAt: null, lastError: null, calendars: undefined }
const connecting = async (page) => {
  await page.getByRole('button', { name: 'Connect Google' }).click()
  await page.getByText('2. Paste the address back').waitFor()
  await settle(page)
}
const configFile = (page) => page.getByRole('textbox', { name: 'Config file' })

const notified = answering('**/api/calendar/config', (body) => ({ ...body, settings: { ...body.settings, notify: { blockStart: true, leadMin: 10, dailyPlan: true } } }))

const planner = (state) => answering('**/api/calendar/settings*', (body) => ({ ...body, planner: state }))
const spending = answering('**/api/calendar/config*', (body) => ({
  ...body,
  spend: [
    { owner: '@operator', name: 'You', runs: 5, costUsd: 2.4, runsCostUsd: 1.9, chatsCostUsd: 0.5, chats: 2, costUnknownRuns: 0 },
    { owner: 'user:a', name: 'Rae', runs: 3, costUsd: 0.6, runsCostUsd: 0.6, chatsCostUsd: 0, chats: 0, costUnknownRuns: 1 },
  ],
}))

const SETTINGS = [
  settings('settings', 'Settings → Calendar', section('Google Calendar'), { shows: 'Connected' }),
  settings('settings-turn-off', 'Turning a calendar off: what stops', async (page) => {
    await page.getByRole('button', { name: 'Turn calendar off' }).click()
    await inDialog(page).waitFor()
    await settle(page)
  }, { root: DIALOG, shows: 'Nothing is deleted' }),
  settings('settings-rules', 'Events that become Todos', section('Events that become Todos')),
  settings('settings-time', 'Working time', section('Working time')),
  settings('settings-plan', 'Planning', section('Planning')),
  settings('settings-runs', 'The scheduler, with its planner', section('Scheduler'), { shows: 'Chat with it' }),
  settings('settings-planner-offer', 'A calendar that was on before: one button makes the planner', section('Scheduler'), { setup: planner({ employee: null, offer: true, unavailable: null }), shows: 'Add the planner' }),
  settings('settings-planner-wait', 'No planner while owners share the operator', section('Scheduler'), { setup: planner({ employee: null, offer: false, unavailable: 'operator_account_unset' }), shows: 'which owner account is the operator' }),
  settings('settings-planner-refused', 'The planner refused, in words, with the problems', async (page) => {
    await section('Scheduler')(page)
    await page.getByRole('button', { name: 'Add the planner' }).click()
    await page.getByTestId('planner-refused').waitFor()
    await settle(page)
  }, { setup: async (page) => { await planner({ employee: null, offer: true, unavailable: null })(page); await refusing('**/api/calendar/planner', 409, { error: 'x', code: 'planner_would_hold_runs', problems: ['engine "sample" is not allowed here'] })(page) }, shows: 'would hold this calendar' }),
  settings('settings-cost', 'This month: runs and chats, per person', section('Run limits'), { setup: spending, shows: '2 chats' }),
  settings('settings-file', 'The config file', async (page) => { await configFile(page).waitFor(); await configFile(page).evaluate((el) => el.scrollIntoView({ block: 'center' })); await settle(page) }),
  settings('settings-notify', 'Notifications, both on', section('Notifications'), { setup: notified }),
  settings('settings-client', 'The OAuth client', section('Google OAuth client')),
  settings('settings-schedule', 'Editing a schedule', async (page) => { await page.getByRole('button', { name: /^Edit / }).first().click(); await inDialog(page).waitFor() }, { root: DIALOG }),
  settings('settings-disconnect', 'Disconnecting Google', async (page) => { await page.getByRole('button', { name: 'Disconnect' }).click(); await inDialog(page).waitFor() }, { root: DIALOG }),
  settings('settings-connect', 'Connecting Google, the operator', connecting, { setup: status(DISCONNECTED) }),
  settings('settings-no-client', 'No OAuth client yet, the operator', section('Google Calendar'), { setup: status({ ...DISCONNECTED, clientConfigured: false }) }),
  settings('member-connect', 'Connecting Google, a member', connecting, { who: 'vic' }),
  settings('member-no-client', 'No OAuth client yet, a member', section('Google Calendar'), { who: 'vic', setup: status({ ...DISCONNECTED, clientConfigured: false }) }),
  settings('member-settings', 'A member\'s settings, connected', section('Google Calendar'), { who: 'mia', shows: 'Connected' }),
  settings('member-sync-failing', 'A member\'s sync failing', section('Google Calendar'), { who: 'priya', shows: 'Sync failing' }),
  settings('member-reconnect', 'A member\'s access taken back', section('Google Calendar'), { who: 'ravi', shows: 'Reconnect needed' }),
  settings('member-file-problems', 'A config file with problems', async (page) => { await configFile(page).waitFor(); await configFile(page).evaluate((el) => el.scrollIntoView({ block: 'center' })); await settle(page) }, { who: 'priya', shows: 'on hold until this is fixed' }),
  settings('member-notify', 'A member\'s notifications, both on', section('Notifications'), { who: 'mia', setup: notified }),
  settings('member-held', 'Runs held by a model with no price', section('Scheduler'), { who: 'hana', shows: 'Scheduler runs are on hold' }),
  settings('member-off', 'A member\'s settings, calendar off', showing('Turn calendar on'), { who: 'ned' }),
]

/* ── The Todo page, and private boards ──────────────────────────────────────── */

/** A phone folds the rail away under the title. */
const showRail = async (page, { phone }) => {
  if (phone) await page.getByRole('button', { name: 'All properties' }).click()
  await page.getByTestId('rail-schedule').first().waitFor()
}
/** The Todo page's own date rows, drawn at its height with or without a calendar. */
const PAGE_ROWS = ['[data-testid=rail-start]', '[data-testid=rail-due]']
const todoPage = (name, title, id, rest) => ({
  name, title, url: ({ world }) => `/todos/${id(world)}`, root: '[data-testid=rail-schedule]', allowTargets: PAGE_ROWS,
  open: async (page, context) => { await showRail(page, context); await page.waitForTimeout(900); await page.getByTestId('rail-schedule').first().evaluate((el) => el.scrollIntoView({ block: 'start' })) }, ...rest,
})
/** On a personal board nothing may offer to give a Todo to an employee. */
const offersNobody = async (page, testIds) => {
  for (const testId of testIds) if (await page.getByTestId(testId).locator('visible=true').count()) throw new Error(`a Todo on a personal board shows ${testId}`)
}
const dispatchRow = (testId) => async (page, context) => {
  await showRail(page, context)
  await page.waitForTimeout(900)
  await page.getByTestId(testId).first().evaluate((el) => el.scrollIntoView({ block: 'center' }))
}
const pickEstimate = async (page) => { await page.getByTestId('rail-schedule-estimate').first().click(); await page.getByTestId('schedule-picker-estimate').waitFor() }

const TODO = [
  todoPage('todo-rail', 'A Todo\'s schedule fields', (world) => world.ids.guide),
  todoPage('todo-rail-default', 'A Todo with nothing set', (world) => world.ids.sort),
  todoPage('todo-rail-estimate', 'Choosing an estimate', (world) => world.ids.review, { root: '[data-testid=schedule-picker-estimate]', open: async (page, context) => { await showRail(page, context); await page.waitForTimeout(600); await pickEstimate(page) } }),
  todoPage('todo-rail-collaborator', 'The same for a collaborator', (world) => world.shared.brochure, { who: 'mia' }),
  todoPage('todo-reopen', 'A skipped Todo its member may open again', (world) => world.shared.skipped, { who: 'mia', root: 'div:has(> [data-testid=task-reopen])', touch: 36, open: async (page) => { await page.getByTestId('task-reopen').waitFor(); await page.waitForTimeout(900) } }),
  todoPage('todo-dispatch', 'Dispatch, now or later, under the schedule fields', (world) => world.ids.tidy, { root: 'div:has(> [data-testid=rail-dispatch])', open: dispatchRow('rail-dispatchLater') }),
  todoPage('todo-dispatch-later', 'Choosing when to dispatch', (world) => world.ids.tidy, { root: '[data-testid=dispatch-picker]', open: async (page, context) => { await dispatchRow('rail-dispatchLater')(page, context); await page.getByTestId('rail-dispatchLater').click(); await page.getByTestId('dispatch-picker').waitFor(); await page.waitForTimeout(500) } }),
  todoPage('todo-dispatch-set', 'A dispatch set for later', (world) => world.ids.survey, { root: '[data-testid=rail-scheduled-dispatch]', open: dispatchRow('rail-scheduled-dispatch') }),
  todoPage('todo-dispatch-personal', 'A Todo on the personal board with no agent: it offers the field, and no Dispatch', (world) => world.ids.errand, { open: async (page, context) => { await showRail(page, context); await page.waitForTimeout(900); await offersNobody(page, ['rail-dispatch', 'rail-dispatchLater', 'rail-auto-start']); if (!await page.getByTestId('rail-assignee').locator('visible=true').count()) throw new Error('a personal Todo offers no agent field') } }),
  todoPage('todo-dispatch-own', 'A Todo on the personal board given to one of its own agents: Dispatch', (world) => world.ids.given, { root: 'div:has(> [data-testid=rail-dispatch])', open: dispatchRow('rail-dispatch') }),
  todoPage('todo-employee-own', 'Choosing its agent: the board\'s own, and nobody else', (world) => world.ids.errand, {
    root: 'div:has(> div > [data-testid=assignee-search]), [role=dialog]', allowTargets: ['*'],
    open: async (page, context) => { await showRail(page, context); await page.waitForTimeout(900); await page.getByTestId('rail-assignee').locator('visible=true').first().click(); await page.getByTestId('assignee-option-unassign').or(page.locator('[data-testid^=assignee-option-]').first()).first().waitFor(); await offersNobody(page, ['assignee-option-assistant']); await page.waitForTimeout(400) },
  }),
  todoPage('todo-personal-member', 'A Todo on a member\'s own personal board', (world) => world.shared.gift, { who: 'mia', root: '[data-testid=task-props-rail]', allowTargets: ['*'], open: async (page, context) => { await showRail(page, context); await page.waitForTimeout(900); await offersNobody(page, ['rail-dispatch', 'rail-dispatchLater', 'rail-auto-start', 'rail-assignee', 'chip-assignee']) } }),
  todoPage('todo-rail-viewer', 'The same for a viewer', (world) => world.shared.brochure, { who: 'vic' }),
]

/** The board's header draws its buttons at this height, the private switch among them. */
const BOARD_TOUCH = 36
const board = (name, title, open, rest) => ({ name, title, url: ({ world }) => `/todos/b/${world.boards.hiring}`, root: DIALOG, touch: BOARD_TOUCH, open, ...rest })
const privateSwitch = (page) => page.getByRole('switch', { name: 'Private board' }).locator('visible=true').first()
const armedCard = async (page) => { const chip = page.getByTestId('card-dispatches').locator('visible=true').first(); await chip.waitFor(); await chip.evaluate((el) => el.scrollIntoView({ block: 'center' })); await settle(page); return chip }
const personalBoard = { url: ({ world }) => `/todos/b/${world.boards.personal}` }
const studioBoard = { url: ({ world }) => `/todos/b/${world.boards.studio}` }
/** The employees on a board, opened from its header. */
const employeesOn = async (page) => { await page.getByTestId('board-share').locator('visible=true').first().click(); await page.getByTestId('board-employee-assistant').waitFor(); await page.getByTestId('board-employees').evaluate((el) => el.scrollIntoView({ block: 'end' })); await page.mouse.move(2, 2) }
/** The app's filled red button, whose words are fainter than AA wherever it is drawn. */
const FILLED_RED = '[data-testid=board-employee-assistant] .button--danger'
/** Only who owns a private board may change who is on it. */
const closedList = async (page) => {
  await page.getByText('Compare the candidate notes').locator('visible=true').first().waitFor()
  if (await page.getByTestId('board-share').locator('visible=true').count()) throw new Error('a collaborator is offered who is on a private board')
}
/** Your employees, opened from the personal board's header. */
const ownOn = async (page) => { await page.getByTestId('board-share').locator('visible=true').first().click(); await page.getByTestId('own-employees').waitFor(); await page.getByTestId('board-employee-illustrator').waitFor(); await page.getByTestId('own-employees').evaluate((el) => el.scrollIntoView({ block: 'start' })); await page.mouse.move(2, 2) }
const nobody = async (page) => {
  await page.route('**/api/personal-employees', (route) => (route.request().method() === 'GET' ? route.fulfill({ json: { employees: [] } }) : route.fallback()))
}
const OWN = [
  board('own-employees', 'Your agents: the planner and one more, and one added before', ownOn, { ...personalBoard, allowTargets: ['*'] }),
  board('own-employees-none', 'Your agents: nobody yet', async (page) => { await page.getByTestId('board-share').locator('visible=true').first().click(); await page.getByText('You have none yet.').waitFor(); await page.mouse.move(2, 2) }, { ...personalBoard, setup: nobody }),
  board('own-employees-adding', 'Adding one: a name, what it does, an engine and model', async (page) => { await ownOn(page); await page.getByRole('button', { name: 'Add an agent' }).click(); await page.getByLabel('What it does').fill('Keeps the notes from my calls.'); await page.getByLabel('Name').fill('Note taker'); await page.getByTestId('own-employee-form').scrollIntoViewIfNeeded(); await page.mouse.move(2, 2) }, personalBoard),
  board('own-employees-change', 'Changing one', async (page) => { await ownOn(page); await page.getByRole('button', { name: /^Change Reading helper/ }).click(); await page.getByTestId('own-employee-form').scrollIntoViewIfNeeded(); await page.mouse.move(2, 2) }, personalBoard),
  board('own-employees-remove', 'Removing one: asked once more, and told what stays', async (page) => { await ownOn(page); await page.getByRole('button', { name: /^Remove Reading helper/ }).click(); await page.getByText(/Its chats stay/).waitFor(); await page.mouse.move(2, 2) }, { ...personalBoard, allowContrast: ['[data-testid^=own-employee-] .button--danger'] }),
  board('own-employees-before-remove', 'Taking one added before off', async (page) => { await ownOn(page); await page.getByTestId('board-employee-illustrator').getByRole('button', { name: /^Remove/ }).click(); await page.waitForTimeout(400); await page.mouse.move(2, 2) }, { ...personalBoard, allowContrast: ['[data-testid=board-employee-illustrator] .button--danger'] }),
]
const PRIVATE = [
  board('board-employees', 'The agents on a private board', employeesOn),
  board('board-employees-remove', 'Taking an agent off it', async (page) => { await employeesOn(page); await page.getByTestId('board-employee-assistant').getByRole('button', { name: /^Remove/ }).click(); await page.waitForTimeout(400) }, { allowContrast: [FILLED_RED] }),
  board('board-employees-member', 'The agents on a board a member made', employeesOn, { who: 'mia', url: ({ world }) => `/todos/b/${world.boards.shoots}` }),
  ...OWN,
  board('board-collaborator', 'A private board, to a collaborator', closedList, { who: 'ned', root: '[data-slot=large-title-header]' }),
  board('board-dispatch', 'A card that dispatches later', armedCard, { ...studioBoard, root: ':has(> [data-testid=card-dispatches])' }),
  board('board-dispatch-menu', 'Its menu', async (page) => { await (await armedCard(page)).click({ button: 'right' }); await page.getByTestId('board-card-dispatch').waitFor() }, { ...studioBoard, at: ['desktop'], root: MENU }),
  board('personal-menu', 'A card on the personal board: its menu', async (page) => { await page.getByText('Collect the parcel').locator('visible=true').first().click({ button: 'right' }); await page.getByRole('menu').waitFor(); await offersNobody(page, ['board-card-dispatch']) }, { ...personalBoard, at: ['desktop'], root: MENU }),
  board('personal-menu-employee', 'The same card, its Agent list: the board\'s own', async (page) => { await page.getByText('Collect the parcel').locator('visible=true').first().click({ button: 'right' }); await page.getByTestId('assign-employee').click(); await page.getByTestId('assign-employee-flyout').waitFor(); await offersNobody(page, ['assign-employee-assistant']) }, { ...personalBoard, at: ['desktop'], root: MENU }),
  board('personal-menu-dispatch', 'A card whose agent holds it: Dispatch', async (page) => { await page.getByText('Book the dentist').locator('visible=true').first().click({ button: 'right' }); await page.getByTestId('board-card-dispatch').waitFor() }, { ...personalBoard, at: ['desktop'], root: MENU }),
  board('personal-new', 'A new Todo on the personal board', async (page) => { await page.getByRole('button', { name: 'New todo', exact: true }).locator('visible=true').first().click(); await page.getByTestId('todo-new-person-chip').waitFor(); await offersNobody(page, ['todo-new-assignee-chip']) }, { ...personalBoard, allowTargets: ['[data-testid=todo-new-title]'] }),
  board('personal-search', 'Assigning a personal Todo from search', async (page) => {
    await page.getByRole('button', { name: 'Search or run a command' }).click()
    await inDialog(page).waitFor()
    await page.keyboard.type('Collect the parcel')
    await page.getByTestId('workbench-row-assignee').click()
    await page.getByTestId('assignee-option-@operator').waitFor()
    await offersNobody(page, ['assignee-option-assistant'])
  }, { ...personalBoard, at: ['desktop'] }),
  board('private-move', 'Moving a Todo off a private board', async (page, context) => {
    await page.getByText('Compare the candidate notes').locator('visible=true').first().click()
    if (context.phone) await page.getByRole('button', { name: 'All properties' }).click()
    await page.getByTestId('rail-department').first().click()
    await page.getByTestId(`department-option-${context.world.boards.studio}`).click()
    await page.getByTestId('private-move-dialog').waitFor()
  }, { root: '[data-testid=private-move-dialog]', touch: 44 }),
  board('private-board', 'A private board', async (page) => { await page.getByText('Compare the candidate notes').locator('visible=true').first().waitFor() }, { root: 'header' }),
  board('private-off', 'Making a board not private', async (page) => { await page.getByText('Compare the candidate notes').locator('visible=true').first().waitFor(); await privateSwitch(page).focus(); await page.keyboard.press('Space'); await page.getByTestId('board-public-dialog').waitFor() }, { touch: 44 }),
  board('private-switcher', 'Private boards in the board menu', async (page) => { await page.getByTestId('board-switcher').locator('visible=true').first().click(); await page.getByRole('menu').waitFor() }, { at: ['desktop'], root: MENU }),
  board('private-new', 'A new board', async (page) => { await page.getByTestId('board-switcher').locator('visible=true').first().click(); await page.getByTestId('board-new').click(); await inDialog(page).waitFor() }, { at: ['desktop'] }),
]

export const SCENES = [...RUN_GOING, ...VIEWS, ...DETAILS, ...EDITORS, ...SCHEDULER, ...STATES, ...SETTINGS, ...TODO, ...PRIVATE]
