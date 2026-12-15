// The calendar's shell (specs/013-todo-calendar): the rail section and its sidebar, the calendar's tab, the phone's
// calendar and More sheet, and the calendar-off state. screens.mjs spreads them into SCREENS.
//
// The screens marked `calendar` need a sandbox with `calendar.enabled: true`, which capture-ui.sh seeds when one of
// them is named. `calendar-off` is the other sandbox, the default one.

import { asMember } from './screens-admin.mjs'

const PLAN_READY = 'Add a step for the changelog'
const EMPTY_DAY = 'Nothing scheduled today'

async function openCalendarSection(page) {
  await page.getByRole('navigation', { name: 'Primary' }).getByRole('button', { name: 'Calendar' }).click()
  await page.getByRole('complementary', { name: 'Calendar' }).getByText(EMPTY_DAY).waitFor({ timeout: 10_000 })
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
      await page.getByTestId('pane-calendar-view').getByText(EMPTY_DAY).waitFor({ timeout: 10_000 })
      await putDown(page)
    },
  },
  {
    name: 'calendar-phone',
    calendar: true,
    viewports: ['narrow'],
    title: 'Phone: the calendar, over the bottom bar',
    url: () => '/calendar',
    ready: EMPTY_DAY,
    prepare: (page) => page.waitForTimeout(600),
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
