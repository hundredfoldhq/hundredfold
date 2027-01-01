import { expect, test, type Page } from '@playwright/test'
import { openFramePage, said, tell, type TestApp } from './frame-page'

/** An app with a field, which says what its window hears and does what it is told. */
const app = (name: string): TestApp => ({
  name,
  source: `import { React } from '@hundredfold/app'
const say = (what) => top.postMessage({ says: '${name} ' + what }, '*')
addEventListener('focus', () => say('has the keyboard'))
addEventListener('keydown', (event) => say('heard ' + event.key), true)
export default function App() {
  const field = React.useRef(null)
  React.useEffect(() => {
    const told = {
      take: () => { window.focus(); field.current.blur(); field.current.focus() },
      pretend: () => {
        for (const type of ['pointerdown', 'pointerup', 'click']) field.current.dispatchEvent(new PointerEvent(type, { bubbles: true }))
        field.current.click()
        told.take()
      },
      reload: () => location.reload(),
      ready: () => parent.postMessage({ type: 'hundredfold:app-frame-ready' }, '*'),
    }
    addEventListener('message', ({ data }) => {
      if (!Object.hasOwn(told, data)) return
      told[data]()
      say('did ' + data)
    })
  }, [])
  return React.createElement('div', { style: { height: 900 } },
    React.createElement('input', { ref: field, 'aria-label': 'Field', style: { display: 'block', height: 30 } }),
    React.createElement('p', null, 'Some words'))
}`,
})

const message = (page: Page) => page.getByLabel('Message')
const frame = (page: Page, name: string) => page.frameLocator(`iframe[data-app-frame="${name}"]`)
const field = (page: Page, name: string) => frame(page, name).getByLabel('Field')
/** The keys typed in the dashboard's own window, or in an app's. */
const keys = async (page: Page, where: string) =>
  (await said(page)).filter((what) => what.startsWith(`${where} heard `)).map((what) => what.slice(`${where} heard `.length)).filter((key) => key.length === 1).join('')

/**
 * All that has been typed there, and that its field has it. Playwright makes Firefox think its window always has the focus,
 * and a field that gets it back then goes without the keys, in the dashboard and in a frame alike; its window has them.
 */
async function typed(page: Page, where: string, text: string): Promise<void> {
  await expect.poll(() => keys(page, where)).toBe(text)
  if (page.context().browser()!.browserType().name() !== 'firefox') await expect(where === 'dashboard' ? message(page) : field(page, where)).toHaveValue(text)
}
const times = async (page: Page, what: string) => (await said(page)).filter((each) => each === what).length

/** Presses in the app and types a letter, so that it has been used; then goes back to the message and types there. */
async function useAndLeave(page: Page, name: string): Promise<void> {
  await field(page, name).click()
  await page.keyboard.type('a')
  await typed(page, name, 'a')
  await message(page).click()
  await page.keyboard.type('one ')
}

async function rest(page: Page, name: string): Promise<void> {
  const box = (await page.locator(`iframe[data-app-frame="${name}"]`).boundingBox())!
  await page.mouse.move(box.x + 100, box.y + 80)
  await page.mouse.move(box.x + 104, box.y + 84)
}

/** Has the app do as it is told, and waits until it has and the dashboard has had time to answer. */
async function have(page: Page, name: string, what: string): Promise<void> {
  const before = await times(page, `${name} did ${what}`)
  await tell(page, name, what)
  await expect.poll(() => times(page, `${name} did ${what}`)).toBe(before + 1)
  await page.waitForTimeout(150)
}

test('what is typed goes where it was being typed, with an app that reaches for the keyboard under the pointer', async ({ page }) => {
  await openFramePage(page, [app('one')])
  await useAndLeave(page, 'one')
  await rest(page, 'one')
  await have(page, 'one', 'take')
  await page.keyboard.type('two ')
  await have(page, 'one', 'take')
  await page.keyboard.type('three')
  await typed(page, 'dashboard', 'one two three')
  await typed(page, 'one', 'a')

  await tell(page, 'one', 'take')
  await expect.poll(() => said(page)).toContain('one stopped: keyboard')
  await page.keyboard.type(' four')
  await typed(page, 'dashboard', 'one two three four')
})

