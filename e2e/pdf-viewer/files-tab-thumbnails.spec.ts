import fs from 'node:fs'
import path from 'node:path'
import { deflateSync } from 'node:zlib'
import { expect, test, type APIRequestContext, type Page, type Route } from '@playwright/test'
import { pdfFixtures, type PdfFixture } from './fixtures'

/**
 * A Todo's Files tab shows each file as a card, and a PDF's card is filled by its first page, drawn by the app. Two
 * pictures, a multi-page PDF and an encrypted one are attached to a real Todo through the gateway; the over-32 MB PDF is added to the list the page
 * reads (the gateway's per-file cap is 25 MB, so it cannot be attached) and its bytes are served from the page's own
 * routes, by range, like the gateway serves a file. Run by `playwright test -c playwright.pdf-viewer.config.ts` against an
 * instance whose home is HUNDREDFOLD_VERIFY_HOME.
 */

const home = process.env.HUNDREDFOLD_VERIFY_HOME
// Without a home there is no instance to seed a Todo on: the suite is skipped, as the viewer's own needs none.
test.skip(!home, 'HUNDREDFOLD_VERIFY_HOME names the instance this runs against')
const token = home ? (JSON.parse(fs.readFileSync(path.join(home, 'gateway.json'), 'utf8')) as { token: string }).token : ''
const authorization = { authorization: `Bearer ${token}` }
const fixtures = pdfFixtures()
const SIZES = [{ name: 'phone', width: 390, height: 844 }, { name: 'desktop', width: 1440, height: 900 }] as const
const BIG_ID = 'wia_0000000big1'

function crc32(buffer: Buffer): number {
  let crc = ~0
  for (const byte of buffer) {
    crc ^= byte
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1))
  }
  return ~crc >>> 0
}

function chunk(type: string, data: Buffer): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data])
  const out = Buffer.alloc(body.length + 8)
  out.writeUInt32BE(data.length, 0)
  body.copy(out, 4)
  out.writeUInt32BE(crc32(body), body.length + 4)
  return out
}

/** A solid-colour PNG, 320 by 200. */
function png(rgb: readonly [number, number, number]): Buffer {
  const width = 320
  const height = 200
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: width }, () => rgb).flat())])
  const header = Buffer.alloc(13)
  header.writeUInt32BE(width, 0)
  header.writeUInt32BE(height, 4)
  header.set([8, 2, 0, 0, 0], 8)
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(Array.from({ length: height }, () => row)))), chunk('IEND', Buffer.alloc(0))])
}

interface Upload { name: string; mimeType: string; buffer: Buffer }

async function attach(request: APIRequestContext, baseURL: string, todo: string, { name, mimeType, buffer }: Upload): Promise<string> {
  const res = await request.post(`${baseURL}/api/work-items/${todo}/attachments`, { headers: authorization, multipart: { file: { name, mimeType, buffer } } })
  expect(res.ok(), `${name}: ${res.status()}`).toBe(true)
  return ((await res.json()) as { attachment: { id: string } }).attachment.id
}

interface Served { ranges: { begin: number; end: number }[]; wholeReads: number }

/** The over-32 MB PDF, as an extra row on the Files list and bytes served by range. */
async function addBigPdf(page: Page, fixture: PdfFixture): Promise<Served> {
  const served: Served = { ranges: [], wholeReads: 0 }
  await page.route(/\/api\/work-items\/[^/]+\/attachments\?/, async (route: Route) => {
    const response = await route.fetch()
    const body = (await response.json()) as { attachments: Record<string, unknown>[] }
    const first = body.attachments[0]
    body.attachments.push({ ...first, id: BIG_ID, filename: fixture.name, mime: 'application/pdf', bytes: fixture.bytes.length, supersededBy: null, commentId: null })
    await route.fulfill({ response, json: body })
  })
  await page.route(`**/api/work-items/*/attachments/${BIG_ID}`, async (route: Route) => {
    const request = route.request()
    const headers = { 'content-type': 'application/pdf', 'accept-ranges': 'bytes' }
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers().range ?? '')
    if (!range) {
      served.wholeReads += 1
      return route.fulfill({ status: 200, headers, body: fixture.bytes })
    }
    const begin = Number(range[1])
    const end = Math.min(range[2] ? Number(range[2]) : fixture.bytes.length - 1, fixture.bytes.length - 1)
    served.ranges.push({ begin, end })
    return route.fulfill({ status: 206, headers: { ...headers, 'content-range': `bytes ${begin}-${end}/${fixture.bytes.length}` }, body: fixture.bytes.subarray(begin, end + 1) })
  })
  return served
}

