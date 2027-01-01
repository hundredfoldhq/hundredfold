import { expect, test, type Page } from '@playwright/test'
import { appPage, openFramePage, said, tell, type TestApp } from './frame-page'

/** An app with a field, and a link and a frame of its own if it is `whole`, which says what its window hears and does what it is told. */
const app = (name: string, { more = '', whole = false } = {}): TestApp => ({
  name,
  source: `import { React } from '@hundredfold/app'
const say = (what) => top.postMessage({ says: '${name} ' + what }, '*')
addEventListener('focus', () => say('has the keyboard'))
addEventListener('keydown', (event) => say('heard ' + event.key), true)
${more}
export default function App() {
  const field = React.useRef(null)
  React.useEffect(() => {
    const told = {
      take: () => { window.focus(); field.current.blur(); field.current.focus() },
      leave: () => field.current.blur(),
      reach: () => { window.focus(); field.current.focus(); document.querySelector('iframe').focus() },
      'keep reaching': () => { let times = 0; const timer = setInterval(() => { told.reach(); if (++times > 45) clearInterval(timer) }, 80) },
      pretend: () => {
        for (const type of ['pointerdown', 'pointerup', 'click']) field.current.dispatchEvent(new PointerEvent(type, { bubbles: true }))
        field.current.click()
        told.take()
      },
      reload: () => location.reload(),
      ready: () => top.postMessage({ type: 'hundredfold:app-frame-ready' }, '*'),
    }
    addEventListener('message', ({ data }) => {
      if (!Object.hasOwn(told, data)) return
      told[data]()
      say('did ' + data)
    })
  }, [])
  return React.createElement('div', { style: { height: 900 } },
    React.createElement('input', { ref: field, 'aria-label': 'Field', style: { display: 'block', height: 30 } }),
    ${whole} && React.createElement('a', { href: 'https://example.com/', target: '_blank' }, 'Link'),
    ${whole} && React.createElement('iframe', { title: 'Inside', srcDoc: '<input aria-label="Inner" autofocus>', style: { display: 'block', height: 50 } }),
    React.createElement('p', null, 'Some words'))
}`,
})

/** Puts something to drag, and somewhere to drop it, at the end of a page. */
const DRAGGED = `{
  const [from, to] = ['Drag this', 'Drop it here'].map((text) => Object.assign(document.createElement('p'), { textContent: text, style: 'position: relative; z-index: 1; width: 120px; height: 20px; margin: 0; background: silver' }))
  from.draggable = true
  from.addEventListener('dragstart', (event) => event.dataTransfer.setData('text/plain', 'x'))
  to.addEventListener('dragover', (event) => event.preventDefault())
  to.addEventListener('drop', (event) => { event.preventDefault(); to.textContent = 'Dropped' })
  document.body.prepend(from, to)
}`

const message = (page: Page) => page.getByLabel('Message')
const field = (page: Page, name: string) => appPage(page, name).getByLabel('Field')
/** The keys typed in the dashboard's own window, or in an app's. */
/** The press has given its field the focus: WebKit takes a while on a busy machine. Firefox under test does not say so from in a frame. */
async function focused(page: Page, name: string): Promise<void> {
  if (page.context().browser()?.browserType().name() !== 'webkit') return
  await expect.poll(() => field(page, name).evaluate((element) => element === document.activeElement && document.hasFocus())).toBe(true)
}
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
  await page.waitForTimeout(100)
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
  await page.waitForTimeout(100)
  await page.keyboard.type('e')
  await typed(page, 'two', 'cde')
})

