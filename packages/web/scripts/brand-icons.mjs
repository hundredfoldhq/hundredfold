#!/usr/bin/env node
/**
 * Every app icon Hundredfold ships, generated from one file.
 *
 *   SOURCE OF TRUTH   packages/web/public/icons/hundredfold-mark.svg
 *                     the mark the sidebar draws (BRAND_MARK_SRC in src/lib/brand.ts)
 *
 *   node scripts/brand-icons.mjs           write every derived icon
 *   node scripts/brand-icons.mjs --check   fail if a checked-in icon no longer matches the source
 *   pnpm --filter @hundredfold/web icons:brand   (same as the first form)
 *
 * To change the mark, edit hundredfold-mark.svg (keep the ids `tile`, `horizon-tile`, `glyph`,
 * `sheen` and `rim`: the variants below are cut from them), run the command, and commit the result.
 * `--check` runs in the web test suite, so a hand-edited or forgotten icon fails there.
 *
 * Derived from the source:
 *   web (packages/web/public)    icons/hundredfold-mark-maskable.svg, icons/hundredfold-mark-mono.svg,
 *                                icons/favicon-32.png (tab PNG fallback; the tab's SVG icon is the source itself),
 *                                icons/icon-192.png, icons/icon-512.png, icons/icon-maskable-512.png (PWA),
 *                                apple-touch-icon.png (iOS home screen)
 *   desktop (packages/shell/src-tauri/icons)    icon.png, icon.ico (Windows), icon.icns (macOS),
 *                                                {32,48,64,128,256,512}x*.png (the sizes the Linux deb installs; icon.png is 1024 and is not bundled)
 *   Android (src-tauri/gen/android/.../res)     adaptive icon (background + foreground layers, mipmap-anydpi-v26)
 *                                               and the legacy square and round launcher icons
 *   iOS (src-tauri/gen/apple/Assets.xcassets)   every AppIcon size in Contents.json, opaque and square
 *   marketing site (site/public)                favicon.svg, logo.svg (copies of the source)
 *
 * The one input is the SVG and the one renderer is sharp (libvips), so no browser or GPU is involved.
 * The SVG carries no text, so nothing here reads the product name.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises"
import { existsSync } from "node:fs"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import sharp from "sharp"

const webRoot = join(dirname(fileURLToPath(import.meta.url)), "..")
const repoRoot = join(webRoot, "..", "..")
const publicDir = join(webRoot, "public")
const tauriDir = join(repoRoot, "packages", "shell", "src-tauri")
const androidRes = join(tauriDir, "gen", "android", "app", "src", "main", "res")
const appIconSet = join(tauriDir, "gen", "apple", "Assets.xcassets", "AppIcon.appiconset")
const siteDir = join(repoRoot, "site", "public")

/** The PNG sizes the Linux deb installs under hicolor; keep in step with `bundle.icon` in tauri.conf.json. */
export const LINUX_ICON_SIZES = [32, 48, 64, 128, 256, 512]

const SOURCE = join(publicDir, "icons", "hundredfold-mark.svg")

/** The glyph's scale inside the source (it is drawn at 1.1 on the rounded tile). */
const TILE_GLYPH_SCALE = "1.1"
/** The same glyph on a full-bleed square that a launcher will crop (a maskable icon keeps its content in
 *  the central 80% circle). */
const MASKABLE_GLYPH_SCALE = "0.9"
/** The glyph on Android's 108 dp adaptive layer: the launcher shows at most the central 66 dp, so it is
 *  smaller again. */
const ADAPTIVE_GLYPH_SCALE = "0.8"
/** macOS draws an icon as given, with no mask, and its template keeps the tile inside 824 of 1024 px. */
const MACOS_INSET = 824 / 1024

// ---- the SVG variants -----------------------------------------------------------------------

/** The one element `id` names; the source must carry it exactly once. */
function slice(svg, startMarker, endMarker) {
  const start = svg.indexOf(startMarker)
  const end = svg.indexOf(endMarker, start + 1)
  if (start < 0 || end < 0 || svg.indexOf(startMarker, start + 1) >= 0) {
    throw new Error(`hundredfold-mark.svg must contain ${startMarker} exactly once, before ${endMarker}`)
  }
  return svg.slice(start, end)
}

