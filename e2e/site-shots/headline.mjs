// The headline shot: a spoken conversation with Chef on the left, and on the right the person's own Meal prep app changing
// because of it. The words travel the whole way: microphone, voice detection, the gateway's voice mode, an engine turn,
// the `hundredfold app` command it runs, the app's shared data, the open page. Only the speech and the model are stand-ins.
//
//   node headline.mjs <home> <base-url> <out-dir> <light|dark>
import fs from 'node:fs'
import path from 'node:path'
import { DINNER_REPLY, DINNER_SPOKEN, DINNER_TIME } from './company.mjs'
import { factsOf, launch, openPage, panes, photograph } from './browser.mjs'
import { record } from './clip.mjs'
import { microphoneWav } from './stand-in-speech.mjs'

const [home, baseUrl, out, theme] = process.argv.slice(2)
const { kitchenChat } = factsOf(home)
const recording = path.join(String(process.env.DEMO_ROOT), 'microphone.wav')
fs.writeFileSync(recording, microphoneWav({ before: 0.9, speaking: 1.8, after: 30 }))

const browser = await launch(['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${recording}%noloop`])
try {
  const opened = await openPage(browser, {
    home, baseUrl, theme, motion: 'no-preference',
    storage: { ...panes([[kitchenChat], ['apps:meal-prep']]), 'hundredfold-chat-list-open': 'false', 'hundredfold-chat-inspector': JSON.stringify({ [kitchenChat]: false }) },
  })
  const { page } = opened
  await page.goto(`${baseUrl}/?session=${kitchenChat}`)
  const app = page.locator('[data-app-view="meal-prep"]')
  await app.getByText('Roast chicken').waitFor()
  await page.locator('[data-voice-control]').waitFor()
  // The chicken goes in during the minute of 17:40, so that the oven is free at 18:20.
  await page.waitForFunction((from) => Date.now() >= from, Date.parse(DINNER_TIME) + 14_000, { timeout: 60_000 })
  await page.waitForTimeout(1_000)
  await photograph(opened, { home, out, name: `headline-before-${theme}` })

  const clip = await record(page)
  await page.waitForTimeout(400)
  await page.locator('[data-voice-control]').click()
  await page.getByText(DINNER_SPOKEN).waitFor({ timeout: 20_000 })
  await app.getByText('running', { exact: true }).waitFor({ timeout: 20_000 })
  await page.getByText(DINNER_REPLY).waitFor({ timeout: 20_000 })
  await page.locator('[data-voice-control][data-state="speaking"]').waitFor({ timeout: 10_000 })
  await app.getByText('18:20', { exact: true }).waitFor()
  await page.waitForFunction(() => /39:5\d/.test(document.body.innerText))
  // The work of a turn just watched stays unfolded; fold it, as the one above it is.
  await page.getByRole('button', { name: /^Worked for/ }).last().click()
  await page.mouse.move(700, 600)
  await page.waitForTimeout(900)
  await photograph(opened, { home, out, name: `headline-${theme}` })
  await page.waitForTimeout(3_500)
  await clip.save(path.join(out, `headline-${theme}.webm`))
} finally {
  await browser.close()
}
