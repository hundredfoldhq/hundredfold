// The Planned line of a Todo, its board card, the line a repeating Todo's Todo carries, and the Activity tab's first line
// (plan calls C62 to C64). They need the sandbox `seed.mjs` makes with HUNDREDFOLD_CAPTURE_SEED_PLANNED, which capture-ui.sh
// sets when one of them is named. On a build from before the Planned line they show the page as it was.

const TODO_READY = 'Neutral fixture used for interface captures.'

/** Brings the Schedule group of the Todo page into view and gives the plan a moment to be placed and read. */
async function showSchedule(page) {
  await page.waitForTimeout(2500)
  // On a phone the properties are folded away under one button.
  const properties = page.getByRole('button', { name: /All properties/ })
  if (await properties.isVisible()) await properties.click()
  await page.getByTestId('rail-schedule').first().scrollIntoViewIfNeeded({ timeout: 5_000 }).catch(() => {})
  await page.mouse.move(0, 0)
  await page.waitForTimeout(500)
}

async function openActivity(page) {
  await page.getByRole('tab', { name: /^Activity/ }).locator('visible=true').first().click()
  await page.mouse.move(0, 0)
  await page.waitForTimeout(500)
}

export const PLANNED_SCREENS = [
  {
    name: 'todo-preferred-time',
    calendar: true,
    title: 'Todo page, Schedule: walking the dog around lunchtime, placed where a meeting leaves room, and why',
    url: (f) => `/todos/${f.preferredTodos.taken}`,
    ready: TODO_READY,
    prepare: showSchedule,
  },
  {
    name: 'todo-planned-scheduled',
    calendar: true,
    title: 'Todo page, Schedule: planned over three days',
    url: (f) => `/todos/${f.plannedTodos.scheduled}`,
    ready: TODO_READY,
    prepare: showSchedule,
  },
  {
    name: 'todo-planned-none',
    calendar: true,
    title: 'Todo page, Schedule: Not scheduled, and why',
    url: (f) => `/todos/${f.plannedTodos.none}`,
    ready: TODO_READY,
    prepare: showSchedule,
  },
  {
    name: 'todo-planned-repeat',
    calendar: true,
    title: 'Todo page, Schedule: a Todo a repeating Todo made, which says so once',
    url: (f) => `/todos/${f.plannedTodos.occurrence}`,
    ready: 'Stretch break',
    prepare: showSchedule,
  },
  {
    name: 'todo-planned-card',
    calendar: true,
    viewports: ['desktop'],
    title: 'Board card: the next block of a planned Todo',
    url: () => '/todos',
    ready: 'Prepare the quarterly summary',
    prepare: async (page) => {
      await page.waitForTimeout(3000)
      await page.mouse.move(0, 0)
    },
  },
  {
    name: 'todo-planned-activity',
    calendar: true,
    title: 'Todo page, Activity: who made the Todo, from a repeating Todo',
    url: (f) => `/todos/${f.plannedTodos.occurrence}`,
    ready: 'Stretch break',
    prepare: openActivity,
  },
]