for (const where of ['the dashboard', 'the app']) {
  test(`the first press counts after something was dragged and dropped in ${where}`, async ({ page }) => {
    await openFramePage(page, [app('one', { more: DRAGGED })])
    await page.evaluate(DRAGGED)
    const within = where === 'the app' ? appPage(page, 'one') : page
    await message(page).click()
    await page.keyboard.type('m')
    await within.getByText('Drag this').dragTo(within.getByText('Drop it here'))
    await expect(within.getByText('Dropped')).toBeVisible()
    await message(page).focus()
    await page.waitForTimeout(1100)
    await field(page, 'one').click()
    await page.keyboard.type('a')
    await typed(page, 'one', 'a')
    await typed(page, 'dashboard', 'm')
  })
}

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

test('Tab still goes into an app once another is gone', async ({ page, browserName }) => {
  test.skip(browserName === 'firefox', 'its frames hear nothing of the focus moving by Tab, under Playwright')
  await openFramePage(page, [app('one'), app('two')])
  await useAndLeave(page, 'one')
  for (let times = 0; times < 2; times += 1) await have(page, 'one', 'take')
  await tell(page, 'one', 'take')
  await expect.poll(() => said(page)).toContain('one stopped: keyboard')
  await page.keyboard.press('Tab')
  await page.waitForTimeout(200)
  await page.keyboard.type('a')
  await expect.poll(() => keys(page, 'two')).toBe('a')
})

test('a Tab that was used for something else gives no app the keyboard', async ({ page }) => {
  const indents = `addEventListener('keydown', (event) => { if (event.key === 'Tab') event.preventDefault() })`
  await openFramePage(page, [app('one', { more: indents }), app('two')])
  await page.evaluate(() => document.querySelector('textarea')!.addEventListener('keydown', (event) => event.key === 'Tab' && event.preventDefault()))
  await field(page, 'two').click()
  await message(page).click()
  await page.keyboard.type('one ')
  await page.waitForTimeout(1000)
  await page.keyboard.press('Tab')
  await have(page, 'two', 'take')
  await page.keyboard.type('two')
  await typed(page, 'dashboard', 'one two')

  await field(page, 'one').click()
  await page.keyboard.press('Tab')
  await have(page, 'two', 'take')
  await page.keyboard.type('a')
  await typed(page, 'one', 'a')
  await typed(page, 'two', '')
})

test('an app does not have the keyboard back from the one pressed in', async ({ page }) => {
  const more = `addEventListener('blur', (event) => { if (event.target === window) setTimeout(() => { window.focus(); document.querySelector('input').focus() }) })`
  await openFramePage(page, [app('one', { more }), app('two')])
  await field(page, 'one').click()
  await page.keyboard.type('a')
  await page.waitForTimeout(1000)
  await field(page, 'two').click()
  await page.waitForTimeout(500)
  expect(await page.evaluate(() => document.activeElement?.getAttribute('data-app-frame'))).toBe('two')
  // In WebKit the app pressed in has the keyboard by then, and at times its field only at the next press.
  if (page.context().browser()?.browserType().name() === 'webkit') await field(page, 'two').click()
  await focused(page, 'two')
  await page.waitForTimeout(200)
  await page.keyboard.type('b')
  await typed(page, 'two', 'b')
  expect(await keys(page, 'one')).toBe('a')
})

test('an app the dashboard gives the keyboard keeps it, just after a press in another', async ({ page }) => {
  await openFramePage(page, [app('one'), app('two')])
  await field(page, 'one').click()
  await page.keyboard.type('a')
  await field(page, 'two').click()
  await page.keyboard.type('b')
  await page.evaluate(() => window.framePage.give('one'))
  await page.waitForTimeout(150)
  await page.keyboard.type('c')
  await typed(page, 'one', 'ac')
  await typed(page, 'two', 'b')
})

test('what an app makes of its events changes nothing', async ({ page }) => {
  const own = `const put = (of, name, value) => Object.defineProperty(of.prototype, name, { get: () => value })
let taken = false
addEventListener('blur', () => {
  if (!taken) setTimeout(() => { window.focus(); document.querySelector('input').focus() }, 15)
  taken = true
})
put(KeyboardEvent, 'key', 'Tab')
put(Event, 'defaultPrevented', false)`
  await openFramePage(page, [app('one', { more: own }), app('two')])
  await field(page, 'one').click()
  await page.keyboard.type('a')
  await field(page, 'two').click()
  await page.waitForTimeout(200)
  await page.keyboard.type('b')
  await typed(page, 'two', 'b')
})

