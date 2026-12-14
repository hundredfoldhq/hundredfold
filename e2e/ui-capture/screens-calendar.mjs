// The calendar's shell (specs/013-todo-calendar): the rail section and its sidebar, the calendar's tab, the phone's
// calendar and More sheet, and the calendar-off state. screens.mjs spreads them into SCREENS.
//
// The screens marked `calendar` need a sandbox with `calendar.enabled: true`, which capture-ui.sh seeds when one of
// them is named. `calendar-off` is the other sandbox, the default one.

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
    name: 'calendar-off',
    title: 'Calendar switched off: its address',
    url: () => '/calendar',
    ready: 'Calendar is off',
  },
]
