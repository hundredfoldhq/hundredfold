import fs from 'node:fs'
import { createServer, type Server } from 'node:http'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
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
    // Firefox has no mobile emulation; the phone layout follows the viewport there.
    ...(phone ? { hasTouch: true, ...(browser.browserType().name() === 'firefox' ? {} : { isMobile: true }) } : {}),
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
  await view.getByRole('button', { name: 'Fit to window' }).click()
  await expect(image).toHaveAttribute('data-zoom', '1')

  await back.click()
  await expect(view).toHaveCount(0)
  await expect.poll(() => new URL(page.url()).search).toBe(`?session=${sessionId}`)
  await context.close()
})

/**
 * An HTML page for the preview: styled, with a picture inline, and a script that tries everything a page could try
 * against the app that frames it. The marker says "off" until a script changes it; the image beacon is an address
 * nothing may fetch.
 */
const HTML_PAGE = `<!doctype html><html><head><title>Sample page</title>
<style>h1 { color: rgb(200, 30, 30); } #art { width: 40px; height: 30px; display: block; }</style></head>
<body><h1>Rendered heading</h1><p id="marker">script off</p>
<img id="art" alt="inline" src="data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7">
<img id="beacon" alt="" src="http://127.0.0.1:9/should-not-be-fetched.png">
<script>
  document.getElementById('marker').textContent = 'script ran'
  try { window.parent.document.body.setAttribute('data-pwned', 'parent') } catch (e) {}
  try { window.top.document.title = 'pwned' } catch (e) {}
  try { window.top.location = 'about:blank#pwned' } catch (e) {}
  try { localStorage.setItem('pwned', '1') } catch (e) {}
</script></body></html>`

const BEACON = 'should-not-be-fetched'

async function publishedHtml(page: Page, html = HTML_PAGE): Promise<string> {
  const response = await page.request.post('/api/files', { data: { filename: 'sample-page.html', content: Buffer.from(html).toString('base64') } })
  expect(response.ok(), await response.text()).toBe(true)
  const meta = await response.json() as { id: string }
  return `/view?src=${encodeURIComponent(`/api/files/${meta.id}`)}&name=sample-page.html`
}

/** The preview of the page in the open viewer: drawn, styled, and with nothing it ran reaching the app. */
async function expectSandboxedPreview(page: Page, view: ReturnType<Page['locator']>, network: { responded: string[]; failed: string[] }) {
  const frame = view.getByTestId('gateway-file-html-preview')
  await expect(frame).toBeVisible()
  // A sandbox with no tokens: no scripts, an opaque origin, no popups, forms or navigation of the app.
  await expect(frame).toHaveAttribute('sandbox', '')
  const inner = page.frameLocator('[data-testid="gateway-file-html-preview"]')
  await expect(inner.locator('h1')).toHaveText('Rendered heading')
  await expect(inner.locator('h1')).toHaveCSS('color', 'rgb(200, 30, 30)')
  await expect(inner.locator('#art')).toBeVisible()
  expect(await inner.locator('#art').evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true)
  // The page's own script did not run, and it left nothing in the app.
  await expect(inner.locator('#marker')).toHaveText('script off')
  expect(await page.evaluate(() => ({ pwned: document.body.getAttribute('data-pwned'), title: document.title, store: localStorage.getItem('pwned'), href: location.href }))).toMatchObject({ pwned: null, store: null })
  expect(await page.evaluate(() => document.title)).not.toBe('pwned')
  // The frame's world is cut off from the app's: even code run inside it (as a debugger would) cannot reach out.
  const reached = await frame.evaluate((element: HTMLIFrameElement) => element.contentWindow !== null)
  expect(reached).toBe(true)
  const probe = await page.frames().find((candidate) => candidate !== page.mainFrame() && candidate.parentFrame() === page.mainFrame())!.evaluate(() => {
    const result: Record<string, string> = {}
    for (const [name, read] of Object.entries({ parent: () => window.parent.document.body.innerHTML, storage: () => localStorage.length, cookie: () => document.cookie })) {
      try { read(); result[name] = 'reached' } catch (error) { result[name] = (error as Error).name }
    }
    result.origin = location.origin
    return result
  })
  expect(probe).toEqual({ parent: 'SecurityError', storage: 'SecurityError', cookie: 'SecurityError', origin: 'null' })
  // The page's picture off the network got no answer (the browser may log the attempt, then refuses it by policy),
  // and nothing the app or the page asked for carries a credential in its address.
  expect(network.responded.filter((url) => url.includes(BEACON))).toEqual([])
  expect(network.failed.filter((entry) => entry.includes(BEACON) && !/ (csp|net::ERR_BLOCKED_BY_CSP)$/.test(entry))).toEqual([])
  expect(network.responded.filter((url) => url.includes('/api/files/') && /token=|access_token|authorization/i.test(url))).toEqual([])
}

