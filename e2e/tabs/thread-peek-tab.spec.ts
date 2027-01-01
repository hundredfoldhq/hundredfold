import path from 'node:path'
import { createRequire } from 'node:module'
import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { artifactPath, DESKTOP } from '../chat-grid-drop/chat-grid-drop.context'
import { gatewayToken, seededSessionIds } from '../chat-grid-drop/chat-grid-drop.helpers'

/**
 * A delegation card opens the chat it handed work to as a preview (italic) tab, never an overlay (spec 014, U2): beside
 * the chat on desktop, in the one pane on the phone. Run against a throwaway sandbox by scripts/verify-tabs.sh.
 */

const PHONE = { width: 390, height: 844 }

async function newContext(browser: Browser, viewport: { width: number; height: number }, phone = false): Promise<BrowserContext> {
  const context = await browser.newContext({
    viewport,
    screen: viewport,
    ...(phone ? { isMobile: true, hasTouch: true } : {}),
    extraHTTPHeaders: { authorization: `Bearer ${gatewayToken()}` },
    recordVideo: { dir: artifactPath('videos'), size: viewport },
  })
  await context.addInitScript(() => {
    localStorage.setItem('hundredfold-onboarded', 'true')
  })
  return context
}

/** The "Delegation flow" chat hands work to two others: a reviewer (the "Design pass" chat) and a writer ("Release notes"). */
async function delegationChat(page: Page): Promise<{ source: string; reviewer: string; writer: string }> {
  const [, source, reviewer, writer] = await seededSessionIds(page)
  const home = process.env.HUNDREDFOLD_VERIFY_HOME!
  const Database = createRequire(path.join(process.cwd(), 'packages', 'hundredfold', 'package.json'))('better-sqlite3')
  const db = new Database(path.join(home, 'sessions', 'registry.db'))
  try {
    const now = Date.now()
    const card = (id: string, employee: string, display: string, title: string, child: string) => ({
      id, type: 'delegation', version: 1, status: 'running', title,
      payload: { employee, employeeDisplay: display, title, childSessionId: child, workItemId: `sample-${employee}`, dispatchedAt: now - 4 * 60_000 },
    })
    const insert = db.prepare('INSERT OR IGNORE INTO messages (id, session_id, role, content, timestamp, seq, blocks) VALUES (?, ?, ?, ?, ?, ?, ?)')
    insert.run('thread-peek-tab-user', source, 'user', 'Get the release candidate reviewed and its notes written.', now - 6 * 60_000, 1, null)
    insert.run('thread-peek-tab-cards', source, 'assistant', 'I handed both off:', now - 5 * 60_000, 2, JSON.stringify([
      card('thread-peek-tab-dg-1', 'reviewer', 'Reviewer', 'Review the release candidate', reviewer!),
      card('thread-peek-tab-dg-2', 'writer', 'Writer', 'Write the release notes', writer!),
    ]))
  } finally {
    db.close()
  }
  return { source: source!, reviewer: reviewer!, writer: writer! }
}

/** Each handoff's card opens its chat from the button beside that chat's title. */
const reviewerCard = (page: Page) => page.getByRole('button', { name: 'Open Design pass in a tab' })
const writerCard = (page: Page) => page.getByRole('button', { name: 'Open Release notes in a tab' })

test('a delegation card opens the child chat as a preview tab beside the chat, with no overlay', async ({ browser }) => {
  const context = await newContext(browser, DESKTOP)
  const page = await context.newPage()
  await page.goto('/', { waitUntil: 'networkidle' })
  const { source, reviewer, writer } = await delegationChat(page)
  await page.goto(`/?session=${source}`, { waitUntil: 'networkidle' })

  await reviewerCard(page).click()

  await expect.poll(() => new URL(page.url()).search).toBe(`?session=${reviewer}`)
  const previewTitle = page.locator(`[data-pane-tab-id="${reviewer}"] [data-pane-tab-title]`)
  await expect(previewTitle).toHaveClass(/\bitalic\b/)
  await expect(page.locator(`[data-pane-tab-id="${source}"]`)).toBeVisible()
  await expect(page.locator(`[data-pane-tab-id="${source}"] [data-pane-tab-title]`)).not.toHaveClass(/\bitalic\b/)
  await expect(page.locator(`[data-chat-pane-session="${reviewer}"]`)).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect(page.getByTestId('thread-peek')).toHaveCount(0)
  await page.screenshot({ path: artifactPath('13-thread-peek-preview-tab.png') })

  // Back returns to the chat the card is in; the next peek replaces the preview rather than adding a tab.
  await page.goBack()
  await expect.poll(() => new URL(page.url()).search).toBe(`?session=${source}`)
  await writerCard(page).click()
  await expect.poll(() => new URL(page.url()).search).toBe(`?session=${writer}`)
  await expect(page.locator(`[data-pane-tab-id="${writer}"] [data-pane-tab-title]`)).toHaveClass(/\bitalic\b/)
  await expect(page.locator(`[data-pane-tab-id="${reviewer}"]`)).toHaveCount(0)
  await context.close()
})

test('on the phone a delegation card opens the child chat as a preview tab in the one pane', async ({ browser }) => {
  const context = await newContext(browser, PHONE, true)
  const page = await context.newPage()
  await page.goto('/', { waitUntil: 'networkidle' })
  const { source, reviewer } = await delegationChat(page)
  await page.goto(`/?session=${source}`, { waitUntil: 'networkidle' })

  await reviewerCard(page).click()

  await expect.poll(() => new URL(page.url()).search).toBe(`?session=${reviewer}`)
  const stripTab = page.locator(`[data-mobile-session-tab="${reviewer}"]`)
  await expect(stripTab).toHaveAttribute('aria-selected', 'true')
  await expect(stripTab.locator('[data-pane-tab-title]')).toHaveClass(/\bitalic\b/)
  await expect(page.locator(`[data-chat-pane-session="${reviewer}"]`)).toBeVisible()
  // One pane on screen: the child's. (A chat the phone keeps mounted out of sight does not count.)
  await expect(page.locator('[data-chat-pane-session]:visible')).toHaveCount(1)
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.screenshot({ path: artifactPath('14-phone-thread-peek-preview-tab.png') })

  await page.goBack()
  await expect.poll(() => new URL(page.url()).search).toBe(`?session=${source}`)
  await expect(page.locator(`[data-chat-pane-session="${source}"]`)).toBeVisible()
  await context.close()
})
