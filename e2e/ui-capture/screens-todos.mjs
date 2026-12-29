// The Todos screens the board, the Todo page and the dialogs' entries do not reach: Needs you, a Todo's other tabs,
// its sub-board as a tab, and an attachment opened in the viewer (a tab beside the Todo on a desktop,
// the full-screen `/view` page on a phone).
const TODO_READY = 'Neutral fixture used for interface captures.'

async function openTodoTab(page, name) {
  await page.getByRole('tab', { name: new RegExp(`^${name}`) }).locator('visible=true').first().click()
  // The strip scrolls the chosen tab into view, leaving the pointer over a neighbour; move it off so the
  // picture and the contrast audit see the row at rest, not a hovered tab.
  await page.mouse.move(0, 0)
  await page.waitForTimeout(500)
}

/** The Todo page with its Labels field on screen: a phone folds the properties away until they are asked for. */
async function showLabelsField(page) {
  const toggle = page.getByTestId('task-properties-toggle').locator('visible=true')
  if (await toggle.count()) await toggle.first().click()
  await page.getByTestId('rail-labels-add').locator('visible=true').first().scrollIntoViewIfNeeded()
  await page.mouse.move(0, 0)
  await page.waitForTimeout(300)
}

const REVIEWED = { title: 'Add keyboard shortcuts to the board', status: 'in_review', subTodos: false }
const BLOCKED = { title: 'Investigate slow search results', status: 'blocked', subTodos: false }
const PARENT = { title: 'Draft the release checklist', status: 'executing', subTodos: true }

/** Closes a Todo from its card, with its open sub-Todos when it has some, and waits for the board to say so. Every shot shares one sandbox, so a Todo an earlier one moved is put in its status first. */
async function closeTodo(page, { title, status, subTodos }) {
  const card = page.locator('[data-board-card]').filter({ hasText: title }).first()
  if (!(await card.count())) await page.getByTestId('board-closed-rail').click()
  const id = await card.getAttribute('data-board-card')
  const read = async () => (await (await page.request.get(new URL(`/api/work-items/${id}`, page.url()).href)).json()).workItem.status
  if ((await read()) !== status) {
    const reset = await page.request.put(new URL(`/api/work-items/${id}/status`, page.url()).href, { data: { status } })
    if (!reset.ok()) throw new Error(`could not put ${id} in ${status}: ${reset.status()}`)
    await page.reload({ waitUntil: 'networkidle' })
  }
  await card.scrollIntoViewIfNeeded()
  if (page.viewportSize().width > 700) {
    await card.click({ button: 'right' })
    await page.getByTestId('board-card-move-done').click()
  } else {
    await page.getByTestId(`board-move-${id}`).click()
    await page.getByRole('menuitemradio', { name: 'Done' }).click()
  }
  if (subTodos) await page.getByTestId('cascade-close-confirm').click()
  await page.getByText(`${id} moved to Done`).waitFor({ timeout: 10_000 })
  return id
}

/** Closes a Todo and presses Undo: its card is back in the column it was closed from. */
async function closeAndUndo(page, todo, label) {
  const id = await closeTodo(page, todo)
  await page.getByRole('button', { name: 'Undo' }).click()
  await page.getByText(`${id} moved to ${label}`).waitFor({ timeout: 10_000 })
  await page.getByTestId(`board-column-${todo.status}`).locator(`[data-board-card="${id}"]`).waitFor({ timeout: 10_000 })
  await page.waitForTimeout(500)
}

