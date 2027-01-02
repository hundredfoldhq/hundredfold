// The words that stand straight on a note's canvas can be read, in light and in dark. Every word is made up.
import { expect, test, type Page } from '@playwright/test'
import { intoNotes, newOwnNote, open } from '../notes-tabs/notes-app'

const SHOTS = process.env.HUNDREDFOLD_VERIFY_SHOTS
const tabOf = (page: Page) => page.locator('[data-note-tab]').filter({ visible: true })
const bar = (page: Page) => tabOf(page).getByRole('toolbar', { name: 'Canvas tools' })
const over = (page: Page) => page.locator('editor-toolbar').filter({ visible: true })
const typing = (page: Page) => expect.poll(() => page.evaluate(() => (document.activeElement as HTMLElement | null)?.isContentEditable)).toBe(true)

async function drag(page: Page, from: [number, number], to: [number, number]) {
  await page.mouse.move(...from)
  await page.mouse.down()
  await page.mouse.move(...to, { steps: 8 })
  await page.mouse.up()
}

/** The contrast of each kind of words on the canvas with what they stand on, as the page has their colours. */
async function contrasts(page: Page) {
  // A frame's title stands on a chip of its own, drawn in a shadow root.
  const chip = await tabOf(page).locator('affine-frame-title').first().evaluate((title) => {
    const { color, backgroundColor } = getComputedStyle(title)
    return { color, backgroundColor }
  })
  return page.evaluate((title) => {
  const root = document.querySelector('[data-note-tab] affine-edgeless-root')!
  const { gfx } = root as unknown as { gfx: { gfxElements: { type?: string; color?: unknown; text?: unknown; labelStyle?: { color: unknown } }[] } }
  const dark = document.documentElement.dataset.theme === 'dark'
  const paint = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
  /** Any colour the browser knows, as red, green and blue, laid over what is given. */
  const rgb = (colour: string, under = '#ffffff') => {
    paint.clearRect(0, 0, 1, 1)
    for (const fill of [under, colour]) {
      paint.fillStyle = fill
      paint.fillRect(0, 0, 1, 1)
    }
    return [...paint.getImageData(0, 0, 1, 1).data].slice(0, 3)
  }
  const light = (colour: number[]) => colour.map((part) => part / 255).map((part) => (part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4))
    .reduce((sum, part, index) => sum + part * [0.2126, 0.7152, 0.0722][index]!, 0)
  const contrast = (one: number[], two: number[]) => {
    const [high, low] = [light(one), light(two)].sort((a, b) => b - a) as [number, number]
    return (high + 0.05) / (low + 0.05)
  }
  const ground = getComputedStyle(root.closest('.human-note')!.querySelector('.edgeless-background')!).backgroundColor
  const named = (colour: unknown): string => {
    const value = typeof colour === 'string' ? colour : (colour as Record<string, string>)[dark ? 'dark' : 'light'] ?? (colour as Record<string, string>).normal!
    return value.startsWith('--') ? getComputedStyle(root).getPropertyValue(value).trim() : value
  }
  const ratio = (colour: string, under: number[]) => {
    const hex = `#${under.map((part) => part.toString(16).padStart(2, '0')).join('')}`
    return Math.round(contrast(rgb(colour, hex), under) * 100) / 100
  }
  const on = (colour: unknown) => ratio(named(colour), rgb(ground))
  return {
    shape: gfx.gfxElements.filter((one) => one.type === 'shape' && one.text).map((one) => on(one.color)),
    arrow: gfx.gfxElements.filter((one) => one.type === 'connector' && one.text).map((one) => on(one.labelStyle!.color)),
    frame: [ratio(title.color, rgb(title.backgroundColor, ground))],
  }
  }, chip)
}

for (const theme of ['dark', 'light']) {
  test(`words on the canvas can be read, ${theme}`, async ({ browser }) => {
    test.setTimeout(240_000)
    const first = await open(browser, { person: true })
    const page = first.page
    await first.context.addInitScript((name) => localStorage.setItem('hundredfold-theme', name), theme)
    await page.reload({ waitUntil: 'networkidle' })
    await intoNotes(page)
    await newOwnNote(page)
    await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
    await tabOf(page).getByRole('button', { name: 'Show as canvas' }).click()
    await expect(bar(page)).toBeVisible()
    await page.waitForTimeout(1500)
    const tool = async (name: 'Shape' | 'Arrow' | 'Frame' | 'Select') => {
      await bar(page).getByRole('button', { name, exact: true }).click()
      if (name !== 'Select') await page.keyboard.press('Escape')
    }
    const select = async (at: [number, number]) => {
      await tool('Select')
      await page.mouse.click(1000, 800)
      await page.mouse.click(...at)
    }
    const words = async (at: [number, number], text: string) => {
      await select(at)
      await over(page).getByRole('button', { name: 'Add text' }).click()
      await typing(page)
      await page.keyboard.type(text)
      await page.keyboard.press('Escape')
      await page.mouse.click(1000, 800)
    }
    await tool('Frame')
    await drag(page, [380, 220], [690, 480])
    await tool('Shape')
    await drag(page, [430, 300], [630, 420])
    await tool('Arrow')
    await drag(page, [760, 620], [1040, 620])
    await words([430, 360], 'Seed trays')
    await words([900, 620], 'then water')

    const read = await contrasts(page)
    expect([read.shape.length, read.arrow.length, read.frame.length]).toEqual([1, 1, 1])
    for (const [what, [ratio]] of Object.entries(read)) expect(ratio, what).toBeGreaterThanOrEqual(4.5)
    if (SHOTS) await page.screenshot({ path: `${SHOTS}/canvas-words-${theme}.png` })

    // Every ink that can be picked for the words, over a shape and over an arrow.
    for (const [what, at] of [['shape', [430, 360]], ['arrow', [800, 620]]] as const) {
      await select([at[0], at[1]])
      if (SHOTS) {
        // Once the bar has faded in.
        await page.waitForTimeout(800)
        await page.screenshot({ path: `${SHOTS}/canvas-words-${what}-bar-${theme}.png` })
      }
      for (const ink of ['Grey', 'Blue', 'Green', 'Yellow', 'Red']) {
        await over(page).getByRole('group', { name: 'Text colour' }).getByRole('button', { name: ink }).click()
        expect((await contrasts(page))[what][0], `${ink} on ${what}`).toBeGreaterThanOrEqual(4.5)
      }
    }
    await first.context.close()
  })
}
