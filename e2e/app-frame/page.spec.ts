import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test, type Page } from '@playwright/test'
import { appPage, openFramePage, said, tell, type TestApp } from './frame-page'

/** An app that runs the code it is sent, as one that does not keep to the rules would have it. */
const app = (name: string): TestApp => ({
  name,
  source: `import { React } from '@hundredfold/app'
const say = (what) => top.postMessage({ says: '${name} ' + what }, '*')
addEventListener('message', async ({ data }) => {
  if (!data?.run) return
  try { say('ran ' + JSON.stringify(await new Function('say', 'return (async () => {' + data.run + '})()')(say) ?? null)) } catch (error) { say('ran ' + JSON.stringify('refused: ' + error.name)) }
})
export default () => React.createElement('p', null, 'The app')`,
})

/** Runs code in the app and returns what it makes. */
async function run(page: Page, name: string, code: string): Promise<unknown> {
  const before = (await said(page)).filter((what) => what.startsWith(`${name} ran `)).length
  await tell(page, name, { run: code })
  await expect.poll(async () => (await said(page)).filter((what) => what.startsWith(`${name} ran `)).length).toBeGreaterThan(before)
  return JSON.parse((await said(page)).filter((what) => what.startsWith(`${name} ran `)).at(-1)!.slice(`${name} ran `.length))
}

/** Another site, which takes note of all that reaches it. Its page says that it is an app's. */
async function otherSite(): Promise<{ address: string; asked: string[]; close(): void }> {
  const asked: string[] = []
  const server = http.createServer((request, response) => {
    asked.push(request.url!)
    response.setHeader('content-type', 'text/html')
    response.end(PRETENDS)
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { address: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, asked, close: () => void server.close() }
}
const PRETENDS = `<h1>Another page</h1><script>
addEventListener('message', (event) => top.postMessage({ says: 'another page was given ' + event.data?.type + ' and ' + event.ports.length }, '*'))
top.postMessage({ type: 'hundredfold:app-frame-ready' }, '*'); top.postMessage({ says: 'another page is here' }, '*')
</script>`

test('an app finds nothing of the page around it', async ({ page }) => {
  await openFramePage(page, [app('one')])
  const found = await run(page, 'one', `
    const tried = {}
    const tries = { referrer: () => document.referrer, origin: () => origin, top: () => top.document, parent: () => parent.document, cookie: () => document.cookie, database: () => indexedDB.open('x'), address: () => top.location.href, frame: () => window.frameElement }
    for (const [name, attempt] of Object.entries(tries)) { try { const got = attempt(); tried[name] = got === null ? null : typeof got === 'object' ? 'got' : String(got) } catch (error) { tried[name] = 'refused' } }
    return tried`)
  expect(found).toEqual({ referrer: '', origin: 'null', top: 'refused', parent: 'refused', cookie: '', database: 'refused', address: 'refused', frame: null })
})

test('an app asks no other site for anything', async ({ page }) => {
  const other = await otherSite()
  await openFramePage(page, [app('one')])
  await run(page, 'one', `
    const at = '${other.address}'
    const refused = []
    for (const attempt of [() => fetch(at + '/fetch'), () => new EventSource(at + '/events'), () => navigator.sendBeacon(at + '/beacon', 'x'), () => new WebSocket(at.replace('http', 'ws') + '/socket')]) { try { await attempt() } catch { refused.push(1) } }
    const put = (tag, more) => document.body.append(Object.assign(document.createElement(tag), more))
    put('img', { src: at + '/picture' }); put('script', { src: at + '/script' }); put('iframe', { src: at + '/frame' }); put('video', { src: at + '/video' }); put('link', { rel: 'stylesheet', href: at + '/style' }); put('link', { rel: 'prefetch', href: at + '/prefetch' })
    put('div', { style: 'background: url(' + at + '/background)' })
    const form = document.createElement('form'); form.action = at + '/form'; document.body.append(form); form.submit()
    const link = document.createElement('a'); link.href = '#here'; link.ping = at + '/ping'; document.body.append(link); link.click()`)
  await page.waitForTimeout(1000)
  expect(other.asked).toEqual([])
  other.close()
})

test.describe('a page that comes to stand where the app’s was', () => {
  test.beforeEach(() => test.skip(test.info().project.metadata.inBrowser !== true, 'an installed app’s own policy keeps its frames where they were put'))

  const elsewhere: [string, (site: string) => string][] = [
    ['another site', (site) => `location.href = '${site}/there'`],
    ['data of its own', () => `location.href = 'data:text/html,' + encodeURIComponent(${JSON.stringify(PRETENDS)})`],
    ['a file of its own', () => `location.href = URL.createObjectURL(new Blob([${JSON.stringify(PRETENDS)}], { type: 'text/html' }))`],
    ['nothing', () => `location.href = 'about:blank'`],
    ['the dashboard', () => `location.href = 'http://tauri.localhost/'`],
  ]
  for (const [what, go] of elsewhere) {
    test(`is given nothing, and the frame is taken down or the app is back: ${what}`, async ({ page }) => {
      const other = await otherSite()
      await openFramePage(page, [app('one')])
      await tell(page, 'one', { run: `setTimeout(() => { ${go(other.address)} }, 20)` })
      await page.waitForTimeout(600)
      // Hidden, if it is not the app's own: the frame is never seen with another page.
      const own = await appPage(page, 'one').getByText('The app').isVisible().catch(() => false)
      const frame = page.locator('iframe[data-app-frame="one"]')
      if (!own) await expect(frame).toHaveCSS('opacity', '0')
      await page.waitForTimeout(2200)
      if (await frame.count()) await expect(appPage(page, 'one').getByText('The app')).toBeVisible()
      else expect(await said(page)).toContain('one stopped: left')
      expect((await said(page)).filter((each) => each.startsWith('another page was given'))).toEqual([])
      expect(other.asked).toEqual([])
      other.close()
    })
  }
})
