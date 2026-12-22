// The headline shot: a spoken conversation with Chef on the left, and on the right the person's own Meal prep app changing
// because of it. The words travel the whole way: microphone, voice detection, the gateway's voice mode, an engine turn,
// the `hundredfold app` command it runs, the app's shared data, the open page. Only the speech and the model are stand-ins.
//
//   node headline.mjs <home> <base-url> <out-dir> <light|dark> <desktop|compact>
import fs from 'node:fs'
import path from 'node:path'
import { expect } from '@playwright/test'
import { CHICKEN_IN, DINNER_REPLY, DINNER_SPOKEN } from './company.mjs'
import { factsOf, launch, openPage, panes, photograph } from './browser.mjs'
import { record } from './clip.mjs'
import { microphoneWav } from './stand-in-speech.mjs'

const [home, baseUrl, out, theme, size] = process.argv.slice(2)
const { kitchenChat } = factsOf(home)
const called = (moment = '') => `headline${moment}${size === 'compact' ? '-compact' : ''}-${theme}`
const recording = path.join(String(process.env.DEMO_ROOT), 'microphone.wav')
fs.writeFileSync(recording, microphoneWav({ before: 0.9, speaking: 2.8, after: 30 }))

/** Scrolls the chat to its newest message, as folding or unfolding work above it can leave it short, and puts the pointer away. */
async function endOfChat(page) {
  await page.mouse.move(400, 300)
  await page.mouse.wheel(0, 5_000)
  await page.mouse.move(page.viewportSize()?.width ?? 0, 0)
}

// Filmed at every pixel, which without a real GPU is quicker when Chromium does not imitate one.
const browser = await launch(['--force-device-scale-factor=2', '--disable-gpu', '--disable-software-rasterizer', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${recording}%noloop`])
try {
  const opened = await openPage(browser, {
    home, baseUrl, theme, size, motion: 'no-preference',
    storage: { ...panes([[kitchenChat], ['apps:meal-prep']]), 'hundredfold-chat-list-open': 'false', 'hundredfold-chat-inspector': JSON.stringify({ [kitchenChat]: false }) },
  })
  const { page } = opened
  await page.goto(`${baseUrl}/?session=${kitchenChat}`)
  const app = page.locator('[data-app-view="meal-prep"]')
  await app.getByText('Roast chicken').waitFor()
  await page.locator('[data-voice-control]').waitFor()
  await page.waitForFunction((from) => Date.now() >= from, Date.parse(CHICKEN_IN), { timeout: 60_000 })
  await page.waitForTimeout(1_000)
  await endOfChat(page)
  await page.waitForTimeout(500)
  await photograph(opened, { home, out, name: called('-before') })

  // One clip for each theme is enough, at the size that is still legible on a small part of a page.
  const clip = size === 'compact' ? await record(page) : null
  await page.waitForTimeout(400)
  await page.locator('[data-voice-control]').click()
  // What the person is saying, as it is heard.
  await page.locator('[data-voice-status="hearing"]', { hasText: DINNER_SPOKEN }).waitFor({ timeout: 20_000 })
  await photograph(opened, { home, out, name: called('-hearing') })
  await app.getByText('running', { exact: true }).waitFor({ timeout: 20_000 })
  await page.getByText(DINNER_REPLY).waitFor({ timeout: 20_000 })
  await page.locator('[data-voice-control][data-state="speaking"]').waitFor({ timeout: 10_000 })
  await app.getByText('18:20', { exact: true }).waitFor()
  // The work of a turn just watched stays unfolded; fold it, as the ones above it are.
  await page.getByRole('button', { name: /^Worked for/ }).last().click()
  await endOfChat(page)
  await page.waitForTimeout(500)
  await expect(page.getByText(DINNER_REPLY)).toBeInViewport({ ratio: 1, timeout: 1_000 })
  await photograph(opened, { home, out, name: called() })
  if (clip) {
    // It ends on the changed app, held long enough to read before it starts again.
    await page.waitForTimeout(1_500)
    await clip.save(path.join(out, `${called()}.webm`))
  }
} finally {
  await browser.close()
}
