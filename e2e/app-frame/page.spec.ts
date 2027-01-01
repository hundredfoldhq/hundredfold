import http from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test, type Page } from '@playwright/test'
import { appPage, openFramePage, ORIGIN, said, tell, type TestApp } from './frame-page'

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

test.describe('the page of the frames', () => {
  test.beforeEach(() => test.skip(test.info().project.metadata.inBrowser !== true, 'an installed app serves it with a policy of its own'))

  /** Puts the page in a plain frame, with no sandbox, and says what came of it. */
  const inPlainFrame = (page: Page) =>
    page.evaluate(async () => {
      const heard: unknown[] = []
      const frame = document.createElement('iframe')
      const hear = (event: MessageEvent) => event.source === frame.contentWindow && heard.push(event.data?.type)
      addEventListener('message', hear)
      frame.src = '/app-frame.html'
      await new Promise((resolve) => {
        frame.onload = resolve
        document.body.append(frame)
      })
      const { port1, port2 } = new MessageChannel()
      const answered: unknown[] = []
      port1.onmessage = (event) => answered.push(event.data)
      frame.contentWindow!.postMessage({ type: 'hundredfold:app-frame-connect' }, '*', [port2, new MessageChannel().port2])
      port1.postMessage({ type: 'load', appId: 'one', name: 'one', source: 'export default () => null', task: { kind: 'view', part: 'page', path: '/' }, state: {}, look: { attributes: [], bodyClass: '', sheets: [], css: [] }, keys: { strokes: [], platform: 'other' }, storage: { local: [], session: [] } })
      await new Promise((resolve) => setTimeout(resolve, 500))
      return { heard, answered, reached: frame.contentDocument !== null }
    })

  test('has no origin by its policy alone', async ({ page }) => {
    await openFramePage(page, [app('one')])
    expect((await inPlainFrame(page)).reached).toBe(false)
  })

  test('runs no app where it has an origin, by its script alone', async ({ page }) => {
    await openFramePage(page, [app('one')], { policy: true })
    expect(await inPlainFrame(page)).toEqual({ heard: [], answered: [], reached: true })
  })

  test('is framed by no other site', async ({ page }) => {
    await openFramePage(page, [app('one')])
    await page.route('http://other.invalid/', (route) => route.fulfill({ contentType: 'text/html', body: `<script>heard = []; addEventListener('message', (event) => heard.push(event.data))</script><iframe sandbox="allow-scripts" src="${ORIGIN}/app-frame.html"></iframe>` }))
    await page.goto('http://other.invalid/')
    await page.waitForTimeout(700)
    expect(await page.evaluate('heard')).toEqual([])
  })

  test('is empty in a tab of its own', async ({ page }) => {
    await openFramePage(page, [app('one')])
    await page.goto(`${ORIGIN}/app-frame.html`)
    await page.evaluate(() => window.postMessage({ type: 'hundredfold:app-frame-connect' }, '*', [new MessageChannel().port2, new MessageChannel().port2]))
    await page.waitForTimeout(200)
    expect(await page.evaluate(() => [window.origin, document.body.innerText.trim()])).toEqual(['null', ''])
  })

  test('is given up when it never comes', async ({ page }) => {
    await openFramePage(page, [app('one')], { script: true })
    await page.waitForTimeout(8_000)
    expect(await said(page)).toEqual([])
    await expect.poll(() => said(page), { timeout: 4_000 }).toEqual(['one stopped: late'])
    await expect(page.locator('iframe')).toHaveCount(0)
  })

  test('is back when its block is moved, and when it starts again', async ({ page }) => {
    await openFramePage(page, [app('one'), app('two')])
    await page.getByLabel('Message').focus()
    for (const again of ["document.body.append(document.querySelector('[data-app=one]'))", "document.body.prepend(document.querySelector('[data-app=one]'))"]) {
      await page.evaluate(again)
      await expect(appPage(page, 'one').getByText('The app')).toBeVisible()
      await expect(page.locator('iframe[data-app-frame="one"]')).toHaveCSS('opacity', '1')
    }
    await tell(page, 'one', { run: 'setTimeout(() => location.reload(), 20)' })
    await expect.poll(async () => (await said(page)).filter((each) => each === 'one loaded').length).toBe(4)
    await expect(appPage(page, 'one').getByText('The app')).toBeVisible()
    await page.waitForTimeout(2_300)
    expect((await said(page)).filter((each) => each.includes('stopped'))).toEqual([])
    await page.keyboard.type('still here')
    await expect(page.getByLabel('Message')).toHaveValue('still here')
  })
})

const moveBlock = (page: Page, name: string) => page.evaluate((app) => document.body.append(document.querySelector(`[data-app="${app}"]`)!), name)

for (const [what, act] of [
  ['closed', (page: Page) => page.evaluate(() => document.querySelector('[data-app="one"]')!.remove())],
  ['moved', (page: Page) => moveBlock(page, 'one')],
] as const) {
  test(`an app that is starting starts, as the one beside it is ${what}`, async ({ page }) => {
    test.skip(test.info().project.metadata.inBrowser !== true, 'only there is the page watched')
    await openFramePage(page, [app('one'), app('two')], { wait: true }, { really: true, script: { takes: 800 } })
    await page.waitForTimeout(400)
    await act(page)
    await expect.poll(() => said(page), { timeout: 5_000 }).toContain('two loaded')
    if (what === 'moved') await expect.poll(() => said(page), { timeout: 5_000 }).toContain('one loaded')
    await expect(appPage(page, 'two').getByText('The app')).toBeVisible()
  })
}

