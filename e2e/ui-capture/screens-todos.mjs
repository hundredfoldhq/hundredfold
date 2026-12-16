// The Todos screens the board, the Todo page and the dialogs' entries do not reach: Needs you, a Todo's other tabs,
// its sub-board as a tab, quick capture, and an attachment opened in the viewer (a tab beside the Todo on a desktop,
// the full-screen `/view` page on a phone).
const TODO_READY = 'Neutral fixture used for interface captures.'

async function openTodoTab(page, name) {
  await page.getByRole('tab', { name: new RegExp(`^${name}`) }).locator('visible=true').first().click()
  // The strip scrolls the chosen tab into view, leaving the pointer over a neighbour; move it off so the
  // picture and the contrast audit see the row at rest, not a hovered tab.
  await page.mouse.move(0, 0)
  await page.waitForTimeout(500)
}

export const TODOS_SCREENS = [
  {
    // A Todo on the operator's personal board: its person is the board's owner, shown with no picker and no Remove.
    name: 'personal-todo-page',
    title: 'Todo page, personal board',
    url: (f) => `/todos/${f.personalTodos[0]}`,
    ready: TODO_READY,
  },
  {
    name: 'personal-board-card',
    title: 'Personal board, cards',
    url: (f) => `/todos/b/${f.personalBoard}`,
    ready: 'Sort the shopping list',
  },
  {
    // The new-Todo form opened over the personal board: the person is the owner, shown, and no agent is offered.
    name: 'personal-new-todo',
    title: 'New Todo, personal board',
    url: (f) => `/todos/b/${f.personalBoard}`,
    ready: 'Sort the shopping list',
    prepare: async (page) => {
      await page.locator('[data-testid="todo-new"], [data-testid="todo-new-fab"]').locator('visible=true').first().click()
      await page.getByTestId('todo-new-title').waitFor({ state: 'visible', timeout: 10_000 })
      await page.getByTestId('todo-new-title').fill('Water the plants')
      await page.waitForTimeout(500)
    },
  },
  {
    name: 'needs-you',
    title: 'Needs you',
    url: () => '/todos/b/attention',
    ready: 'Investigate slow search results',
  },
  {
    name: 'todo-activity',
    title: 'Todo page, Activity',
    url: (f) => `/todos/${f.todos[0]}`,
    ready: TODO_READY,
    prepare: (page) => openTodoTab(page, 'Activity'),
  },
  {
    name: 'todo-subtasks',
    title: 'Todo page, Sub-tasks',
    url: (f) => `/todos/${f.todos[0]}`,
    ready: TODO_READY,
    prepare: (page) => openTodoTab(page, 'Sub-tasks'),
  },
  {
    // "View as board": the sub-board opens as a tab beside the Todo's own, in the Todo's run.
    name: 'sub-board-tab',
    viewports: ['desktop'],
    title: 'Sub-board as a tab',
    url: (f) => `/todos/${f.todos[0]}`,
    ready: TODO_READY,
    prepare: async (page) => {
      await openTodoTab(page, 'Sub-tasks')
      await page.getByTestId('subtasks-view-board').locator('visible=true').first().click()
      await page.waitForTimeout(1500)
    },
  },
  {
    name: 'quick-capture',
    title: 'Quick capture',
    url: () => '/todos',
    ready: 'Draft the release checklist',
    prepare: async (page) => {
      await page.getByTestId('todo-quick-capture').locator('visible=true').first().click()
      await page.getByTestId('quick-capture').waitFor({ state: 'visible', timeout: 10_000 })
      await page.waitForTimeout(500)
    },
  },
  {
    name: 'todo-file',
    title: 'An attachment in the viewer',
    url: (f) => `/todos/${f.todos[0]}`,
    ready: TODO_READY,
    prepare: async (page) => {
      await openTodoTab(page, 'Files')
      await page.locator('[data-testid^="attachment-tile-"]').locator('visible=true').first().click()
      await page.getByTestId('gateway-file-image').locator('visible=true').first().waitFor({ timeout: 10_000 })
      await page.waitForTimeout(800)
    },
  },
]
