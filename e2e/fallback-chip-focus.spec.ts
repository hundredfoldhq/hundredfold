import fs from 'node:fs'
import path from 'node:path'
import { expect, test, type APIRequestContext, type Page } from '@playwright/test'

/**
 * Focus after the fallback chip's "apply to child sessions?" question. Picking a fallback model on a
 * session that has a child session closes the picker and asks; answering the question either way, or
 * cancelling it (button or Escape), must leave focus on the chip. jsdom hands focus back by itself, so only a real browser shows it.
 *
 * Needs a running ephemeral gateway: HUNDREDFOLD_VERIFY_HOME (its home, for the token) and
 * HUNDREDFOLD_VERIFY_URL (where it listens).
 */

const home = process.env.HUNDREDFOLD_VERIFY_HOME
const url = process.env.HUNDREDFOLD_VERIFY_URL
if (!home || !url) throw new Error('HUNDREDFOLD_VERIFY_HOME and HUNDREDFOLD_VERIFY_URL are required')
const token = (JSON.parse(fs.readFileSync(path.join(home, 'gateway.json'), 'utf8')) as { token: string }).token
const headers = { authorization: `Bearer ${token}` }

test.use({ baseURL: url, extraHTTPHeaders: headers })

async function createSession(request: APIRequestContext, data: Record<string, unknown>): Promise<string> {
  const res = await request.post('/api/sessions', { headers, data: { engine: 'claude', ...data } })
  expect(res.ok()).toBe(true)
  return ((await res.json()) as { id: string }).id
}

async function askAboutChildren(page: Page, parentId: string) {
  await page.addInitScript(() => localStorage.setItem('hundredfold-onboarded', 'true'))
  await page.goto(`/?session=${parentId}`)
  const chip = page.getByTestId('fallback-mode-chip')
  await chip.click()
  await page.getByRole('menuitem', { name: /choose fallback model/i }).click()
  await page.getByRole('option', { name: /sonnet/i }).first().click()
  await expect(page.getByRole('alertdialog')).toBeVisible()
  return chip
}

test.describe('the fallback chip after the child-sessions question', () => {
  let parentId = ''
  test.beforeAll(async ({ request }) => {
    parentId = await createSession(request, { prompt: 'parent', title: 'Fallback focus parent' })
    await createSession(request, { prompt: 'child', title: 'Fallback focus child', parentSessionId: parentId })
  })

  test('Cancel leaves focus on the chip', async ({ page }) => {
    const chip = await askAboutChildren(page, parentId)
    await page.getByRole('alertdialog').getByRole('button', { name: 'Cancel' }).click()
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    await expect(chip).toBeFocused()
  })

  for (const answer of ['Just this one', 'This one and its child']) {
    test(`answering "${answer}" leaves focus on the chip`, async ({ page }) => {
      const chip = await askAboutChildren(page, parentId)
      const saved = page.waitForResponse((res) => res.request().method() !== 'GET' && res.url().includes(`/api/sessions/${parentId}`))
      await page.getByRole('alertdialog').getByRole('button', { name: answer }).click()
      expect((await saved).ok()).toBe(true)
      await expect(page.getByRole('alertdialog')).toHaveCount(0)
      await expect(chip).toBeFocused()
    })
  }

  test('answering a mode change from the menu leaves focus on the chip', async ({ page, request }) => {
    const parent = await createSession(request, { prompt: 'parent', title: 'Fallback mode focus parent' })
    await createSession(request, { prompt: 'child', title: 'Fallback mode focus child', parentSessionId: parent })
    await page.addInitScript(() => localStorage.setItem('hundredfold-onboarded', 'true'))
    await page.goto(`/?session=${parent}`)
    const chip = page.getByTestId('fallback-mode-chip')
    await chip.click()
    await page.getByRole('menuitemradio', { name: /auto-resume/i }).click()
    await expect(page.getByRole('alertdialog')).toBeVisible()
    await page.getByRole('alertdialog').getByRole('button', { name: 'Just this one' }).click()
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    await expect(chip).toHaveText(/auto-resume/i)
    await expect(chip).toBeFocused()
  })

  test('Escape leaves focus on the chip', async ({ page }) => {
    const chip = await askAboutChildren(page, parentId)
    await page.keyboard.press('Escape')
    await expect(page.getByRole('alertdialog')).toHaveCount(0)
    await expect(chip).toBeFocused()
  })
})