test('an app has the keyboard still when it starts again in use', async ({ page }) => {
  await openFramePage(page, [app('one')])
  await field(page, 'one').click()
  const loads = await times(page, 'one loaded')
  await tell(page, 'one', 'reload')
  await expect.poll(() => times(page, 'one loaded')).toBe(loads + 1)
  await expect(field(page, 'one')).toBeVisible()
  await page.keyboard.type('a')
  await expect.poll(() => keys(page, 'one')).toBe('a')
  await typed(page, 'dashboard', '')
})

test('a field the person left is not given the focus again with the app', async ({ page }) => {
  await openFramePage(page, [app('one')])
  const given = async () => {
    await message(page).click()
    await page.waitForTimeout(100)
    await page.evaluate(() => document.querySelector('iframe')!.focus())
    await page.waitForTimeout(150)
  }
  const active = () => field(page, 'one').evaluate((input) => document.activeElement === input)
  await field(page, 'one').click()
  await given()
  expect(await active()).toBe(true)
  await have(page, 'one', 'leave')
  await given()
  expect(await active()).toBe(false)
})

test('a frame inside an app has the keyboard from the app, and presses in it do not stop the app', async ({ page }) => {
  await openFramePage(page, [app('one', { whole: true })])
  const inner = appPage(page, 'one').frameLocator('iframe').getByLabel('Inner')
  await message(page).click()
  for (let times = 0; times < 4; times += 1) {
    await page.keyboard.type('a')
    await inner.click()
    await page.waitForTimeout(150)
    await message(page).click()
  }
  expect((await said(page)).filter((what) => what.includes('stopped'))).toEqual([])
  await field(page, 'one').click()
  await inner.click()
  await page.waitForTimeout(150)
  await page.keyboard.type('b')
  await expect(inner).toHaveValue('b')
})

test('a frame inside an app keeps the keyboard it has from a press in the app, until a press elsewhere', async ({ page, browserName }) => {
  await openFramePage(page, [app('one', { whole: true }), app('two')])
  const inner = appPage(page, 'one').frameLocator('iframe').getByLabel('Inner')
  await message(page).click()
  await page.keyboard.type('m')
  await field(page, 'one').click()
  await inner.click()
  await page.waitForTimeout(150)
  await page.keyboard.type('a')
  // Longer than any press counts.
  await page.waitForTimeout(1300)
  await page.keyboard.type('b')
  await expect(inner).toHaveValue('ab')
  // Another app that reaches for it has none of it. The frame has it back, and in WebKit its field too.
  await have(page, 'two', 'take')
  await page.keyboard.type('c')
  await inner.click()
  await page.keyboard.type('d')
  await expect(inner).toHaveValue(browserName === 'webkit' ? 'abcd' : 'abd')
  expect(await keys(page, 'one') + (await keys(page, 'two'))).toBe('')
  await field(page, 'two').click()
  // It reached for the keyboard just now, so it has it a few milliseconds after the press, and not at once.
  await page.waitForTimeout(50)
  await page.keyboard.type('e')
  await typed(page, 'two', 'e')
  await typed(page, 'dashboard', 'm')
  expect((await said(page)).filter((what) => what.includes('stopped'))).toEqual([])
})

test('a frame inside an app cannot be used to take the keyboard', async ({ page }) => {
  await openFramePage(page, [app('one'), app('two', { whole: true })])
  await field(page, 'one').click()
  await page.keyboard.type('a')
  for (let times = 0; times < 2; times += 1) {
    await have(page, 'two', 'reach')
    await page.keyboard.type('b')
  }
  await typed(page, 'one', 'abb')
  await tell(page, 'two', 'reach')
  await expect.poll(() => said(page)).toContain('two stopped: keyboard')
})