/** What the page's requests came to: the addresses that were answered, and the ones that failed with why. */
function watchNetwork(page: Page): { responded: string[]; failed: string[] } {
  const network = { responded: [] as string[], failed: [] as string[] }
  page.on('response', (response) => network.responded.push(response.url()))
  page.on('requestfailed', (request) => network.failed.push(`${request.url()} ${request.failure()?.errorText ?? ''}`))
  return network
}

test('an HTML file opens as a rendered, sandboxed page, with a Source toggle', async ({ browser }) => {
  const context = await newContext(browser, DESKTOP)
  const page = await context.newPage()
  const network = watchNetwork(page)
  await page.goto('/', { waitUntil: 'networkidle' })
  const href = await publishedHtml(page)
  await page.goto(href, { waitUntil: 'networkidle' })

  const view = page.locator('[data-testid="gateway-file-view"]')
  await expect(view).toBeVisible()
  await expectSandboxedPreview(page, view, network)
  await page.screenshot({ path: artifactPath('13-html-preview-page.png') })

  await view.getByTestId('gateway-file-html-mode-source').click()
  await expect(view.getByTestId('gateway-file-html-preview')).toHaveCount(0)
  await expect(view.getByTestId('gateway-file-text')).toContainText('<h1>Rendered heading</h1>')
  await page.screenshot({ path: artifactPath('14-html-preview-source.png') })
  await view.getByTestId('gateway-file-html-mode-preview').click()
  await expect(view.getByTestId('gateway-file-html-preview')).toBeVisible()
  await context.close()
})

test('an HTML file linked in a chat opens as a rendered view tab beside the chat', async ({ browser }) => {
  const context = await newContext(browser, DESKTOP)
  const page = await context.newPage()
  const network = watchNetwork(page)
  await page.goto('/', { waitUntil: 'networkidle' })
  const src = decodeURIComponent(new URL(await publishedHtml(page), 'http://x').searchParams.get('src')!)
  const [sessionId] = await seededSessionIds(page)
  const posted = await page.request.post(`/api/sessions/${sessionId}/attachments`, {
    data: { filename: 'sample-chart.png', content: await samplePicture(browser, 'Sample'), caption: `Here is [the sample page](${src}).` },
  })
  expect(posted.ok(), await posted.text()).toBe(true)

  await page.goto(`/?session=${sessionId}`, { waitUntil: 'networkidle' })
  await page.getByRole('link', { name: 'the sample page' }).last().click()

  const view = page.locator('[data-testid="gateway-file-view"][data-embedded="true"]')
  await expect(view).toBeVisible()
  await expectSandboxedPreview(page, view, network)
  await expect.poll(async () => (await openTabs(page)).some((tab) => tab.startsWith('view:'))).toBe(true)
  await page.screenshot({ path: artifactPath('16-html-preview-view-tab.png') })
  await context.close()
})

