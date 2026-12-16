// The calendar's shell (specs/013-todo-calendar): the rail section and its sidebar, the calendar's tab, the phone's
// calendar and More sheet, and the calendar-off state. screens.mjs spreads them into SCREENS.
//
// The screens marked `calendar` need a sandbox with the calendar on, which capture-ui.sh seeds when one of them is named.
// `calendar-off` needs the other sandbox, the one every other screen reads, where it is switched off.

import { asMember } from './screens-admin.mjs'

const PLAN_READY = 'Add a step for the changelog'

/** The day, inside `place`. The person's own calendar starts off, and the first of these captures turns it on. */
async function showDay(place) {
  const day = place.getByTestId('scheduler-bar').first()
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

export const CALENDAR_SCREENS = [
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
    readyLocator: (page) => page.getByTestId('scheduler-bar').or(page.getByRole('button', { name: 'Turn on calendar' })).first(),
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
    name: 'calendar-off',
    title: 'Calendar switched off: its address',
    url: () => '/calendar',
    ready: 'Calendar is off',
  },
]