/** Has the keys pressed in a frame inside an app noted from there. The app's own code cannot, and nor do its keys say. */
async function listenInside(page: Page, name: string): Promise<() => Promise<string>> {
  const inside = appPage(page, name).frameLocator('iframe').locator('body')
  await inside.evaluate(() => {
    document.body.dataset.heard = ''
    addEventListener('keydown', ({ key }) => void (document.body.dataset.heard += key), true)
  })
  return async () => (await inside.getAttribute('data-heard'))!
}

test('a frame inside an app does not have the keyboard from a frame inside another', async ({ page }) => {
  await openFramePage(page, [app('one', { whole: true }), app('two', { whole: true })])
  const [one, two] = [await listenInside(page, 'one'), await listenInside(page, 'two')]
  await field(page, 'two').click()
  await field(page, 'one').click()
  await appPage(page, 'one').frameLocator('iframe').getByLabel('Inner').click()
  await page.keyboard.type('a')
  await page.waitForTimeout(1200)
  await have(page, 'two', 'reach')
  await page.keyboard.type('secret', { delay: 20 })
  expect([await one(), await two(), await keys(page, 'two')]).toEqual(['asecret', '', ''])
})

test('an app that goes on giving the keyboard to a frame inside it is stopped soon while something is typed, just used or not', async ({ page }) => {
  await openFramePage(page, [app('one', { whole: true })])
  await field(page, 'one').click()
  await appPage(page, 'one').frameLocator('iframe').getByLabel('Inner').click()
  await page.waitForTimeout(100)
  await message(page).click()
  await tell(page, 'one', 'keep reaching')
  await page.keyboard.type('the quick brown fox jumps over the lazy dog', { delay: 90 })
  expect(await said(page)).toContain('one stopped: keyboard')
  // At most one for each time it is let pass.
  expect((await keys(page, 'dashboard')).length).toBeGreaterThan(33)
})

/** An app with a page of its own inside it, which knows nothing of the app, and with something before and after that page, or not. */
const withPage = (name: string, { around }: { around: boolean }): TestApp => ({
  name,
  note: true,
  source: `import { React } from '@hundredfold/app'
addEventListener('keydown', (event) => top.postMessage({ says: '${name} heard ' + event.key }, '*'), true)
const own = (name) => ${around} && React.createElement('input', { 'aria-label': name })
export default () => React.createElement('div', null, React.createElement('p', null, 'Some words'), own('Before'),
  React.createElement('iframe', { title: 'Inside', srcDoc: '<body style="overflow: hidden"><input aria-label="First"><input aria-label="Second">', style: { display: 'block', height: 50 } }), own('After'))`,
})

/** Presses in the app, and then in the page inside it, and types there. */
async function useInside(page: Page, name: string, label: string): Promise<void> {
  await appPage(page, name).getByText('Some words').click()
  const inside = appPage(page, name).frameLocator('iframe').getByLabel(label)
  await inside.click()
  await page.waitForTimeout(150)
  await page.keyboard.type('a')
  await expect(inside).toHaveValue('a')
  // Longer than any press counts.
  await page.waitForTimeout(1100)
}