async function openFiles(page: Page, todo: string): Promise<void> {
  await page.goto(`/todos/${todo}`, { waitUntil: 'networkidle' })
  await page.getByRole('tab', { name: /^Files/ }).click()
  await expect(page.getByTestId('attachment-strip')).toBeVisible()
}

const cardOf = (page: Page, name: string) => page.getByTestId('attachment-strip').getByRole('listitem').filter({ hasText: name })

/** Each PDF's card in turn, scrolled into view and given time to settle: its page drawn, or (the encrypted one) given up on. */
async function showEveryCard(page: Page): Promise<void> {
  for (const name of ['multi.pdf', 'locked.pdf', 'big.pdf']) {
    const card = cardOf(page, name)
    await card.scrollIntoViewIfNeeded({ timeout: 1000 }).catch(() => {})
    await expect.poll(() => card.evaluateAll((nodes) => nodes.length === 0 ? 'gone' : (nodes[0] as HTMLElement).dataset.pdfThumbnail ?? ''), { timeout: 30_000 }).toMatch(/^(ready|failed)$/)
  }
}

const readyPdfCards = (page: Page) => page.locator('[data-pdf-thumbnail="ready"]')

for (const size of SIZES) {
  test.describe(`at ${size.name} width`, () => {
    test.use({ viewport: { width: size.width, height: size.height }, serviceWorkers: 'block', extraHTTPHeaders: authorization })

    let todo = ''
    test.beforeAll(async ({ request, baseURL }) => {
      const created = await request.post(`${baseURL}/api/work-items`, { headers: authorization, data: { title: `Files tab previews (${size.name})`, autoStart: false } })
      expect(created.ok()).toBe(true)
      todo = ((await created.json()) as { workItem: { id: string } }).workItem.id
      await attach(request, baseURL!, todo, { name: 'blue.png', mimeType: 'image/png', buffer: png([40, 90, 200]) })
      await attach(request, baseURL!, todo, { name: 'multi.pdf', mimeType: 'application/pdf', buffer: fixtures.multi.bytes })
      await attach(request, baseURL!, todo, { name: 'locked.pdf', mimeType: 'application/pdf', buffer: fixtures.encrypted.bytes })
      await attach(request, baseURL!, todo, { name: 'green.png', mimeType: 'image/png', buffer: png([30, 150, 90]) })
    })

    test.afterEach(async ({ page }, testInfo) => {
      if (testInfo.status !== testInfo.expectedStatus) await page.screenshot({ path: testInfo.outputPath('failure.png') }).catch(() => {})
    })

    test('fills the PDF cards with page 1, keeps the encrypted one as a type card, and reads the big one by range only', async ({ page }, testInfo) => {
      const served = await addBigPdf(page, fixtures.big)
      await openFiles(page, todo)
      await showEveryCard(page)
      await expect(readyPdfCards(page)).toHaveCount(2, { timeout: 30_000 })
      // The encrypted PDF keeps its card, with its file-type face, its title and Save; it has no page.
      const locked = cardOf(page, 'locked.pdf')
      await expect(locked).toHaveCount(1)
      await expect(locked).toHaveAttribute('data-pdf-thumbnail', 'failed')
      // The type icon is the card's middle element; the link over the face is empty.
      await expect(locked.locator('svg:not(button svg):not(a svg)').first()).toBeVisible()
      await expect(locked.locator('img')).toHaveCount(0)
      // Five cards: two pictures and three PDFs, none of the PDFs a slideshow member.
      await expect(page.getByTestId('attachment-strip').getByRole('listitem')).toHaveCount(5)
      for (const card of await readyPdfCards(page).all()) {
        const image = card.locator('img')
        expect(await image.evaluate((node: HTMLImageElement) => node.naturalWidth)).toBeGreaterThan(0)
        expect(await image.evaluate((node) => getComputedStyle(node).objectPosition)).toBe('50% 0%')
        expect(await image.evaluate((node) => getComputedStyle(node).objectFit)).toBe('cover')
        const box = (await card.boundingBox())!
        const picture = (await image.boundingBox())!
        // The page fills the card; the card is the golden ratio, at most 380 px high on a desktop.
        expect(Math.abs(picture.width - box.width)).toBeLessThan(1.5)
        expect(Math.abs(picture.height - box.height)).toBeLessThan(1.5)
        if (box.height < 379) expect(box.width / box.height).toBeCloseTo(1.618, 1)
        else expect(box.height).toBeLessThanOrEqual(380.5)
        await expect(card.getByRole('link', { name: /^Download / })).toBeVisible()
      }
      const fetched = served.ranges.reduce((sum, range) => sum + (range.end - range.begin + 1), 0)
      expect(served.ranges.length).toBeGreaterThan(0)
      expect(fetched).toBeLessThan(4 * 1024 * 1024)
      await testInfo.attach('big-pdf-byte-ranges', { body: served.ranges.map((range) => `bytes=${range.begin}-${range.end}`).join('\n') + `\nwhole reads: ${served.wholeReads}`, contentType: 'text/plain' })
      await page.screenshot({ path: testInfo.outputPath(`files-tab-${size.name}.png`) })
    })

    test('reads one PDF at a time, and starts on a card only once it is near the screen', async ({ page }) => {
      await addBigPdf(page, fixtures.big)
      const reads: string[] = []
      page.on('request', (request) => { if (request.headers().range) reads.push(/\/attachments\/(wia_\w+)/.exec(request.url())?.[1] ?? request.url()) })
      await openFiles(page, todo)
      await page.waitForTimeout(2000)
      // On a phone the cards stack, so the last one is far below the screen and nothing has read it yet.
      if (size.name === 'phone') expect(reads).not.toContain(BIG_ID)
      await showEveryCard(page)
      await expect(readyPdfCards(page)).toHaveCount(2, { timeout: 30_000 })
      // One document is open at a time: a file's reads are never interleaved with another's.
      const runs = reads.filter((id, at) => id !== reads[at - 1])
      expect(new Set(runs).size, runs.join(' ')).toBe(runs.length)
      expect(reads).toContain(BIG_ID)
    })

    test('opens the PDF in the viewer on its own when its card is tapped, and Back returns to the Files tab', async ({ page }, testInfo) => {
      await addBigPdf(page, fixtures.big)
      const popups: string[] = []
      page.on('popup', (popup) => popups.push(popup.url()))
      await openFiles(page, todo)
      await showEveryCard(page)
      await expect(readyPdfCards(page)).toHaveCount(2, { timeout: 30_000 })
      const face = cardOf(page, 'multi.pdf').getByRole('link', { name: 'Open multi.pdf' })
      await face.scrollIntoViewIfNeeded()
      await face.click()
      await expect(page.getByTestId('gateway-file-pdf-viewer')).toBeVisible()
      // Only the PDF: the pictures beside it are not in its slideshow.
      await expect(page.getByRole('button', { name: /^(Next|Previous) image$/ })).toHaveCount(0)
      await page.screenshot({ path: testInfo.outputPath(`viewer-${size.name}.png`) })
      await page.goBack()
      // Back is the Todo's page again; its tab selection starts over, as it does after an image, so the Files tab is chosen once more.
      await page.getByRole('tab', { name: /^Files/ }).click()
      await expect(page.getByTestId('attachment-strip')).toBeVisible()
      expect(popups).toEqual([])
    })

    test('asks for nothing off the app\'s origin, with no token in an address', async ({ page, baseURL }) => {
      await addBigPdf(page, fixtures.big)
      const requests: string[] = []
      page.on('request', (request) => requests.push(request.url()))
      await openFiles(page, todo)
      await showEveryCard(page)
      await expect(readyPdfCards(page)).toHaveCount(2, { timeout: 30_000 })
      expect(requests.some((url) => /\/assets\/pdf/.test(url))).toBe(true)
      const origin = new URL(baseURL!).origin
      for (const url of requests) {
        const parsed = new URL(url)
        if (parsed.protocol === 'data:' || parsed.protocol === 'blob:') continue
        expect(parsed.origin, url).toBe(origin)
        expect(url, url).not.toMatch(token)
        expect(url, url).not.toMatch(/token=|secret|password|api[_-]?key|authorization/i)
      }
    })
  })
}