test('a page that starts with a non-HTML space still cannot fetch anything', async ({ browser }) => {
  const context = await newContext(browser, DESKTOP)
  const page = await context.newPage()
  const network = watchNetwork(page)
  await page.goto('/', { waitUntil: 'networkidle' })
  // A no-break space before the doctype: the HTML parser does not skip it, and a policy placed after the doctype would land in the body.
  const href = await publishedHtml(page, `\u00A0<!DOCTYPE html><html><body><h1>Spaced</h1><img src="http://127.0.0.1:9/${BEACON}.png"><style>@import url("http://127.0.0.1:9/${BEACON}.css");</style></body></html>`)
  await page.goto(href, { waitUntil: 'networkidle' })

  const view = page.locator('[data-testid="gateway-file-view"]')
  await expect(page.frameLocator('[data-testid="gateway-file-html-preview"]').locator('h1')).toHaveText('Spaced')
  await expect(view.getByTestId('gateway-file-html-preview')).toHaveAttribute('sandbox', '')
  await page.waitForTimeout(500)
  expect(network.responded.filter((url) => url.includes(BEACON))).toEqual([])
  expect(network.failed.filter((entry) => entry.includes(BEACON) && !/ (csp|net::ERR_BLOCKED_BY_CSP)$/.test(entry))).toEqual([])
  await context.close()
})

test('on the phone an HTML file is a rendered page full screen', async ({ browser }) => {
  const context = await newContext(browser, PHONE, true)
  const page = await context.newPage()
  const network = watchNetwork(page)
  await page.goto('/', { waitUntil: 'networkidle' })
  const href = await publishedHtml(page)
  await page.goto(href, { waitUntil: 'networkidle' })

  const view = page.locator('[data-testid="gateway-file-view"]')
  await expect(view).toBeVisible()
  await expectSandboxedPreview(page, view, network)
  await page.screenshot({ path: artifactPath('15-phone-html-preview.png') })
  await context.close()
})

/** A listener nothing should ever reach: every connection and request to it is recorded. */
async function beaconServer(): Promise<{ origin: string; connections: () => number; hits: string[]; server: Server }> {
  const hits: string[] = []
  let connections = 0
  const server = createServer((request, response) => {
    hits.push(request.url ?? '')
    response.writeHead(200, { 'content-type': 'text/plain' })
    response.end('')
  })
  server.on('connection', () => { connections++ })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { origin: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, connections: () => connections, hits, server }
}

/** A page that tries every way of fetching or connecting on open, with no click and no script. */
function beaconPage(origin: string): string {
  return `<!doctype html><html><head><title>Beacons</title>
<link rel="preconnect" href="${origin}/preconnect"><link rel="dns-prefetch" href="${origin}/dns-prefetch">
<link rel="prefetch" href="${origin}/prefetch"><link rel="preload" as="image" href="${origin}/preload">
<link rel="preload" as="image" imagesrcset="${origin}/imagesrcset 1x"><link rel="stylesheet" href="${origin}/stylesheet">
<meta http-equiv="refresh" content="1;url=${origin}/refresh"><meta name="referrer" content="unsafe-url">
<style>@import url("${origin}/import"); body { background: url(${origin}/background); }</style></head>
<body><h1>Beacons</h1>
<img alt="" srcset="${origin}/srcset 1x"><img alt="" srcset="${origin}/srcset-w 100w" sizes="100px">
<picture><source srcset="${origin}/source"><img alt="" src="data:image/gif;base64,R0lGODlhAQABAAAAACw="></picture>
<img alt="" src="${origin}/img"><video poster="${origin}/poster" src="${origin}/video"></video>
<noscript><p title="</noscript><img srcset=${origin}/noscript 1x>">fallback</p></noscript>
<iframe srcdoc="<img srcset=${origin}/nested-srcset>"></iframe>
<svg width="10" height="10"><image href="${origin}/svg-image"/></svg>
<a href="${origin}/link" ping="${origin}/ping">a link nobody clicks</a>
</body></html>`
}

