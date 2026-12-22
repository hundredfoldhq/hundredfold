// Puts reviewed shots where the README, the docs and the site read them.
//
//   node e2e/site-shots/publish.mjs <out-dir>
//
// Every shot goes to assets/screenshots/ as WebP, encoded by Chromium, so that nothing has to be installed for it. The few
// pictures named before there was a set keep their names and stay PNG, which npm's and GitHub's pages both show.
import fs from 'node:fs'
import path from 'node:path'
import { launch } from './browser.mjs'

const out = process.argv[2]
if (!out) throw new Error('usage: publish.mjs <out-dir>')
const assets = path.join(import.meta.dirname, '../../assets')
const screenshots = path.join(assets, 'screenshots')
const QUALITY = 0.9

/** The names used before there was a set, and the shot each one shows now. */
const NAMED = {
  'todos.png': 'todos-board-dark.png',
  'chat.png': 'decision-dark.png',
  'org-map.png': 'organization-dark.png',
}

const taken = fs.readdirSync(out).filter((name) => /-(light|dark)(-detail)?\.(png|webm)$/.test(name))
// The new set replaces the published one, so it has to hold everything that one does, and each shot in both themes. To drop
// or rename a shot, delete its published files first.
const published = fs.existsSync(screenshots) ? fs.readdirSync(screenshots).map((name) => name.replace(/\.webp$/, '.png')) : []
const otherTheme = (name) => name.replace(/-(light|dark)(?=(-detail)?\.\w+$)/, (_, theme) => (theme === 'light' ? '-dark' : '-light'))
const missing = [...new Set([...Object.values(NAMED), ...published, ...taken.map(otherTheme)])].filter((name) => !taken.includes(name))
if (missing.length) throw new Error(`nothing published, as these have not been taken: ${missing.sort().join(', ')}`)

fs.rmSync(screenshots, { recursive: true, force: true })
fs.mkdirSync(screenshots, { recursive: true })
const browser = await launch()
const page = await browser.newPage()
for (const name of taken) {
  const from = path.join(out, name)
  if (name.endsWith('.webm')) {
    fs.copyFileSync(from, path.join(screenshots, name))
    continue
  }
  const webp = await page.evaluate(async ([png, quality]) => {
    const bitmap = await createImageBitmap(await (await fetch(`data:image/png;base64,${png}`)).blob())
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0)
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/webp', quality: Number(quality) })).arrayBuffer())
    return btoa(Array.from(bytes, (byte) => String.fromCharCode(byte)).join(''))
  }, [fs.readFileSync(from, 'base64'), String(QUALITY)])
  fs.writeFileSync(path.join(screenshots, name.replace('.png', '.webp')), Buffer.from(webp, 'base64'))
}
await browser.close()
for (const [name, shot] of Object.entries(NAMED)) fs.copyFileSync(path.join(out, shot), path.join(assets, name))
console.log(`published ${taken.length} to assets/screenshots and ${Object.keys(NAMED).length} by their older names`)
