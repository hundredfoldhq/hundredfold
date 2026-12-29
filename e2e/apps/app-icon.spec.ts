import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { expect, test, type Locator, type Page } from '@playwright/test'
import { signIn } from './gateway'

/**
 * A hostile `icon.svg`, drawn both ways by the real dashboard: it makes no request and sets no global. The test answers
 * the apps routes itself, so any gateway serving the built dashboard will do.
 */

const artifacts = process.env.HUNDREDFOLD_VERIFY_ARTIFACTS

const hits: string[] = []
const collector = http.createServer((request, response) => {
  hits.push(request.url ?? '')
  response.writeHead(200, { 'content-type': 'image/svg+xml', 'access-control-allow-origin': '*' })
  response.end('<svg xmlns="http://www.w3.org/2000/svg"/>')
})
let origin = ''

test.beforeAll(async () => {
  await new Promise<void>((done) => collector.listen(0, '127.0.0.1', done))
  origin = `http://127.0.0.1:${(collector.address() as AddressInfo).port}`
})
test.afterAll(() => void collector.close())

/** Everything an SVG can try: handlers, script, CSS import and external paint, an external image, an embedded page. */
const hostile = (fill: string) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" onload="top.__iconRan = true">
  <script>top.__iconRan = true; fetch('${origin}/script')</script>
  <style>@import url('${origin}/import.css'); rect { fill: url('${origin}/css-fill.svg#a'); mask-image: url('${origin}/css-mask.svg') }</style>
  <rect width="24" height="24" style="fill: url('${origin}/inline-fill.svg#a') none"/>
  <image href="${origin}/image.png" width="8" height="8"/>
  <use href="${origin}/use.svg#a"/>
  <foreignObject width="24" height="24"><iframe xmlns="http://www.w3.org/1999/xhtml" src="${origin}/frame"></iframe></foreignObject>
  <circle cx="12" cy="12" r="10" fill="${fill}"/>
</svg>`

const APPS = [
  { id: 'themed', name: 'Themed icon', file: () => hostile('currentColor') },
  { id: 'painted', name: 'Painted icon', file: () => hostile('#e11d48') },
  { id: 'broken', name: 'Broken icon', file: () => '<svg xmlns="http://www.w3.org/2000/svg"><not closed' },
]

const row = ({ id, name }: (typeof APPS)[number]) => ({
  id, name, enabled: true, status: 'ok', warnings: [], build: '1', icon: { svg: true }, hasPage: true, hasPanel: false,
  commands: [], functions: [], webhooks: [], background: null, hasSettings: false,
})

async function open(page: Page): Promise<void> {
  await page.route('**/api/apps', (route) => route.fulfill({ json: APPS.map(row) }))
  await page.route('**/api/apps/*/icon.svg', (route) => {
    const app = APPS.find((entry) => route.request().url().includes(`/${entry.id}/`))!
    return route.fulfill({ contentType: 'image/svg+xml', body: app.file() })
  })
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.addInitScript(() => localStorage.setItem('hundredfold-onboarded', 'true'))
  await signIn(page)
  await page.goto('/')
}

/** Whether the icon paints anything: its place looks different with it cleared. */
async function paints(icon: Locator): Promise<boolean> {
  const drawn = await icon.screenshot()
  await icon.evaluate((element: HTMLElement) => { element.style.opacity = '0' })
  const blank = await icon.screenshot()
  await icon.evaluate((element: HTMLElement) => { element.style.opacity = '' })
  return !drawn.equals(blank)
}

test('a hostile icon drawn either way makes no request and sets no global', async ({ page }) => {
  await open(page)
  const rail = page.getByTestId('rail-items')
  const themed = rail.locator('span[data-app-icon="themed"]')
  const painted = rail.locator('img[data-app-icon="painted"]')
  await expect(themed).toBeVisible()
  await expect(painted).toBeVisible()
  await expect(rail.locator('[aria-label="Broken icon"] svg')).toBeVisible()
  await expect(rail.locator('[data-app-icon="broken"]')).toHaveCount(0)
  expect(await paints(themed)).toBe(true)
  expect(await paints(painted)).toBe(true)
  if (artifacts) await rail.screenshot({ path: path.join(artifacts, 'app-icons-rail.png') })

  await page.emulateMedia({ forcedColors: 'active' })
  expect(await paints(themed)).toBe(true)
  await page.emulateMedia({ forcedColors: 'none' })

  await page.waitForTimeout(1_000)
  expect(hits).toEqual([])
  expect(await page.evaluate(() => '__iconRan' in window)).toBe(false)

  // The control: the same file put into the document does reach the collector, so silence above means something.
  await page.evaluate((markup) => document.body.insertAdjacentHTML('beforeend', markup), hostile('#000'))
  await expect.poll(() => hits.length).toBeGreaterThan(0)
})