function parts(source) {
  const defs = slice(source, "<defs>", "</defs>") + "</defs>"
  const glyph = slice(source, '<g id="glyph"', '<path id="sheen"')
  if (!glyph.includes(`scale(${TILE_GLYPH_SCALE})`)) throw new Error("the glyph's scale in hundredfold-mark.svg changed: update TILE_GLYPH_SCALE")
  const withScale = (scale) => glyph.replace(`scale(${TILE_GLYPH_SCALE})`, `scale(${scale})`).replace(' id="glyph"', "")
  return { defs, glyph, withScale }
}

const SVG_OPEN = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512">'
const FULL_BLEED = (extra = "") =>
  `<rect width="512" height="512" fill="url(#sky)"/><rect width="512" height="512" fill="url(#horizon)"/>${extra}`

/** A full-bleed square: what iOS and a maskable icon want, since the platform rounds or crops it. */
function maskableSvg(source) {
  const { defs, withScale } = parts(source)
  const sheen = '<path d="M0 0H512V190C440 215 350 230 256 230S72 215 0 190Z" fill="url(#gloss)" opacity=".5"/>'
  return `${SVG_OPEN}${defs}${FULL_BLEED(withScale(MASKABLE_GLYPH_SCALE))}${sheen}</svg>\n`
}

/** The glyph alone in one colour (currentColor), for contexts that tint it. */
function monoSvg(source) {
  const { glyph } = parts(source)
  const mono = glyph.replace(' id="glyph"', "").replace('fill="#FFF"', 'fill="currentColor"')
  return `${SVG_OPEN}${mono}</svg>\n`
}

/** Android adaptive background layer: the sky, no glyph. */
function adaptiveBackgroundSvg(source) {
  return `${SVG_OPEN}${parts(source).defs}${FULL_BLEED()}</svg>\n`
}

/** Android adaptive foreground layer: the glyph alone on transparency. */
function adaptiveForegroundSvg(source) {
  return `${SVG_OPEN}${parts(source).withScale(ADAPTIVE_GLYPH_SCALE)}</svg>\n`
}

// ---- rasterising ----------------------------------------------------------------------------

/** A square PNG of `svg` at `size` px, drawn at that resolution rather than scaled afterwards. */
async function render(svg, size, { flatten = false } = {}) {
  let image = sharp(Buffer.from(svg), { density: (72 * size) / 512 }).resize(size, size)
  if (flatten) image = image.flatten({ background: "#2A93DA" }).removeAlpha()
  return image.png({ compressionLevel: 9 }).toBuffer()
}