test('a block that is moved on a slow connection has as long as a new one', async ({ page }) => {
  const script = { takes: 0 }
  await openFramePage(page, [app('one')], {}, { script })
  script.takes = 3_000
  await moveBlock(page, 'one')
  await expect.poll(async () => (await said(page)).filter((each) => each === 'one loaded').length, { timeout: 8_000 }).toBe(2)
  await expect(appPage(page, 'one').getByText('The app')).toBeVisible()
  expect((await said(page)).filter((each) => each.includes('stopped'))).toEqual([])
})

test('an app is given up at once where no browser would show it', async ({ page }) => {
  test.skip(test.info().project.metadata.inBrowser !== true, 'an installed app has an address of its own')
  await openFramePage(page, [app('one')], { wait: true }, { at: 'http://my_box:7777' })
  await expect.poll(() => said(page), { timeout: 2_000 }).toEqual(['one stopped: address'])
  await expect(page.locator('iframe')).toHaveCount(0)
})

test.describe('in a note', () => {
  test.beforeEach(() => test.skip(test.info().project.metadata.inBrowser !== true, 'as for an installed app, whose links its shell opens'))

  const links: TestApp = {
    name: 'one',
    note: true,
    source: `import { React, useAppPath } from '@hundredfold/app'
export default () => React.createElement('nav', null, React.createElement('p', null, 'At ' + useAppPath()), ['/apps/one/freezer', '/apps/two', '/todos', 'https://example.com/recipe', 'mailto:a@example.com'].map((href) => React.createElement('a', { key: href, href, style: { display: 'block' } }, href)))`,
  }

  test('a link moves the app, the dashboard or a new tab, and the page stays', async ({ page }) => {
    await page.context().route('https://example.com/**', (route) => route.fulfill({ contentType: 'text/html', body: '<h1>A recipe</h1>' }))
    await openFramePage(page, [links])
    const app = appPage(page, 'one')
    await app.getByText('/apps/one/freezer').click()
    await expect(app.getByText('At /freezer')).toBeVisible()
    await app.getByText('/apps/two').click()
    await expect.poll(() => said(page)).toContain('notice: Open that app from the sidebar')
    await app.getByText('/todos').click()
    await expect.poll(() => said(page)).toContain('dashboard went to /todos')
    await app.getByText('mailto:').click()
    await expect.poll(() => said(page)).toContain('notice: Only web links open from an app in a note')
    const [opened] = await Promise.all([page.waitForEvent('popup'), app.getByText('example.com/recipe').click()])
    await expect(opened.getByText('A recipe')).toBeVisible()
    expect(await opened.evaluate(() => [window.opener, document.referrer])).toEqual([null, ''])
    await expect(app.getByText('At /freezer')).toBeVisible()
    expect((await said(page)).filter((each) => each.startsWith('dashboard went'))).toEqual(['dashboard went to /todos'])
  })

  test('an app is no longer in use once its block is moved, until it is pressed in again', async ({ page }) => {
    await openFramePage(page, [{ ...app('one'), note: true }])
    const went = async () => (await said(page)).filter((each) => each.startsWith('dashboard went')).length
    const follow = async () => {
      await run(page, 'one', `const link = document.body.appendChild(Object.assign(document.createElement('a'), { href: '/todos' })); link.click()`)
      await page.waitForTimeout(200)
    }
    const text = appPage(page, 'one').getByText('The app')
    await text.click()
    await moveBlock(page, 'one')
    await expect.poll(async () => (await said(page)).filter((each) => each === 'one loaded').length).toBe(2)
    // Longer than any press counts.
    await page.waitForTimeout(1_200)
    await page.keyboard.press('k')
    await follow()
    expect(await went()).toBe(0)
    await text.click()
    await follow()
    expect(await went()).toBe(1)
  })
})

test('what is behind an app shows through it, light and dark', async ({ page }) => {
  await openFramePage(page, [app('one')])
  // The dashboard's own policy lets it read no picture.
  const reader = await page.context().newPage()
  await page.bringToFront()
  const ground = async () => {
    const shot = await page.locator('iframe[data-app-frame="one"]').screenshot()
    // The corner that the app draws nothing in.
    return reader.evaluate(async (data) => {
      const picture = await createImageBitmap(await (await fetch(data)).blob())
      const canvas = new OffscreenCanvas(picture.width, picture.height).getContext('2d')!
      canvas.drawImage(picture, 0, 0)
      return [...canvas.getImageData(picture.width - 20, picture.height - 20, 1, 1).data]
    }, `data:image/png;base64,${shot.toString('base64')}`)
  }
  for (const scheme of ['light', 'dark', 'light']) {
    await page.evaluate((next) => {
      document.documentElement.setAttribute('style', `color-scheme: ${next}; background: rgb(12, 120, 60)`)
    }, scheme)
    await expect.poll(ground, scheme).toEqual([12, 120, 60, 255])
  }
})
