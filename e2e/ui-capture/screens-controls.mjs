// The shared controls in the states a page photograph misses: a board member's header, a menu opened by a click, the
// member's New Todo dialog, and a board's sharing dialog with a removal being confirmed and its filled button hovered.
import { asMember } from './screens-admin.mjs'

const BOARD_READY = 'Draft the release checklist'

const ROSTER = {
  members: [
    { userId: 'member-1', displayName: 'Sample Member', email: 'member@example.com', initials: 'SM', role: 'owner' },
    { userId: 'member-2', displayName: 'Second Member', email: 'second.member@engineering.example.com', initials: 'SE', role: 'collaborator' },
    { userId: 'member-3', displayName: 'Third Member With A Considerably Longer Full Name', email: 'third@example.com', initials: 'TM', role: 'viewer' },
  ],
  invites: [],
}

/** A member who owns the Design board, which holds the fixture Todos. The roster answers writes: a removal sticks.
 *  It holds a long email and a long name, which must not widen the dialog. */
export async function asBoardOwner(page) {
  await asMember(page)
  await page.route('**/api/member/boards', (route) => route.fulfill({
    json: { boards: [{ department: 'design', role: 'owner', displayName: 'Design' }, { department: 'research', role: 'viewer', displayName: 'Research' }] },
  }))
  await page.route('**/api/member/boards/*/todos*', async (route) => {
    const response = await route.fetch({ url: route.request().url().replace(/\/api\/member\/boards\/[^/]+\/todos/, '/api/work-items') })
    await route.fulfill({ response })
  })
  let members = ROSTER.members
  await page.route('**/api/member/boards/*/members', (route) => route.fulfill({ json: { ...ROSTER, members } }))
  await page.route('**/api/member/boards/*/members/*', (route) => {
    const userId = new URL(route.request().url()).pathname.split('/').pop()
    if (route.request().method() === 'DELETE') members = members.filter((member) => member.userId !== userId)
    return route.fulfill({ status: 204 })
  })
}

export async function openShareDialog(page) {
  await page.getByTestId('board-share').locator('visible=true').first().click()
  await page.getByTestId('share-member-member-2').waitFor({ state: 'visible', timeout: 10_000 })
}

// The service worker would answer the routed requests itself (capture.mjs).
const onMemberBoard = { url: () => '/todos/b/design', ready: BOARD_READY, setup: asBoardOwner, serviceWorkers: 'block' }

export const CONTROL_SCREENS = [
  { ...onMemberBoard, name: 'member-board', title: 'Member, a board and the header over it' },
  {
    ...onMemberBoard,
    name: 'member-account-menu',
    title: 'Member, the account menu opened by a click',
    prepare: async (page) => {
      await page.getByTestId('account-menu').click()
      await page.getByRole('menu').waitFor({ timeout: 5_000 })
      await page.waitForTimeout(400)
    },
  },
  {
    ...onMemberBoard,
    name: 'member-new-todo',
    title: 'Member, the New Todo dialog',
    prepare: async (page) => {
      await page.locator('[data-testid="todo-new"], [data-testid="todo-new-fab"]').locator('visible=true').first().click()
      await page.getByTestId('member-new-todo').waitFor({ state: 'visible', timeout: 10_000 })
      await page.waitForTimeout(500)
    },
  },
  {
    ...onMemberBoard,
    name: 'board-share-dialog',
    title: 'Board sharing, a removal to confirm and Invite hovered',
    prepare: async (page) => {
      await openShareDialog(page)
      await page.getByRole('button', { name: 'Remove Second Member' }).click()
      await page.getByLabel('Email').fill('new.person@example.com')
      await page.getByRole('button', { name: 'Invite', exact: true }).hover()
      await page.waitForTimeout(500)
    },
  },
]
