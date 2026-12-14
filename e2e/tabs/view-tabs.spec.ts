import { expect, test, type Browser, type BrowserContext, type Page } from '@playwright/test'
import { artifactPath, DESKTOP } from '../chat-grid-drop/chat-grid-drop.context'
import { gatewayToken, seededSessionIds } from '../chat-grid-drop/chat-grid-drop.helpers'

/**
 * A picture or a Todo attachment opens in the in-app viewer, never a modal (spec 014, U2): a `view:` tab beside the
 * chat on desktop, the viewer's full-screen route on the phone. Run against a throwaway sandbox by scripts/verify-tabs.sh.
 */

const LAYOUT_KEY = 'hundredfold-chat-split-layout'
const PHONE = { width: 390, height: 844 }

interface StoredGroup { type: 'group'; id: string; tabs: string[]; activeTab: string }

function groupsOf(node: unknown): StoredGroup[] {
  const value = node as { type?: string; children?: unknown[] } | null
  if (!value) return []
  return value.type === 'group' ? [value as StoredGroup] : (value.children ?? []).flatMap(groupsOf)
}

async function openTabs(page: Page): Promise<string[]> {
  const layout = await page.evaluate((key) => JSON.parse(localStorage.getItem(key) ?? 'null'), LAYOUT_KEY) as { root: unknown } | null
  return groupsOf(layout?.root).flatMap((group) => group.tabs)
}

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

/** A plain sample picture, drawn here so the run needs no fixture file. */
async function samplePicture(browser: Browser, label: string): Promise<string> {
  const page = await browser.newPage({ viewport: { width: 640, height: 400 } })
  await page.setContent(`<body style="margin:0"><div id="art" style="width:640px;height:400px;display:grid;place-items:center;
    background:linear-gradient(135deg,#3b82f6,#a855f7);font:600 44px system-ui;color:white">${label}</div></body>`)
  const png = await page.locator('#art').screenshot()
  await page.close()
  return png.toString('base64')
}

/** A chat with a picture the agent sent, as a session attachment the gateway registered. */
async function chatWithPicture(page: Page, browser: Browser): Promise<{ sessionId: string; name: string }> {
  const [sessionId] = await seededSessionIds(page)
  const name = 'sample-chart.png'
  const response = await page.request.post(`/api/sessions/${sessionId}/attachments`, {
    data: { filename: name, content: await samplePicture(browser, 'Sample chart'), caption: 'Here is the chart.' },
  })
  expect(response.ok(), await response.text()).toBe(true)
  return { sessionId: sessionId!, name }
}

test('a chat picture opens as a view tab beside the chat, with no dialog', async ({ browser }) => {
  const context = await newContext(browser, DESKTOP)
  const page = await context.newPage()
  await page.goto('/', { waitUntil: 'networkidle' })
  const { sessionId, name } = await chatWithPicture(page, browser)
  await page.goto(`/?session=${sessionId}`, { waitUntil: 'networkidle' })

  await page.getByRole('button', { name: `Open ${name}` }).last().click()

  const view = page.locator('[data-testid="gateway-file-view"][data-embedded="true"]')
  await expect(view).toBeVisible()
  await expect(view.getByTestId('gateway-file-image')).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect.poll(async () => (await openTabs(page)).some((tab) => tab.startsWith('view:'))).toBe(true)
  await page.screenshot({ path: artifactPath('08-chat-picture-view-tab.png') })
  await context.close()
})

test('a Todo attachment opens as a view tab, with no dialog', async ({ browser }) => {
  const context = await newContext(browser, DESKTOP)
  const page = await context.newPage()
  await page.goto('/', { waitUntil: 'networkidle' })
  const created = await page.request.post('/api/work-items', { data: { title: 'Review the onboarding mock-ups', autoStart: false } })
  expect(created.ok(), await created.text()).toBe(true)
  const { workItem } = await created.json() as { workItem: { id: string } }
  const upload = await page.request.post(`/api/work-items/${workItem.id}/attachments`, {
    multipart: { file: { name: 'onboarding-mock-up.png', mimeType: 'image/png', buffer: Buffer.from(await samplePicture(browser, 'Onboarding mock-up'), 'base64') } },
  })
  expect(upload.ok(), await upload.text()).toBe(true)

  await page.goto(`/todos/${workItem.id}`, { waitUntil: 'networkidle' })
  await page.getByRole('tab', { name: /^Files/ }).click()
  await page.getByRole('button', { name: 'Preview onboarding-mock-up.png' }).click()

  const view = page.locator('[data-testid="gateway-file-view"][data-embedded="true"]')
  await expect(view).toBeVisible()
  await expect(view.getByTestId('gateway-file-image')).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await expect.poll(async () => (await openTabs(page)).some((tab) => tab.startsWith('view:'))).toBe(true)
  await page.screenshot({ path: artifactPath('09-todo-attachment-view-tab.png') })
  await context.close()
})

test('on the phone a chat picture opens the viewer full screen, with a way back', async ({ browser }) => {
  const context = await newContext(browser, PHONE, true)
  const page = await context.newPage()
  await page.goto('/', { waitUntil: 'networkidle' })
  const { sessionId, name } = await chatWithPicture(page, browser)
  await page.goto(`/?session=${sessionId}`, { waitUntil: 'networkidle' })

  await page.getByRole('button', { name: `Open ${name}` }).last().click()

  const view = page.locator('[data-testid="gateway-file-view"]')
  await expect(view).toBeVisible()
  await expect(view.getByTestId('gateway-file-image')).toBeVisible()
  // The way back is the phone header's, to the tab before the view: the chat that showed the picture.
  const back = page.getByRole('button', { name: /^Back to / })
  await expect(back).toBeVisible()
  await expect(page.getByRole('dialog')).toHaveCount(0)
  await page.screenshot({ path: artifactPath('10-phone-pushed-view.png') })

  // A real two-finger pinch on the picture zooms it, as the lightbox did; the zoom control puts it back.
  const image = view.getByTestId('gateway-file-image')
  const box = await image.boundingBox()
  if (!box) throw new Error('the picture has no box')
  const cx = box.x + box.width / 2
  const cy = box.y + box.height / 2
  const cdp = await context.newCDPSession(page)
  const touch = (type: 'touchStart' | 'touchMove' | 'touchEnd', spread: number) => cdp.send('Input.dispatchTouchEvent', {
    type,
    touchPoints: type === 'touchEnd' ? [] : [{ x: cx - spread, y: cy, id: 1 }, { x: cx + spread, y: cy, id: 2 }],
  })
  await touch('touchStart', 20)
  for (const spread of [40, 60, 80, 100]) await touch('touchMove', spread)
  await touch('touchEnd', 0)
  await expect.poll(async () => Number(await image.getAttribute('data-zoom'))).toBeGreaterThan(1.5)
  await page.screenshot({ path: artifactPath('12-phone-viewer-pinched.png') })
  await view.getByRole('button', { name: 'Reset zoom' }).click()
  await expect(image).toHaveAttribute('data-zoom', '1')

  await back.click()
  await expect(view).toHaveCount(0)
  await expect.poll(() => new URL(page.url()).search).toBe(`?session=${sessionId}`)
  await context.close()
})