test('one press in an app gives it the keyboard, straight after typing elsewhere too', async ({ page, browserName }) => {
  await openFramePage(page, [app('one')])
  await useAndLeave(page, 'one')
  const before = await times(page, 'one has the keyboard')
  await field(page, 'one').click()
  await page.keyboard.type('bc')
  await typed(page, 'one', 'abc')
  await typed(page, 'dashboard', 'one ')
  // Given once, and not taken back and given again.
  if (browserName !== 'firefox') expect(await times(page, 'one has the keyboard')).toBe(before + 1)
})

test('an app cannot press for the person', async ({ page }) => {
  await openFramePage(page, [app('one')])
  await useAndLeave(page, 'one')
  await rest(page, 'one')
  await have(page, 'one', 'pretend')
  await page.keyboard.type('two')
  await typed(page, 'dashboard', 'one two')
  await typed(page, 'one', 'a')
})

test('the keyboard goes from one app to another by a press, and not by the other taking it', async ({ page }) => {
  await openFramePage(page, [app('one'), app('two')])
  await field(page, 'two').click()
  await field(page, 'one').click()
  await page.keyboard.type('a')
  await have(page, 'two', 'take')
  await page.keyboard.type('b')
  await typed(page, 'one', 'ab')
  await typed(page, 'two', '')

  await page.waitForTimeout(1000)
  await field(page, 'two').click()
  await page.keyboard.type('c')
  await typed(page, 'two', 'c')
  await page.waitForTimeout(200)
  await page.keyboard.type('d')
  await typed(page, 'two', 'cd')

  await have(page, 'one', 'take')
  await have(page, 'one', 'take')
  await tell(page, 'one', 'take')
  await expect.poll(() => said(page)).toContain('one stopped: keyboard')
  await page.keyboard.type('e')
  await typed(page, 'two', 'cde')
})

test('Tab goes into an app, on to the next and back', async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', 'its frames hear nothing of the focus moving by Tab, under Playwright')
  await openFramePage(page, [app('one'), app('two')])
  await message(page).click()
  for (const name of ['one', 'two']) {
    await page.keyboard.press('Tab')
    await page.waitForTimeout(200)
    await page.keyboard.type('a')
    await expect.poll(() => keys(page, name)).toBe('a')
  }
  await page.keyboard.press('Shift+Tab')
  await page.waitForTimeout(200)
  await page.keyboard.type('b')
  await expect.poll(() => keys(page, 'one')).toBe('ab')
})

test('an app that starts again is given the keyboard by a press in it, and not without', async ({ page }) => {
  await openFramePage(page, [app('one')])
  for (const [how, round] of [['ready', 1], ['reload', 2]] as const) {
    const loads = await times(page, 'one loaded')
    await tell(page, 'one', how)
    await expect.poll(() => times(page, 'one loaded')).toBe(loads + 1)
    await expect(field(page, 'one')).toBeVisible()
    await field(page, 'one').click()
    await page.keyboard.type('a')
    await expect.poll(() => keys(page, 'one')).toBe('a'.repeat(round))
    await message(page).click()
    await page.keyboard.type('one ')
    await rest(page, 'one')
    await have(page, 'one', 'take')
    await page.keyboard.type('two')
    await typed(page, 'dashboard', 'one two'.repeat(round))
  }
})

test.describe('by touch', () => {
  test.use({ hasTouch: true })

  test('a tap gives an app the keyboard, and what it does by itself does not', async ({ page }) => {
    await openFramePage(page, [app('one')])
    await field(page, 'one').tap()
    await page.keyboard.type('a')
    await typed(page, 'one', 'a')
    await message(page).tap()
    await page.keyboard.type('one ')
    await have(page, 'one', 'take')
    await page.keyboard.type('two')
    await typed(page, 'dashboard', 'one two')
    await page.waitForTimeout(1000)
    await field(page, 'one').tap()
    await page.keyboard.type('b')
    await typed(page, 'one', 'ab')
  })
})
