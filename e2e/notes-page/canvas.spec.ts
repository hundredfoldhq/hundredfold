// The canvas of a note, on a real gateway. Every word is made up.
import { expect, test, type Page } from '@playwright/test'
import { intoNotes, open, sidebar } from '../notes-tabs/notes-app'

const SHOTS = process.env.HUNDREDFOLD_VERIFY_SHOTS
const tabOf = (page: Page) => page.locator('[data-note-tab]').filter({ visible: true })
const bar = (page: Page) => tabOf(page).getByRole('toolbar', { name: 'Canvas tools' })
const over = (page: Page) => page.locator('editor-toolbar').filter({ visible: true })

async function shot(page: Page, name: string) {
  if (SHOTS) await page.screenshot({ path: `${SHOTS}/${name}.png` })
}

async function drag(page: Page, from: [number, number], to: [number, number]) {
  await page.mouse.move(...from)
  await page.mouse.down()
  await page.mouse.move(...to, { steps: 8 })
  await page.mouse.up()
}

for (const theme of ['dark', 'light']) {
  test(`the canvas bar and the bar over a selection, ${theme}`, async ({ browser }) => {
    test.setTimeout(240_000)
    const first = await open(browser, { person: true })
    const page = first.page
    await first.context.addInitScript((name) => localStorage.setItem('hundredfold-theme', name), theme)
    await page.reload({ waitUntil: 'networkidle' })
    await intoNotes(page)
    await sidebar(page).getByRole('button', { name: 'New note' }).click()
    await expect(tabOf(page)).toHaveAttribute('data-note-ready', 'true', { timeout: 30_000 })
    await tabOf(page).getByRole('textbox', { name: 'Title' }).click()
    await page.keyboard.type('Garden plan')
    await page.keyboard.press('Enter')
    await page.keyboard.type('Beds along the south wall.')
    await tabOf(page).getByRole('button', { name: 'Show as canvas' }).click()
    await expect(bar(page)).toBeVisible()
    await expect(bar(page).getByRole('button', { name: 'Undo' })).toBeVisible()

    const place = async () => (await bar(page).boundingBox())!
    const still = await place()
    await bar(page).getByRole('button', { name: 'Shape' }).click()
    await expect(page.getByRole('button', { name: 'Ellipse' })).toBeVisible()
    expect(await place()).toEqual(still)
    await shot(page, `menu-shape-${theme}`)
    await page.getByRole('dialog').getByRole('button', { name: 'Blue' }).click()
    await page.keyboard.press('Escape')
    await expect(page.getByRole('button', { name: 'Ellipse' })).toHaveCount(0)
    await page.mouse.move(420, 520)
    await shot(page, `preview-${theme}`)
    await drag(page, [420, 520], [600, 620])
    await expect(bar(page).getByRole('button', { name: 'Undo' })).toBeEnabled()
    await bar(page).getByRole('button', { name: 'Arrow' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Yellow' }).click()
    await page.keyboard.press('Escape')
    await drag(page, [660, 560], [860, 520])
    await bar(page).getByRole('button', { name: 'Pen' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Green' }).click()
    await page.keyboard.press('Escape')
    await drag(page, [900, 600], [1000, 540])
    await bar(page).getByRole('button', { name: 'Card', exact: true }).click()
    await bar(page).getByRole('button', { name: 'Select' }).click()
    await page.mouse.dblclick(900, 330)
    // The card takes the keys once it is drawn.
    await page.waitForTimeout(500)
    await page.keyboard.type('Seeds to order.')
    await page.keyboard.press('Escape')
    await page.mouse.click(1200, 700)
    await shot(page, `things-${theme}`)

    const listed = async (name: string) => {
      await expect(over(page).first()).toBeVisible()
      await page.waitForTimeout(600)
      await shot(page, `selected-${name}-${theme}`)
      console.log(name, JSON.stringify(await over(page).first().evaluate((el) => [...el.querySelectorAll('editor-icon-button, editor-menu-button')]
        .map((one) => one.getAttribute('aria-label') ?? (one as HTMLElement & { tooltip?: unknown }).tooltip?.toString() ?? one.textContent?.trim()))))
    }
    await page.mouse.click(420, 570)
    await listed('shape')
    await over(page).getByRole('button', { name: 'More' }).click()
    await shot(page, `selected-more-${theme}`)
    console.log('more', JSON.stringify(await page.locator('editor-menu-action').allInnerTexts()))
    await page.keyboard.press('Escape')
    await page.mouse.click(1200, 700)
    await page.mouse.click(760, 536)
    await listed('arrow')
    await page.mouse.click(1200, 700)
    await page.mouse.click(900, 330)
    await listed('card')
    await page.mouse.click(1200, 700)
    await bar(page).getByRole('button', { name: 'Frame' }).click()
    await drag(page, [380, 470], [640, 660])
    await listed('frame')
    await first.context.close()
  })
}
