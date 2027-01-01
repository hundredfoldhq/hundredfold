/** What is clicked and typed while the editor is not there yet, or is being put back, is never lost. */
import { NOTE_CLOSE } from '@hundredfold/gateway-events'
import { expect, test, type Browser, type Page } from '@playwright/test'
import { ID, open, standIn } from './notes-page'

const note = (page: Page) => page.locator(`[data-note-tab="${ID}"]`)

/** Holds the editor's own code back until `let` is called. */
async function holdEditor(page: Page): Promise<() => void> {
  let release!: () => void
  const held = new Promise<void>((resolve) => { release = resolve })
  await page.route(/\/assets\/mount-[^/]*\.js$/, async (route) => {
    await held
    await route.fallback()
  })
  return release
}

test('a click and words typed while the editor loads go where the click was', async ({ browser }) => {
  const { context, page, errors } = await open(browser)
  const release = await holdEditor(page)
  const theme = process.env.HUNDREDFOLD_VERIFY_THEME ?? 'dark'
  await context.addInitScript((theme) => localStorage.setItem('hundredfold-theme', theme), theme)
  const gateway = await standIn(page)
  await page.goto(`/notes/people/${ID}`)
  await note(page).getByText('Beans go by the south wall.').click()
  await page.keyboard.press('End')
  await expect(note(page).getByText('Getting ready to edit')).toBeVisible()
  await page.keyboard.type(' Early words')
  await expect(page.locator('[data-note-waiting]')).toContainText('Early words')
  const shots = process.env.HUNDREDFOLD_VERIFY_SHOTS
  if (shots) await page.screenshot({ path: `${shots}/loading-${process.env.HUNDREDFOLD_VERIFY_THEME ?? 'dark'}-1440.png` })
  release()
  await expect(note(page)).toHaveAttribute('data-note-ready', 'true')
  await expect(page.locator('[data-note-waiting]')).toHaveCount(0)
  await page.keyboard.type(', then more.')
  await expect.poll(() => JSON.stringify(gateway.live.doc.getMap('blocks').toJSON())).toContain('Early words, then more.')
  expect(errors).toEqual([])
  await context.close()
})

