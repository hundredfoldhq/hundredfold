import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import { connect, type AddressInfo } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type Page } from '@playwright/test'
import { DESKTOP, api, enable, instanceHome, open } from './gateway'

/**
 * The page a custom app's frame shows, as a real gateway serves it, and what stays as it was for an app in a tab of its own.
 */
const WEB = path.resolve('packages/web')
const gateway = new URL(process.env.HUNDREDFOLD_VERIFY_URL ?? 'http://127.0.0.1:8060')

let built: string
let site: http.Server
let siteAt: string

test.beforeAll(async () => {
  built = fs.mkdtempSync(path.join(os.tmpdir(), 'hundredfold-app-frame-'))
  execFileSync(process.execPath, [path.join(WEB, 'node_modules/vite/bin/vite.js'), 'build', '-c', 'vite.app-frame-test.config.ts', '--outDir', built, '--logLevel', 'warn'], { cwd: WEB, stdio: 'inherit' })
  site = http.createServer((_request, response) => response.setHeader('content-type', 'text/html').end('<p>Another site</p>'))
  await new Promise<void>((resolve) => site.listen(0, '127.0.0.1', resolve))
  siteAt = `http://127.0.0.1:${(site.address() as AddressInfo).port}/`
})
test.afterAll(() => {
  site.close()
  fs.rmSync(built, { recursive: true, force: true })
})

/** Asked as it is written: a client made for it would tidy the address first. */
function head(target: string): Promise<string> {
  return new Promise((resolve, reject) => {
    let answer = ''
    const socket = connect(Number(gateway.port), gateway.hostname, () => socket.write(`GET ${target} HTTP/1.1\r\nHost: ${gateway.host}\r\nConnection: close\r\n\r\n`))
    socket.on('data', (chunk) => (answer += chunk)).on('error', reject).on('end', () => resolve(answer.split('\r\n\r\n')[0]!.toLowerCase()))
  })
}

/** A frame for an app in a page of the gateway's, made by the dashboard's own code. */
async function framed(page: Page, at: string): Promise<string[]> {
  await page.goto(at)
  await page.evaluate(() => {
    document.body.innerHTML = '<div data-app="sample" data-note style="display:flex;width:400px;height:200px"></div><script type="text/plain" id="source-sample"></script>'
    document.getElementById('source-sample')!.textContent = "import { React } from '@hundredfold/app'\nexport default () => React.createElement('p', null, 'Drawn in its frame')"
  })
  await page.addScriptTag({ content: fs.readFileSync(path.join(built, 'dashboard.js'), 'utf8') })
  await expect(page.frameLocator('iframe[data-app-frame="sample"]').frameLocator('iframe').getByText('Drawn in its frame')).toBeVisible()
  return page.evaluate(() => window.framePage.said)
}

test('the page is served with its policy, however its address is written', async () => {
  for (const target of ['/app-frame.html', '/app-frame.html?x', '//app-frame.html', '/./app-frame.html', '/assets/../app-frame.html']) {
    expect(await head(target), target).toMatch(/content-security-policy: sandbox allow-scripts allow-forms allow-modals; default-src 'none'/)
  }
  for (const target of ['/', '/index.html', '/%61pp-frame.html']) expect(await head(target), target).not.toContain('content-security-policy')
})

test('an app runs in it, at the gateway and behind a proxy with another name', async ({ page }) => {
  expect(await framed(page, `${gateway.origin}/icons/`)).toContain('sample loaded')
  const proxy = http.createServer((request, response) => {
    const headers = { ...request.headers, host: gateway.host, 'x-forwarded-host': request.headers.host!, 'x-forwarded-proto': 'http' }
    request.pipe(http.request({ host: gateway.hostname, port: gateway.port, path: request.url, method: request.method, headers }, (answer) => {
      response.writeHead(answer.statusCode!, answer.headers)
      answer.pipe(response)
    }))
  })
  await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve))
  expect(await framed(page, `http://localhost:${(proxy.address() as AddressInfo).port}/icons/`)).toContain('sample loaded')
  proxy.closeAllConnections()
  proxy.close()
})

test('an app in a tab of its own shows another site in a frame, as before', async ({ browser }) => {
  const folder = path.join(instanceHome(), 'apps', 'site-window')
  fs.mkdirSync(folder, { recursive: true })
  fs.writeFileSync(path.join(folder, 'app.tsx'), `import { React } from '@hundredfold/app'
export const meta = { name: 'Site window', version: '0.1.0' }
export default () => <iframe title="A site" src="${siteAt}" />
`)
  const page = await open(browser, DESKTOP, '/')
  await expect.poll(() => enable(page, 'site-window'), { timeout: 20_000 }).toBe(200)
  await page.goto('/apps/site-window')
  await expect(page.frameLocator('iframe[title="A site"]').getByText('Another site')).toBeVisible()
  // The specs after this one count the apps there are.
  fs.rmSync(folder, { recursive: true })
  await expect.poll(async () => JSON.stringify((await api(page, '/api/apps')).body)).not.toContain('site-window')
  await page.context().close()
})

test('a page of HTML is previewed, as before', async ({ browser }) => {
  const page = await open(browser, DESKTOP, '/')
  const form = await page.evaluate(async () => {
    const body = new FormData()
    body.append('file', new File(['<p>A report</p>'], 'report.html', { type: 'text/html' }))
    const answer = await fetch('/api/files', { method: 'POST', body })
    return { status: answer.status, file: (await answer.json()) as { id: string } }
  })
  expect(form.status, JSON.stringify(form)).toBeLessThan(300)
  await page.goto(`/view?${new URLSearchParams({ src: `/api/files/${form.file.id}`, name: 'report.html' })}`)
  await expect(page.frameLocator('iframe').getByText('A report')).toBeVisible()
  await page.context().close()
})