test('opening an HTML page fetches and connects to nothing it names', async ({ browser }) => {
  const beacon = await beaconServer()
  const context = await newContext(browser, DESKTOP)
  const page = await context.newPage()
  try {
    await page.goto('/', { waitUntil: 'networkidle' })
    const href = await publishedHtml(page, beaconPage(beacon.origin))
    // A browser's speculative work races the page's policy, so a single open can pass by luck: open it a few times.
    for (let open = 0; open < 4; open++) {
      await page.goto(href, { waitUntil: 'networkidle' })
      await expect(page.frameLocator('[data-testid="gateway-file-html-preview"]').locator('h1')).toHaveText('Beacons')
      await page.waitForTimeout(1500)
    }
    expect(beacon.hits).toEqual([])
    expect(beacon.connections()).toBe(0)
  } finally {
    await context.close()
    await new Promise((resolve) => beacon.server.close(resolve))
  }
})

/** The policy the native shell puts on the app, which a `srcdoc` frame inherits: it refuses every base address, for one. */
function shellCsp(): string {
  const config = JSON.parse(fs.readFileSync(path.join(process.cwd(), 'packages', 'shell', 'src-tauri', 'tauri.conf.json'), 'utf8')) as { app: { security: { csp: string } } }
  return config.app.security.csp
}

const escapeAttribute = (value: string) => value.replace(/&/g, '&amp;').replace(/"/g, '&quot;')

/** Clicks the page's in-page link and checks the page scrolled to its heading and is still the page. */
async function followInPageLink(page: Page, inner: ReturnType<Page['frameLocator']>) {
  await inner.locator('#toc').click()
  await expect(inner.locator('#results')).toBeInViewport()
  await expect(inner.locator('h1')).toHaveText('Contents')
  const frame = page.frames().find((candidate) => candidate.parentFrame() === page.mainFrame())!
  expect(frame.url()).toBe('about:srcdoc#results')
}

test('an in-page link scrolls the preview, in the browser and under the native shell\'s policy', async ({ browser }) => {
  const context = await newContext(browser, DESKTOP)
  const page = await context.newPage()
  await page.goto('/', { waitUntil: 'networkidle' })
  const href = await publishedHtml(page, `<!doctype html><html><body><h1>Contents</h1><p><a id="toc" href="#results">Go to results</a> <a id="relative" href="other.html">Elsewhere</a></p>
<div style="height: 3000px"></div><h2 id="results">Results</h2></body></html>`)
  await page.goto(href, { waitUntil: 'networkidle' })
  const preview = page.getByTestId('gateway-file-html-preview')
  const inner = page.frameLocator('[data-testid="gateway-file-html-preview"]')
  await expect(inner.locator('h1')).toHaveText('Contents')

  // The page is still the page, scrolled to the heading, rather than the app's own address loaded into the frame.
  await followInPageLink(page, inner)
  await page.screenshot({ path: artifactPath('17-html-preview-in-page-link.png') })

  // A relative link has no address to go to in a preview, so it is no longer a link: clicking it leaves the page be.
  await expect(inner.locator('#relative')).not.toHaveAttribute('href')
  await inner.locator('#relative').click()
  await page.waitForTimeout(300)
  await expect(inner.locator('h1')).toHaveText('Contents')

  // The same document framed under the native shell's policy, which refuses a base address: the link still scrolls.
  const srcdoc = await preview.getAttribute('srcdoc')
  const shell = await context.newPage()
  await shell.route('http://shell.test/**', (route) => route.fulfill({
    contentType: 'text/html',
    headers: { 'content-security-policy': shellCsp() },
    body: `<!doctype html><iframe data-testid="gateway-file-html-preview" sandbox="" referrerpolicy="no-referrer" style="width: 800px; height: 500px" srcdoc="${escapeAttribute(srcdoc!)}"></iframe>`,
  }))
  await shell.goto('http://shell.test/view')
  const shellInner = shell.frameLocator('[data-testid="gateway-file-html-preview"]')
  await expect(shellInner.locator('h1')).toHaveText('Contents')
  await followInPageLink(shell, shellInner)
  await context.close()
})