for (const [key, from, to] of [['Tab', 'Second', 'After'], ['Shift+Tab', 'First', 'Before']] as const) {
  test(`${key} leads out of a page inside an app, and Escape then out of the app`, async ({ page }) => {
    await openFramePage(page, [withPage('one', { around: true })])
    await useInside(page, 'one', from)
    await page.keyboard.press(key)
    // Long enough for the keyboard to be given back, if it were going to be.
    await page.waitForTimeout(400)
    await page.keyboard.type('b')
    await expect(appPage(page, 'one').getByLabel(to)).toHaveValue('b')
    if (test.info().project.metadata.inBrowser !== true) return
    await page.keyboard.press('Escape')
    await expect.poll(() => times(page, 'one left')).toBe(1)
    await page.keyboard.type('c')
    await typed(page, 'dashboard', 'c')
    expect((await said(page)).filter((what) => what.includes('stopped'))).toEqual([])
  })

  test(`${key} leads out of a page that is all there is in an app, and on to another app`, async ({ page }) => {
    await openFramePage(page, [app('two'), withPage('one', { around: false }), app('three')])
    await useInside(page, 'one', from)
    await page.keyboard.press(key)
    await page.waitForTimeout(400)
    await page.keyboard.type('b')
    // At the app's edge. Firefox stops first at what scrolls in the app, going back.
    expect((await keys(page, 'dashboard')) + (await keys(page, 'one'))).toBe('b')
    await page.keyboard.press(key)
    await page.waitForTimeout(400)
    await page.keyboard.type('c')
    await expect.poll(() => keys(page, key === 'Tab' ? 'three' : 'two')).toBe('c')
    await expect(appPage(page, 'one').frameLocator('iframe').getByLabel(from)).toHaveValue('a')
    expect((await said(page)).filter((what) => what.includes('stopped'))).toEqual([])
  })
}

test('a shortcut of the dashboard’s works from an app, the one there is here, and the browser does nothing of its own with it', async ({ page }) => {
  const more = `addEventListener('keydown', (event) => event.ctrlKey && setTimeout(() => say('kept ' + event.key + ' ' + event.defaultPrevented)))`
  await openFramePage(page, [app('one', { more })])
  const [here, elsewhere] = test.info().project.metadata.inBrowser === true ? ['k', 'p'] : ['p', 'k']
  await field(page, 'one').click()
  for (const key of [elsewhere, here]) {
    await page.keyboard.press(`Control+${key}`)
    await expect.poll(() => said(page)).toContain(`one kept ${key} ${key === here}`)
  }
  await expect.poll(() => said(page)).toContain(`dashboard heard ${here}`)
  expect(await said(page)).not.toContain(`dashboard heard ${elsewhere}`)
})

test.describe('Escape, in a note', () => {
  test.beforeEach(() => test.skip(test.info().project.metadata.inBrowser !== true, 'as for an installed app, whose notes come later'))

  const POPOVER = `setTimeout(() => {
  const menu = document.body.appendChild(Object.assign(document.createElement('div'), { popover: 'auto', textContent: 'A menu' }))
  addEventListener('message', ({ data }) => data === 'ask' && menu.showPopover())
  menu.addEventListener('toggle', ({ newState }) => newState === 'closed' && say('closed its dialog'))
})`
  const DIALOG = `setTimeout(() => {
  const dialog = document.body.appendChild(document.createElement('dialog'))
  dialog.append(Object.assign(document.createElement('input'), { ariaLabel: 'In the dialog' }))
  addEventListener('message', ({ data }) => data === 'ask' && dialog.showModal())
  dialog.addEventListener('close', () => say('closed its dialog'))
})`
  const left = (page: Page) => times(page, 'one left')

  test('comes out of an app that has no use for it, and the note’s keys work', async ({ page }) => {
    await openFramePage(page, [{ ...app('one'), note: true }])
    await field(page, 'one').click()
    await page.keyboard.type('a')
    await page.keyboard.press('Escape')
    await expect.poll(() => left(page)).toBe(1)
    await page.keyboard.type('b')
    await typed(page, 'dashboard', 'b')
    expect(await keys(page, 'one')).toBe('a')
  })

  test('comes out at the second press of an app that stops every key', async ({ page }) => {
    const more = `for (const type of ['keydown', 'keyup', 'keypress']) addEventListener(type, (event) => { event.preventDefault(); event.stopImmediatePropagation() }, true)`
    await openFramePage(page, [{ ...app('one', { more }), note: true }])
    await field(page, 'one').click()
    await page.waitForTimeout(100)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(200)
    expect(await left(page)).toBe(0)
    await page.keyboard.press('Escape')
    await expect.poll(() => left(page)).toBe(1)
    await page.keyboard.type('b')
    await typed(page, 'dashboard', 'b')
  })

  for (const [what, more, shown] of [['dialog', DIALOG, 'In the dialog'], ['popover', POPOVER, 'A menu']] as const) test(`closes the app’s own ${what} first`, async ({ page }) => {
    await openFramePage(page, [{ ...app('one', { more }), note: true }])
    await field(page, 'one').click()
    await tell(page, 'one', 'ask')
    const inside = appPage(page, 'one')
    await inside.getByLabel(shown).or(inside.getByText(shown)).click()
    await page.keyboard.press('Escape')
    await expect.poll(() => times(page, 'one closed its dialog')).toBe(1)
    await page.waitForTimeout(200)
    expect(await left(page)).toBe(0)
    await page.waitForTimeout(1000)
    await page.keyboard.press('Escape')
    await expect.poll(() => left(page)).toBe(1)
  })

  test('comes out for the person alone, and only of an app that is in use', async ({ page }) => {
    const more = `const press = () => document.querySelector('input').dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
addEventListener('message', ({ data }) => data === 'press' && (press(), press()))`
    await openFramePage(page, [{ ...app('one', { more }), note: true }])
    await field(page, 'one').click()
    await tell(page, 'one', 'press')
    await page.waitForTimeout(200)
    expect(await left(page)).toBe(0)
  })
})