/** The tile, inset on a transparent square (macOS's icon grid). */
async function renderInset(svg, size) {
  const inner = Math.round(size * MACOS_INSET)
  const pad = Math.floor((size - inner) / 2)
  return sharp({ create: { width: size, height: size, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
    .composite([{ input: await render(svg, inner), left: pad, top: pad }])
    .png({ compressionLevel: 9 })
    .toBuffer()
}

/** The full-bleed square cut to a circle, for Android's legacy round launcher icon. */
async function renderRound(svg, size) {
  const circle = Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}"><circle cx="${size / 2}" cy="${size / 2}" r="${size / 2}"/></svg>`)
  return sharp(await render(svg, size)).composite([{ input: circle, blend: "dest-in" }]).png({ compressionLevel: 9 }).toBuffer()
}

// ---- containers -----------------------------------------------------------------------------

/** A Windows .ico of PNG frames (Vista and later read PNG frames at any size). */
export function buildIco(frames) {
  const header = Buffer.alloc(6 + 16 * frames.length)
  header.writeUInt16LE(0, 0)
  header.writeUInt16LE(1, 2)
  header.writeUInt16LE(frames.length, 4)
  let offset = header.length
  frames.forEach(({ size, png }, i) => {
    const at = 6 + 16 * i
    header.writeUInt8(size >= 256 ? 0 : size, at)
    header.writeUInt8(size >= 256 ? 0 : size, at + 1)
    header.writeUInt16LE(1, at + 4)
    header.writeUInt16LE(32, at + 6)
    header.writeUInt32LE(png.length, at + 8)
    header.writeUInt32LE(offset, at + 12)
    offset += png.length
  })
  return Buffer.concat([header, ...frames.map((frame) => frame.png)])
}

export function parseIco(buf) {
  const count = buf.readUInt16LE(4)
  return Array.from({ length: count }, (_, i) => {
    const at = 6 + 16 * i
    const length = buf.readUInt32LE(at + 8)
    const offset = buf.readUInt32LE(at + 12)
    return buf.subarray(offset, offset + length)
  })
}

/** A macOS .icns of PNG entries: OSType, then the size it holds in pixels.
 *  @type {[string, number][]} */
const ICNS_TYPES = [
  ["icp4", 16],
  ["icp5", 32],
  ["icp6", 64],
  ["ic07", 128],
  ["ic13", 256],
  ["ic08", 256],
  ["ic14", 512],
  ["ic09", 512],
  ["ic10", 1024],
  ["ic11", 32],
  ["ic12", 64],
]

export function buildIcns(pngBySize) {
  const entries = ICNS_TYPES.map(([type, size]) => {
    const png = pngBySize.get(size)
    const head = Buffer.alloc(8)
    head.write(type, 0, "ascii")
    head.writeUInt32BE(8 + png.length, 4)
    return Buffer.concat([head, png])
  })
  const body = Buffer.concat(entries)
  const head = Buffer.alloc(8)
  head.write("icns", 0, "ascii")
  head.writeUInt32BE(8 + body.length, 4)
  return Buffer.concat([head, body])
}

export function parseIcns(buf) {
  const entries = []
  for (let at = 8; at < buf.length; ) {
    const length = buf.readUInt32BE(at + 4)
    entries.push(buf.subarray(at + 8, at + length))
    at += length
  }
  return entries
}

// ---- the plan -------------------------------------------------------------------------------

/** @type {[string, number][]} */
const DENSITIES = [
  ["mdpi", 1],
  ["hdpi", 1.5],
  ["xhdpi", 2],
  ["xxhdpi", 3],
  ["xxxhdpi", 4],
]

const ADAPTIVE_XML = `<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@mipmap/ic_launcher_background"/>
    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
</adaptive-icon>
`

/** Desktop: Windows and Linux draw the tile edge to edge, macOS wants it inset. */
async function addDesktopIcons(at, source) {
  const icoSizes = [16, 24, 32, 48, 64, 128, 256]
  at(tauriDir, "icons/icon.png", await render(source, 1024))
  // Linux: the deb installs each listed PNG under hicolor/<size>/apps. The theme's index.theme stops at 512 and
  // names no 1024 directory, so the 1024 icon.png above is never found by a launcher or task manager; these are.
  for (const size of LINUX_ICON_SIZES) at(tauriDir, `icons/${size}x${size}.png`, await render(source, size))
  at(tauriDir, "icons/icon.ico", buildIco(await Promise.all(icoSizes.map(async (size) => ({ size, png: await render(source, size) })))))
  const icnsSizes = [...new Set(ICNS_TYPES.map(([, size]) => size))]
  at(tauriDir, "icons/icon.icns", buildIcns(new Map(await Promise.all(icnsSizes.map(async (size) => /** @type {[number, Buffer]} */ ([size, await renderInset(source, size)]))))))
}

/** @returns {Promise<Map<string, Buffer | string>>} every derived file, keyed by absolute path */
export async function buildAll() {
  const source = await readFile(SOURCE, "utf8")
  const maskable = maskableSvg(source)
  const out = new Map()
  const at = (dir, name, data) => out.set(join(dir, name), data)

  // Web: the SVG variants, then the PNGs the manifest, the tab and iOS point at.
  const icons = join(publicDir, "icons")
  at(icons, "hundredfold-mark-maskable.svg", maskable)
  at(icons, "hundredfold-mark-mono.svg", monoSvg(source))
  at(icons, "favicon-32.png", await render(source, 32))
  at(icons, "icon-192.png", await render(source, 192))
  at(icons, "icon-512.png", await render(source, 512))
  at(icons, "icon-maskable-512.png", await render(maskable, 512))
  at(publicDir, "apple-touch-icon.png", await render(maskable, 180))

  await addDesktopIcons(at, source)

  // Android: adaptive layers at 108 dp, legacy icons at 48 dp.
  const adaptiveBackground = adaptiveBackgroundSvg(source)
  const adaptiveForeground = adaptiveForegroundSvg(source)
  for (const [density, scale] of DENSITIES) {
    const dir = join(androidRes, `mipmap-${density}`)
    at(dir, "ic_launcher_background.png", await render(adaptiveBackground, Math.round(108 * scale)))
    at(dir, "ic_launcher_foreground.png", await render(adaptiveForeground, Math.round(108 * scale)))
    at(dir, "ic_launcher.png", await render(source, Math.round(48 * scale)))
    at(dir, "ic_launcher_round.png", await renderRound(maskable, Math.round(48 * scale)))
  }
  at(join(androidRes, "mipmap-anydpi-v26"), "ic_launcher.xml", ADAPTIVE_XML)
  at(join(androidRes, "mipmap-anydpi-v26"), "ic_launcher_round.xml", ADAPTIVE_XML)

  // iOS: one opaque square per entry of the asset catalogue (iOS rounds it).
  const catalogue = JSON.parse(await readFile(join(appIconSet, "Contents.json"), "utf8"))
  for (const { size, scale, filename } of catalogue.images) {
    if (!filename) continue
    const px = Math.round(parseFloat(size) * parseInt(scale, 10))
    at(appIconSet, filename, await render(maskable, px, { flatten: true }))
  }

  // Marketing site: the source itself.
  at(siteDir, "favicon.svg", source)
  at(siteDir, "logo.svg", source)
  return out
}

// ---- check ----------------------------------------------------------------------------------

/** Largest per-channel difference between two PNGs, or Infinity when their sizes differ. */
async function pngDifference(a, b) {
  const [x, y] = await Promise.all([a, b].map((buf) => sharp(buf).ensureAlpha().raw().toBuffer({ resolveWithObject: true })))
  if (x.info.width !== y.info.width || x.info.height !== y.info.height) return Infinity
  let max = 0
  for (let i = 0; i < x.data.length; i++) max = Math.max(max, Math.abs(x.data[i] - y.data[i]))
  return max
}

/** libvips versions round a gradient edge differently; this is far under what a changed mark looks like. */
const PIXEL_TOLERANCE = 6

/** Whether the checked-in `have` still matches what the source produces, `want`. */
async function matches(path, want, have) {
  if (typeof want === "string") return have.toString("utf8") === want
  if (path.endsWith(".ico") || path.endsWith(".icns")) {
    const frames = path.endsWith(".ico") ? [parseIco(want), parseIco(have)] : [parseIcns(want), parseIcns(have)]
    const [wantFrames, haveFrames] = frames
    if (wantFrames.length !== haveFrames.length) return false
    const gaps = await Promise.all(wantFrames.map((frame, i) => pngDifference(frame, haveFrames[i])))
    return gaps.every((gap) => gap <= PIXEL_TOLERANCE)
  }
  return (await pngDifference(want, have)) <= PIXEL_TOLERANCE
}

/** Paths whose checked-in content no longer matches what the source produces. */
export async function stale() {
  const expected = await buildAll()
  const problems = []
  for (const [path, want] of expected) {
    const short = path.slice(repoRoot.length + 1)
    if (!existsSync(path)) problems.push(`${short} is missing`)
    else if (!(await matches(path, want, await readFile(path)))) problems.push(`${short} differs`)
  }
  return problems
}

async function main() {
  if (process.argv.includes("--check")) {
    const problems = await stale()
    if (problems.length > 0) {
      console.error(`Icons are out of date with public/icons/hundredfold-mark.svg:\n  ${problems.join("\n  ")}\nRun: pnpm --filter @hundredfold/web icons:brand`)
      process.exit(1)
    }
    console.log("Icons match public/icons/hundredfold-mark.svg")
    return
  }
  const all = await buildAll()
  for (const [path, data] of all) {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, data)
    console.log(path.slice(repoRoot.length + 1))
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main()
