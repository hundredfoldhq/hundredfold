import { expect, test, type Page, type Route, type Worker } from '@playwright/test'
import { CJK_LINES, pdfFixtures, type PdfFixture } from './fixtures'

/**
 * A PDF opens in the in-app viewer, at a phone's width and a desktop's. The PDFs are made when the run starts (see
 * fixtures.ts) and served from the page's own routes, as the gateway serves a file: HEAD, whole reads and byte
 * ranges. Everything else is the real app, served by the instance named by HUNDREDFOLD_VERIFY_BASE_URL.
 * Run by `playwright test -c playwright.pdf-viewer.config.ts`.
 */

const fixtures = pdfFixtures()
const SIZES = [{ name: 'phone', width: 390, height: 844 }, { name: 'desktop', width: 1440, height: 900 }] as const

interface Served {
  ranges: { begin: number; end: number }[]
  wholeReads: number
  urls: string[]
}

/** Serves `fixture` at `/api/files/<id>` like the gateway does: Accept-Ranges, 206 for a range, 200 for a whole read. */
async function serve(page: Page, id: string, fixture: PdfFixture): Promise<Served> {
  const served: Served = { ranges: [], wholeReads: 0, urls: [] }
  await page.route(`**/api/files/${id}`, async (route: Route) => {
    const request = route.request()
    served.urls.push(request.url())
    const headers = { 'content-type': 'application/pdf', 'accept-ranges': 'bytes', 'content-disposition': `attachment; filename="${fixture.name}"` }
    if (request.method() === 'HEAD') return route.fulfill({ status: 200, headers: { ...headers, 'content-length': String(fixture.bytes.length) } })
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

/** Everything the page asked for, and every popup and navigation it made. */
function watch(page: Page) {
  const requests: string[] = []
  const popups: string[] = []
  page.on('request', (request) => requests.push(request.url()))
  page.on('popup', (popup) => popups.push(popup.url()))
  return { requests, popups }
}

const open = (page: Page, id: string, name: string) => page.goto(`/view?${new URLSearchParams({ src: `/api/files/${id}`, name })}`)
const liveCanvases = (page: Page) => page.evaluate(() => [...document.querySelectorAll('canvas')].filter((canvas) => canvas.width > 0).length)

for (const size of SIZES) {
  test.describe(`at ${size.name} width`, () => {
    test.use({ viewport: { width: size.width, height: size.height }, serviceWorkers: 'block' })

    for (const key of ['multi', 'rotated'] as const) {
      test(`opens the ${key} PDF, and draws its pages`, async ({ page }, testInfo) => {
        const served = await serve(page, `pdf-${key}`, fixtures[key])
        await open(page, `pdf-${key}`, fixtures[key].name)
        await expect(page.getByTestId('gateway-file-pdf-viewer')).toBeVisible()
        await expect.poll(() => liveCanvases(page)).toBeGreaterThan(0)
        await expect(page.getByTestId('gateway-file-pdf-loading')).toHaveCount(0)
        const first = await page.getByTestId('pdf-page').first().boundingBox()
        expect(first!.width).toBeLessThanOrEqual(1100)
        expect(first!.width).toBeLessThanOrEqual(size.width)
        await page.screenshot({ path: testInfo.outputPath(`${key}-${size.name}.png`) })
        expect(served.wholeReads).toBeLessThanOrEqual(1)
      })
    }

    test('draws the Chinese, Japanese and Latin lines of a PDF whose fonts are not embedded', async ({ page }, testInfo) => {
      await serve(page, 'pdf-cjk', fixtures.cjk)
      await open(page, 'pdf-cjk', fixtures.cjk.name)
      await expect.poll(() => liveCanvases(page)).toBeGreaterThan(0)
      await expect(page.getByTestId('gateway-file-pdf-loading')).toHaveCount(0)
      // A CID font that is not embedded is placed from a CMap and drawn from a font the reader loads, so a reader
      // that cannot read its data files leaves the line blank. Each line is checked in its own band of the page.
      const inked = () =>
        page.evaluate((lines) => {
          const canvas = [...document.querySelectorAll('canvas')].find((candidate) => candidate.width > 0)
          if (!canvas) return null
          const context = canvas.getContext('2d')!
          const toBand = (y: number) => Math.round((y / 792) * canvas.height)
          const counts: Record<string, number> = {}
          for (const line of lines) {
            const top = toBand(792 - line.baseline - line.size)
            const bottom = toBand(792 - line.baseline + line.size * 0.25)
            const { data } = context.getImageData(0, top, canvas.width, Math.max(1, bottom - top))
            let dark = 0
            for (let at = 0; at < data.length; at += 4) if (data[at + 3] > 0 && data[at] + data[at + 1] + data[at + 2] < 300) dark += 1
            counts[line.key] = dark
          }
          return counts
        }, CJK_LINES)
      for (const line of CJK_LINES) await expect.poll(async () => (await inked())?.[line.key] ?? 0, { message: `the ${line.key} line is drawn` }).toBeGreaterThan(40)
      await page.screenshot({ path: testInfo.outputPath(`cjk-${size.name}.png`) })
    })

    test('draws a rotated page in the shape it is rotated to', async ({ page }) => {
      await serve(page, 'pdf-rotated', fixtures.rotated)
      await open(page, 'pdf-rotated', 'rotated.pdf')
      await expect.poll(() => liveCanvases(page)).toBeGreaterThanOrEqual(2)
      const shapes = await page.getByTestId('pdf-page').evaluateAll((pages) => pages.map((box) => Math.sign((box as HTMLElement).offsetWidth - (box as HTMLElement).offsetHeight)))
      // Page 1 is upright (taller than wide); page 2 is turned a quarter, so it lies down.
      expect(shapes.slice(0, 2)).toEqual([-1, 1])
    })

    for (const [key, reason] of [['encrypted', 'This PDF is password-protected.'], ['corrupt', "This PDF couldn't be read."], ['truncated', "This PDF couldn't be read."]] as const) {
      test(`says why the ${key} PDF is a card, and offers no password prompt`, async ({ page }, testInfo) => {
        await serve(page, `pdf-${key}`, fixtures[key])
        await open(page, `pdf-${key}`, fixtures[key].name)
        await expect(page.getByTestId('gateway-file-card-reason')).toHaveText(reason)
        await expect(page.getByTestId('gateway-file-pdf-viewer')).toHaveCount(0)
        await expect(page.locator('input[type=password]')).toHaveCount(0)
        await page.screenshot({ path: testInfo.outputPath(`${key}-${size.name}.png`) })
      })
    }

    test('keeps a bounded number of live canvases through 1,000 pages, and reads only the bytes it needs', async ({ page }) => {
      const served = await serve(page, 'pdf-thousand', fixtures.thousand)
      await open(page, 'pdf-thousand', 'thousand.pdf')
      await expect(page.getByTestId('gateway-file-pdf-controls')).toContainText('/ 1000')
      await expect.poll(() => liveCanvases(page)).toBeGreaterThan(0)
      let most = 0
      for (const target of ['500', '1000', '250', '1']) {
        const field = page.getByTestId('gateway-file-pdf-page-input')
        await field.fill(target)
        await field.press('Enter')
        await expect(field).toHaveValue(target)
        await expect.poll(() => liveCanvases(page)).toBeGreaterThan(0)
        most = Math.max(most, await liveCanvases(page), await page.locator('canvas').count())
      }
      expect(most).toBeLessThanOrEqual(8)
      expect(served.wholeReads).toBeLessThanOrEqual(1)
    })

    test('opens a PDF of over 32 MB by ranges: page 1 is drawn without the body being fetched', async ({ page }, testInfo) => {
      expect(fixtures.big.bytes.length).toBeGreaterThan(32 * 1024 * 1024)
      const served = await serve(page, 'pdf-big', fixtures.big)
      await open(page, 'pdf-big', 'big.pdf')
      await expect.poll(() => liveCanvases(page), { timeout: 20_000 }).toBeGreaterThan(0)
      // The probe's GET is a whole read the browser cancels once the headers are in; nothing reads the body after.
      const fetched = served.ranges.reduce((sum, range) => sum + (range.end - range.begin + 1), 0)
      expect(fetched).toBeLessThan(4 * 1024 * 1024)
      expect(served.ranges.length).toBeGreaterThan(0)
      await testInfo.attach('byte-ranges', { body: served.ranges.map((range) => `bytes=${range.begin}-${range.end}`).join('\n'), contentType: 'text/plain' })
    })

    test('opens the next PDF after the PDF worker has closed itself, which fires no event', async ({ page }) => {
      const workers: Worker[] = []
      page.on('worker', (worker) => workers.push(worker))
      await serve(page, 'pdf-multi', fixtures.multi)
      await serve(page, 'pdf-rotated', fixtures.rotated)
      await open(page, 'pdf-multi', 'multi.pdf')
      await expect(page.getByTestId('gateway-file-pdf-controls')).toContainText('/ 5')
      await expect.poll(() => liveCanvases(page)).toBeGreaterThan(0)
      expect(workers.length).toBeGreaterThan(0)
      for (const worker of workers) await worker.evaluate(() => self.close()).catch(() => {})
      // Opened in the app, as a tab or a link does it: the page and its worker are not reloaded.
      await page.evaluate((to) => {
        history.pushState({}, '', to)
        dispatchEvent(new PopStateEvent('popstate'))
      }, `/view?${new URLSearchParams({ src: '/api/files/pdf-rotated', name: 'rotated.pdf' })}`)
      await expect(page.getByTestId('gateway-file-pdf-controls')).toContainText('/ 4', { timeout: 30_000 })
      await expect.poll(() => liveCanvases(page)).toBeGreaterThan(0)
      await expect(page.getByTestId('gateway-file-card-reason')).toHaveCount(0)
    })

    test('says a PDF of over 50 MB with a damaged cross-reference is too large, with no Retry, instead of asking for all of it', async ({ page }, testInfo) => {
      const served = await serve(page, 'pdf-damaged-big', fixtures.damagedBig)
      await open(page, 'pdf-damaged-big', 'damaged-big.pdf')
      await expect(page.getByTestId('gateway-file-card-reason')).toHaveText('This PDF is too large to open here.', { timeout: 30_000 })
      await expect(page.getByTestId('gateway-file-retry')).toHaveCount(0)
      await expect(page.getByTestId('gateway-file-pdf-viewer')).toHaveCount(0)
      // No request asked for more than the hold limit.
      for (const range of served.ranges) expect(range.end - range.begin + 1).toBeLessThanOrEqual(50 * 1024 * 1024)
      await page.screenshot({ path: testInfo.outputPath(`damaged-big-${size.name}.png`) })
    })

    test('has no frame, no popup, no blob, and asks for nothing off the app\'s origin or with a token in an address', async ({ page, baseURL }) => {
      await serve(page, 'pdf-multi', fixtures.multi)
      const seen = watch(page)
      await open(page, 'pdf-multi', 'multi.pdf')
      await expect.poll(() => liveCanvases(page)).toBeGreaterThan(0)
      await page.keyboard.press('PageDown')
      await page.waitForTimeout(500)
      expect(await page.locator('iframe, object, embed, frame').count()).toBe(0)
      expect(await page.evaluate(() => document.documentElement.outerHTML.includes('blob:'))).toBe(false)
      expect(seen.popups).toEqual([])
      // The check reads real traffic: the app, the pdf.js chunk and the file's own reads are all in it.
      expect(seen.requests.some((url) => url.includes('/assets/pdf'))).toBe(true)
      expect(seen.requests.some((url) => url.endsWith('/api/files/pdf-multi'))).toBe(true)
      const origin = new URL(baseURL!).origin
      for (const url of seen.requests) {
        const parsed = new URL(url)
        if (parsed.protocol === 'data:') continue
        expect(parsed.origin, url).toBe(origin)
        expect(url, url).not.toMatch(/token|secret|password|api[_-]?key|authorization/i)
        if (parsed.pathname.startsWith('/api/files/')) expect(parsed.search, url).toBe('')
      }
    })
  })
}