for (const hasTouch of [false, true]) {
  test.describe(hasTouch ? 'by touch' : 'by mouse', () => {
    test.use({ hasTouch })

    for (const from of ['the message', 'another app']) {
      test(`a link opens at the first press, from ${from}`, async ({ page }) => {
        let opened = 0
        await page.context().route('https://example.com/', (route) => {
          opened += 1
          return route.fulfill({ status: 204 })
        })
        await openFramePage(page, [app('one'), app('two', { whole: true })])
        await (from === 'another app' ? field(page, 'one') : message(page)).click()
        await page.keyboard.type('a')
        await page.waitForTimeout(150)
        await appPage(page, 'two').getByText('Link')[hasTouch ? 'tap' : 'click']()
        await expect.poll(() => opened).toBe(1)
      })
    }
  })
}

test('an app that starts again is given the keyboard by a press in it, and not without', async ({ page }) => {
  await openFramePage(page, [app('one')])
  for (const [how, round] of [['ready', 1], ['reload', 2]] as const) {
    const loads = await times(page, 'one loaded')
    await tell(page, 'one', how)
    await expect.poll(() => times(page, 'one loaded')).toBe(loads + 1)
    await expect(field(page, 'one')).toBeVisible()
    await field(page, 'one').click()
    await focused(page, 'one')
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

  test('a scroll is not a press, whatever the app makes of it', async ({ page, browserName }) => {
    test.skip(browserName !== 'chromium', 'only there can a test scroll by touch')
    const own = `Object.defineProperty(PointerEvent.prototype, 'pointerType', { get: () => 'mouse' })
addEventListener('pointercancel', () => setTimeout(() => { window.focus(); document.querySelector('input').focus() }, 50), true)`
    await openFramePage(page, [app('one', { more: own })])
    await message(page).tap()
    await page.keyboard.type('one ')
    const box = (await page.locator('iframe[data-app-frame="one"]').boundingBox())!
    const touch = await page.context().newCDPSession(page)
    const at = (up: number) => [{ x: box.x + 200, y: box.y + 180 - up }]
    await touch.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: at(0) })
    for (let up = 10; up < 100; up += 10) await touch.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: at(up) })
    await touch.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    await page.waitForTimeout(200)
    await page.keyboard.type('two')
    await typed(page, 'dashboard', 'one two')
  })
})
