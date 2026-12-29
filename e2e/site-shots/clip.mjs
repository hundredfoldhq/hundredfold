// A short silent clip of a page. Playwright's own recording is made of CSS pixels; a screencast has the screen's own, twice as
// many in a browser launched with --force-device-scale-factor=2 (a page's deviceScaleFactor alone does not do it). So the
// frames come from the browser's screencast and go to the ffmpeg Playwright installs, which writes VP9 in WebM.
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const FPS = 25

function ffmpeg() {
  const cache = process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(os.homedir(), process.platform === 'darwin' ? 'Library/Caches/ms-playwright' : '.cache/ms-playwright')
  const found = fs.readdirSync(cache).filter((name) => name.startsWith('ffmpeg-')).sort().at(-1)
  const binary = found && fs.readdirSync(path.join(cache, found)).find((name) => name.startsWith('ffmpeg-'))
  if (!binary) throw new Error('no ffmpeg: run `pnpm exec playwright install ffmpeg`')
  return path.join(cache, found, binary)
}

/** The frame showing at each tick: a screencast sends one only when the page is redrawn. */
function evenly(frames) {
  const count = Math.max(1, Math.round((frames.at(-1).at - frames[0].at) * FPS))
  let i = 0
  return Array.from({ length: count }, (_, tick) => {
    while (i + 1 < frames.length && frames[i + 1].at <= frames[0].at + tick / FPS) i += 1
    return frames[i].jpeg
  })
}

/** Starts filming; `save(file)` stops and writes the clip. */
export async function record(page) {
  const cdp = await page.context().newCDPSession(page)
  const frames = []
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    frames.push({ at: metadata.timestamp, jpeg: Buffer.from(data, 'base64') })
    void cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {})
  })
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 95 })
  return {
    async save(file) {
      await cdp.send('Page.stopScreencast')
      const encoder = spawn(ffmpeg(), ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-c:v', 'mjpeg', '-r', String(FPS), '-i', 'pipe:0', '-an', '-c:v', 'libvpx-vp9', '-b:v', '0', '-crf', '30', '-deadline', 'realtime', '-cpu-used', '6', '-row-mt', '1', '-tile-columns', '2', '-threads', '8', '-pix_fmt', 'yuv420p', file], { stdio: ['pipe', 'inherit', 'inherit'] })
      const done = new Promise((resolve, reject) => encoder.on('exit', (code) => (code === 0 ? resolve(null) : reject(new Error(`ffmpeg exited with ${code}`)))))
      encoder.stdin.on('error', () => {}) // an encoder that stopped says why itself
      for (const jpeg of evenly(frames)) if (!encoder.stdin.write(jpeg)) await new Promise((resolve) => encoder.stdin.once('drain', resolve))
      encoder.stdin.end()
      await done
      console.log(`filmed ${path.basename(file)}: ${frames.length} frames`)
    },
  }
}
