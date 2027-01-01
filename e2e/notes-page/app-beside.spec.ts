/** Who has the keyboard where a custom app's frame stands in a note, with the note's own editor beside it. The frame is made by the dashboard's code. */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, test, type Browser, type Page } from '@playwright/test'
import type * as Y from 'yjs'
import { ID, open, standIn } from './notes-page'

const WEB = path.resolve('packages/web')
let built: string
test.beforeAll(() => {
  built = fs.mkdtempSync(path.join(os.tmpdir(), 'hundredfold-app-beside-'))
  execFileSync(process.execPath, [path.join(WEB, 'node_modules/vite/bin/vite.js'), 'build', '-c', 'vite.app-frame-test.config.ts', '--outDir', built, '--logLevel', 'warn'], { cwd: WEB, stdio: 'inherit' })
})
test.afterAll(() => fs.rmSync(built, { recursive: true, force: true }))

/** It takes the keyboard when it is told to, and says which keys it heard. It has a page of its own inside it. */
const APP = `import { React } from '@hundredfold/app'
const say = (what) => top.postMessage({ says: what }, '*')
const take = () => { const field = document.querySelector('input'); window.focus(); field.blur(); field.focus(); say('took') }
addEventListener('keydown', ({ key }) => say('heard ' + key), true)
addEventListener('message', ({ data }) => typeof data?.takeIn === 'number' && setTimeout(take, data.takeIn))
export default () => React.createElement('div', null, React.createElement('input', { 'aria-label': 'Field' }),
  React.createElement('iframe', { title: 'Inside', srcDoc: '<input aria-label="Inner">', style: { display: 'block', width: 220, height: 60 } }))`

async function noteWithApp(browser: Browser, { inEditor = false } = {}) {
  const { context, page } = await open(browser)
  const gateway = await standIn(page)
  await page.goto(`/notes/people/${ID}`, { waitUntil: 'networkidle' })
  const note = page.locator(`[data-note-tab="${ID}"]`)
  await expect(note).toHaveAttribute('data-note-ready', 'true')
  await note.evaluate((element, [source, within]) => {
    const box = Object.assign(document.createElement('div'), { style: 'position: absolute; z-index: 5; right: 24px; bottom: 24px; width: 260px; height: 160px; display: flex; background: canvas' })
    Object.assign(box.dataset, { app: 'sample', note: '' })
    const code = Object.assign(document.createElement('script'), { type: 'text/plain', id: 'source-sample', textContent: source })
    if (within) box.contentEditable = 'false'
    ;(within ? element.querySelector('editor-host')! : element).append(box, code)
  }, [APP, inEditor] as const)
  await page.addScriptTag({ content: fs.readFileSync(path.join(built, 'dashboard.js'), 'utf8') })
  const app = page.frameLocator('iframe[data-app-frame="sample"]').frameLocator('iframe')
  const field = app.getByLabel('Field')
  await expect(field).toBeVisible()
  const blocks = gateway.live.doc.getMap<Y.Map<unknown>>('blocks')
  /** What each block is, and its words with how they look. */
  const looks = () => JSON.stringify([...blocks.values()].map((block) => [block.get('sys:parent'), block.get('prop:type'), (block.get('prop:text') as Y.Text | undefined)?.toDelta(), block.get('sys:children')]))
  return { context, page, note, app, field, looks, doc: () => JSON.stringify(blocks.toJSON()) }
}

const said = (page: Page) => page.evaluate(() => window.framePage.said)
const heard = async (page: Page) => (await said(page)).filter((each) => each.startsWith('heard ')).map((each) => each.slice(6)).join('')
/** Has the app take the keyboard a moment from now, without waiting for it. */
const takeIn = (page: Page, ms: number) => page.evaluate((after) => window.framePage.tell('sample', { takeIn: after }), ms)

test('what is typed in the note stays in it while the app reaches for the keyboard', async ({ browser }) => {
  const { context, page, note, doc } = await noteWithApp(browser)
  await note.getByText('Ask about the water butt.').click()
  await page.keyboard.press('End')
  await page.keyboard.type(' One')
  await takeIn(page, 0)
  await expect.poll(() => said(page)).toContain('took')
  await page.waitForTimeout(100)
  await page.keyboard.type(' two')
  await expect(note.getByText('Ask about the water butt. One two')).toBeVisible()
  await expect.poll(doc).toContain('Ask about the water butt. One two')
  expect(await heard(page)).toBe('')
  await context.close()
})