test('words typed while the note is loaded afresh are in it or offered, every one', async ({ browser }) => {
  const { context, page } = await open(browser)
  const gateway = await standIn(page)
  await page.goto(`/notes/people/${ID}`, { waitUntil: 'networkidle' })
  await expect(note(page)).toHaveAttribute('data-note-ready', 'true')
  await note(page).getByText('Ask about the water butt.').click()
  await page.keyboard.press('End')
  gateway.live.refuses = { type: 'refused', why: 'large' }
  await page.keyboard.type(' Q')
  gateway.live.refuses = undefined
  await page.keyboard.type('uince jelly', { delay: 20 })
  await expect(note(page)).toHaveAttribute('data-note-ready', 'true')
  await expect(page.locator('[data-note-waiting]')).toHaveCount(0)
  // Where the one ends and the other begins depends on when the refusal landed. Together they are what was typed.
  const everywhere = async () => {
    const offered = (await page.locator('[data-note-offers] li span').allInnerTexts()).join('')
    const noted = /water butt\.([^"]*)/.exec(JSON.stringify(gateway.live.doc.getMap('blocks').toJSON()))?.[1] ?? ''
    return `${offered}${noted}`.replace(/\s/g, '')
  }
  await expect.poll(everywhere).toBe('Quincejelly')
  await context.close()
})

/** The editor held back, a click in the words, and the note's own text there to type into. */
async function waiting(browser: Browser, role: 'owner' | 'viewer' = 'owner') {
  const { context, page, errors } = await open(browser)
  const release = await holdEditor(page)
  const gateway = await standIn(page, { role })
  await page.goto(`/notes/people/${ID}`)
  await note(page).getByText('Beans go by the south wall.').click()
  const words = () => JSON.stringify(gateway.live.doc.getMap('blocks').toJSON())
  const ready = async () => {
    release()
    await expect(note(page)).toHaveAttribute('data-note-ready', 'true')
  }
  return { context, page, errors, gateway, words, ready }
}

test('keys of every kind while loading lose nothing', async ({ browser }) => {
  const { context, page, errors, words, ready } = await waiting(browser)
  await page.keyboard.type('one')
  await page.keyboard.press('Enter')
  await page.keyboard.type('twox')
  await page.keyboard.press('Backspace')
  await page.keyboard.press('Tab')
  await page.keyboard.type(' three')
  await page.keyboard.press('ControlOrMeta+a')
  await page.keyboard.press('End')
  await page.keyboard.press('ArrowRight')
  const field = page.locator('textarea[aria-label="Type while the note gets ready"]')
  await page.evaluate(() => document.execCommand('insertText', false, ' pasted'))
  expect(await field.inputValue()).toContain('two three pasted')
  await page.keyboard.press('ControlOrMeta+z')
  // Undo is the field's own here. Whatever it then holds is what goes in.
  const held = await field.inputValue()
  expect(held).toContain('two three')
  await ready()
  for (const line of held.split('\n')) await expect.poll(words).toContain(line)
  expect(errors).toEqual([])
  await context.close()
})

test('what is held goes to its note, and nothing typed elsewhere follows it there', async ({ browser }) => {
  const { context, page, words, ready } = await waiting(browser)
  await page.keyboard.type(' Held.')
  await page.evaluate(() => {
    const elsewhere = document.createElement('input')
    elsewhere.id = 'elsewhere'
    elsewhere.style.cssText = 'position:fixed;top:0;left:0;z-index:99999'
    document.body.append(elsewhere)
    elsewhere.focus()
  })
  await page.keyboard.type('For the chat')
  await ready()
  await expect.poll(words).toContain('Held.')
  await page.keyboard.type(', and more')
  await expect(page.locator('#elsewhere')).toHaveValue('For the chat, and more')
  await page.waitForTimeout(500)
  expect(words()).not.toContain('chat')
  await context.close()
})

test('a word still being composed when the editor is ready goes in whole', async ({ browser, browserName }) => {
  test.skip(browserName !== 'chromium', 'composing is driven over the Chrome protocol')
  const { context, page, words, ready } = await waiting(browser)
  const session = await context.newCDPSession(page)
  await session.send('Input.imeSetComposition', { text: 'halfway', selectionStart: 7, selectionEnd: 7 })
  await ready()
  await expect.poll(words).toContain('halfway')
  expect(words().split('halfway')).toHaveLength(2)
  await context.close()
})

for (const [how, end] of [['turns out to be read only', 'read'], ['turns out to be closed', 'closed']] as const) {
  test(`what is held is offered when the note ${how}`, async ({ browser }) => {
    const { context, page, gateway } = await waiting(browser)
    await page.keyboard.type('Keep me')
    if (end === 'read') {
      gateway.live.edit = false
      gateway.live.notice({ type: 'access', edit: false })
    } else {
      gateway.refuse = NOTE_CLOSE.closed
      gateway.live.end(NOTE_CLOSE.closed)
    }
    gateway.run()
    await expect(page.locator('[data-note-offers]')).toContainText('Keep me')
    await context.close()
  })
}

const title = (page: Page) => page.getByRole('textbox', { name: 'Title' })

test('a title clicked before the editor is ready takes what is typed, and holds the page until it has', async ({ browser }) => {
  const { context, page, words, ready } = await waiting(browser)
  await title(page).click()
  await page.keyboard.press('End')
  await page.keyboard.type(' for spring')
  await expect(page.locator('[data-note-waiting]')).toContainText('for spring')
  const warned = await page.evaluate(() => {
    const leaving = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(leaving)
    return leaving.defaultPrevented
  })
  expect(warned).toBe(true)
  await ready()
  await expect.poll(words).toContain('"prop:title":"Garden plan for spring"')
  await page.keyboard.type('!')
  await expect(title(page)).toHaveValue('Garden plan for spring!')
  await context.close()
})

test('what follows Enter in a title held for the editor goes into the words', async ({ browser }) => {
  const { context, page, words, ready } = await waiting(browser)
  await title(page).click()
  await page.keyboard.press('End')
  await page.keyboard.type(' zz')
  await page.keyboard.press('Enter')
  await page.keyboard.type('body words')
  await ready()
  await expect.poll(words).toContain('"prop:title":"Garden plan zz"')
  await expect.poll(words).toContain('body words')
  await page.keyboard.type('!')
  await expect.poll(words).toContain('body words!')
  await expect(title(page)).toHaveValue('Garden plan zz')
  await context.close()
})

test('what is typed in the title while the note is loaded afresh stays in the title', async ({ browser }) => {
  const { context, page } = await open(browser)
  const gateway = await standIn(page)
  await page.goto(`/notes/people/${ID}`, { waitUntil: 'networkidle' })
  await expect(note(page)).toHaveAttribute('data-note-ready', 'true')
  await note(page).getByText('Ask about the water butt.').click()
  await title(page).click()
  await page.keyboard.press('End')
  gateway.live.refuses = { type: 'refused', why: 'large' }
  await page.keyboard.type(' A')
  gateway.live.refuses = undefined
  await page.keyboard.type('fter', { delay: 20 })
  await expect(page.locator('[data-note-offers]')).toContainText('A')
  await page.waitForTimeout(1500)
  await page.keyboard.type(' all')
  const titleNow = () => {
    const blocks = Object.values(gateway.live.doc.getMap('blocks').toJSON() as Record<string, Record<string, unknown>>)
    return String(blocks.find((block) => block['sys:flavour'] === 'affine:page')!['prop:title'])
  }
  await expect.poll(titleNow).toContain(' all')
  expect(JSON.stringify(gateway.live.doc.getMap('blocks').toJSON())).toContain('"prop:text":"Ask about the water butt."')
  await context.close()
})