export const TODOS_SCREENS = [
  {
    // The message a close leaves on the board, with the way back.
    name: 'board-done-message',
    title: 'Todos board, a Todo moved to Done',
    url: () => '/todos',
    ready: 'Draft the release checklist',
    prepare: async (page) => {
      await closeTodo(page, REVIEWED)
      await page.waitForTimeout(500)
    },
  },
  {
    // The board once Undo is pressed: the Todo is in review again.
    name: 'board-done-undone',
    title: 'Todos board, after Undo',
    url: () => '/todos',
    ready: 'Draft the release checklist',
    prepare: (page) => closeAndUndo(page, REVIEWED, 'In review'),
  },
  {
    // The same for a blocked Todo: it is blocked again, still saying what it waits on.
    name: 'board-done-undone-blocked',
    title: 'Todos board, after Undo on a blocked Todo',
    url: () => '/todos',
    ready: 'Draft the release checklist',
    prepare: (page) => closeAndUndo(page, BLOCKED, 'Blocked'),
  },
  {
    // And for one closed together with its open sub-Todos: they are open again with it.
    name: 'board-done-undone-tree',
    title: 'Todos board, after Undo on a Todo with sub-Todos',
    url: () => '/todos',
    ready: 'Draft the release checklist',
    prepare: (page) => closeAndUndo(page, PARENT, 'In progress'),
  },
  {
    // The Labels field of a Todo that has none.
    name: 'todo-labels',
    title: 'Todo page, Labels',
    url: (f) => `/todos/${f.todos[0]}`,
    ready: TODO_READY,
    prepare: showLabelsField,
  },
  {
    // Its picker, with a name typed that no label has (the "before" build has nowhere to type one).
    name: 'todo-labels-picker',
    title: 'Todo page, Labels picker',
    url: (f) => `/todos/${f.todos[0]}`,
    ready: TODO_READY,
    prepare: async (page) => {
      await showLabelsField(page)
      await page.getByTestId('rail-labels-add').locator('visible=true').first().click()
      const search = page.getByTestId('label-search')
      await page.waitForTimeout(500)
      if (await search.count()) await search.fill('Needs design')
      await page.waitForTimeout(300)
    },
  },
  {
    // The due date's month, which keeps room for six weeks whatever the month has.
    name: 'todo-due-picker',
    title: 'Todo page, Due date picker',
    url: (f) => `/todos/${f.todos[0]}`,
    ready: TODO_READY,
    prepare: async (page) => {
      await showLabelsField(page)
      await page.getByTestId('rail-due').locator('visible=true').first().click()
      await page.getByTestId('due-picker').waitFor({ state: 'visible', timeout: 10_000 })
      await page.mouse.move(0, 0)
      await page.waitForTimeout(400)
    },
  },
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
    // Two sprint choices at once, the Backlog (Todos in no sprint) and the running sprint: the header says how many
    // of the board's Todos show.
    name: 'board-sprint-multi',
    title: 'Todos board, several sprints',
    url: () => '/todos?sprint=none&sprint=active',
    ready: 'Draft the release checklist',
  },
  {
    // The sprint filter open with two choices ticked: the checkboxes are the app's own, not the platform's.
    name: 'board-sprint-filter-open',
    title: 'Todos board, sprint filter open',
    viewports: ['desktop'],
    url: () => '/todos?sprint=none&sprint=active',
    ready: 'Draft the release checklist',
    prepare: async (page) => {
      await page.getByTestId('filter-chip-sprint').locator('visible=true').first().click()
      await page.getByRole('checkbox', { name: /Backlog/ }).waitFor({ state: 'visible', timeout: 10_000 })
      await page.mouse.move(0, 0)
      await page.waitForTimeout(600)
    },
  },
  {
    // A sub-Todo card's parent chip, pressed, with "Show sub-Todos" on. A build whose chip is only a label opens the Todo
    // instead, which is what the "before" picture then shows.
    name: 'board-parent-picker',
    title: 'Todos board, parent chip pressed',
    url: () => '/todos',
    ready: 'Draft the release checklist',
    prepare: async (page) => {
      await page.getByTestId('show-sub-todos').locator('visible=true').first().click()
      await page.locator('[data-testid^="board-parent-"]').filter({ visible: true }).first().click()
      await Promise.any([
        page.getByTestId('parent-picker').waitFor({ state: 'visible', timeout: 10_000 }),
        page.waitForURL(/\/todos\/[A-Z]+-\d+/, { timeout: 10_000 }),
      ])
      await page.mouse.move(0, 0)
      await page.waitForTimeout(800)
    },
  },
  {
    name: 'board-sprint-backlog',
    title: 'Todos board, Backlog',
    url: () => '/todos?sprint=none',
    ready: 'Tidy the settings layout',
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
    title: 'Todo page, Sub-Todos',
    url: (f) => `/todos/${f.todos[0]}`,
    ready: TODO_READY,
    prepare: (page) => openTodoTab(page, 'Sub-Todos'),
  },
  {
    // "View as board": the sub-board opens as a tab beside the Todo's own, in the Todo's run.
    name: 'sub-board-tab',
    viewports: ['desktop'],
    title: 'Sub-board as a tab',
    url: (f) => `/todos/${f.todos[0]}`,
    ready: TODO_READY,
    prepare: async (page) => {
      await openTodoTab(page, 'Sub-Todos')
      await page.getByTestId('subtasks-view-board').locator('visible=true').first().click()
      await page.waitForTimeout(1500)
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
  {
    // The Files tab on a Todo with several pictures, three long similar names and a file with an earlier version.
    name: 'todo-files-tab',
    title: 'Files tab: rows, previews, earlier versions',
    url: (f) => `/todos/${f.todos[1]}`,
    ready: 'Neutral fixture used for interface captures.',
    prepare: async (page) => {
      await openTodoTab(page, 'Files')
      await page.getByText('release-notes.md').locator('visible=true').first().waitFor({ timeout: 10_000 })
      await page.waitForTimeout(1200)
    },
  },
  {
    // The same tab scrolled to the long, alike document names and the earlier version, which is opened.
    name: 'todo-files-tab-names',
    title: 'Files tab: long names, earlier versions',
    url: (f) => `/todos/${f.todos[1]}`,
    ready: 'Neutral fixture used for interface captures.',
    prepare: async (page) => {
      await openTodoTab(page, 'Files')
      const earlier = page.getByTestId('attachment-earlier-versions')
      await earlier.waitFor({ timeout: 10_000 })
      await earlier.locator('summary').click()
      await earlier.scrollIntoViewIfNeeded()
      await page.mouse.move(0, 0)
      await page.waitForTimeout(800)
    },
  },
  {
    // Remove asks first, naming the file (the "before" build removes at once, so this screen is the after's alone).
    name: 'todo-files-remove-confirm',
    title: 'Files tab: confirming a removal',
    url: (f) => `/todos/${f.todos[1]}`,
    ready: 'Neutral fixture used for interface captures.',
    prepare: async (page) => {
      await openTodoTab(page, 'Files')
      await page.getByTestId(/^attachment-remove-/).locator('visible=true').first().click()
      await page.getByTestId('attachment-remove-confirm').waitFor({ timeout: 10_000 })
      await page.waitForTimeout(800)
    },
  },
  {
    // Dispatch later on a backlog Todo: the rail's picker, with its quick times (In 1 hour ... Midnight, 1am).
    name: 'todo-dispatch-later',
    title: 'Dispatch later picker',
    url: (f) => `/todos/${f.todos[2]}`,
    ready: 'Tidy the settings layout',
    prepare: async (page) => {
      // A narrow page folds the properties behind a toggle.
      const toggle = page.getByTestId('task-properties-toggle').locator('visible=true').first()
      if (await toggle.count() && (await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click()
      await page.getByTestId('rail-dispatchLater').locator('visible=true').first().click()
      // The picker is the same in the "before" build, minus the overnight rows.
      await page.getByTestId('dispatch-picker').waitFor({ timeout: 10_000 })
      await page.mouse.move(0, 0)
      await page.waitForTimeout(500)
    },
  },
  {
    // The board card's right-click menu on a backlog Todo: Dispatch later opens a flyout of the same quick times.
    name: 'board-card-dispatch-later',
    viewports: ['desktop'],
    title: 'Board card menu, Dispatch later flyout',
    url: () => '/todos',
    ready: 'Tidy the settings layout',
    prepare: async (page) => {
      await page.locator('[data-board-card]').filter({ hasText: 'Tidy the settings layout' }).first().click({ button: 'right' })
      await page.getByRole('menu').waitFor({ timeout: 5_000 })
      // The "before" build has no Dispatch later row: its plain card menu is the picture.
      const entry = page.getByTestId('board-card-dispatch-later')
      if (await entry.count()) {
        await entry.focus()
        await page.keyboard.press('ArrowRight')
        await page.getByTestId('board-card-dispatch-later-1am').waitFor({ timeout: 10_000 })
      }
      await page.waitForTimeout(500)
    },
  },
]