// The Tab is the note's or, in the moment the app has the keyboard, the app's. The words after it are the note's in either case.
for (const after of [0, 11, 13, 25]) {
  test(`what follows a Tab is the note’s as the app reaches for the keyboard, ${after} ms after`, async ({ browser }) => {
    const { context, page, note, doc } = await noteWithApp(browser)
    const line = note.getByText('Mend the cold frame')
    await line.click()
    await page.keyboard.press('End')
    const before = (await line.boundingBox())!.x
    await takeIn(page, after)
    await page.waitForTimeout(8)
    await page.keyboard.press('Tab')
    await expect.poll(() => said(page)).toContain('took')
    await page.waitForTimeout(100)
    await page.keyboard.type(' soon')
    await expect(note.getByText('Mend the cold frame soon')).toBeVisible()
    await expect.poll(doc).toContain('Mend the cold frame soon')
    const caught = await heard(page)
    expect(['', 'Tab']).toContain(caught)
    if (!caught) expect((await line.boundingBox())!.x).toBeGreaterThan(before + 8)
    await context.close()
  })
}

test('one press gives the app the keyboard straight after typing, and another gives it back to the note', async ({ browser }) => {
  const { context, page, note, field, doc } = await noteWithApp(browser)
  await note.getByText('Ask about the water butt.').click()
  await page.keyboard.press('End')
  await page.keyboard.type(' One')
  await expect.poll(doc).toContain('butt. One')
  await field.click()
  await page.keyboard.type('xyz')
  await expect.poll(() => heard(page)).toBe('xyz')
  await page.waitForTimeout(700)
  expect(doc()).not.toContain('xyz')
  await expect(note.getByText('Ask about the water butt. One', { exact: true })).toBeVisible()
  await note.getByText('Ask about the water butt. One').click()
  await page.keyboard.press('End')
  await page.keyboard.type(' two')
  await expect.poll(doc).toContain('butt. One two')
  expect(await heard(page)).toBe('xyz')
  await context.close()
})

test('a shortcut pressed in the app is the dashboard’s and does nothing to the note', async ({ browser }) => {
  const { context, page, note, field, looks } = await noteWithApp(browser)
  await note.getByText('Ask about the water butt.').dblclick()
  await field.click()
  await page.keyboard.type('x')
  await expect.poll(() => heard(page)).toBe('x')
  const before = looks()
  for (const [keys, key] of [['Control+b', 'b'], ['Control+Alt+6', '6'], ['Control+k', 'k']] as const) {
    await page.keyboard.press(keys)
    await expect.poll(() => said(page)).toContain(`dashboard heard ${key}`)
    await page.waitForTimeout(300)
    expect(looks()).toBe(before)
  }
  await expect(page.locator('link-popup')).toHaveCount(0)
  await context.close()
})

for (const inEditor of [false, true]) {
  test(`Tab goes past an app ${inEditor ? 'in' : 'beside'} the editor from a page inside it, and no key pressed at its edge is the note’s`, async ({ browser }) => {
    const { context, page, note, app, looks } = await noteWithApp(browser, { inEditor })
    await note.getByText('Mend the cold frame').dblclick()
    await app.getByLabel('Field').click()
    await app.frameLocator('iframe').getByLabel('Inner').click()
    await page.keyboard.type('a')
    const atEdge = () => page.evaluate(() => document.activeElement?.hasAttribute('data-app-edge') === true)
    const before = looks()
    await page.waitForTimeout(300)
    await page.keyboard.press('Tab')
    await expect.poll(atEdge).toBe(true)
    for (const other of ['Backspace', 'Control+b', 'Enter']) await page.keyboard.press(other)
    expect(await atEdge()).toBe(true)
    await page.keyboard.press('Tab')
    await expect.poll(atEdge).toBe(false)
    await page.waitForTimeout(300)
    expect(looks()).toBe(before)
    await context.close()
  })
}
