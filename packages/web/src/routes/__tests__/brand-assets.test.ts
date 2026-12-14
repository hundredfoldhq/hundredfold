import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import path, { join } from "node:path"
import { describe, expect, it } from "vitest"

import { BRAND_MARK_SRC } from "@/lib/brand"
import { stale } from "../../../scripts/brand-icons.mjs"
import { hex, resolve } from "./css-colour"

const root = join(__dirname, "..", "..", "..")
const read = (path: string) => readFileSync(join(root, path))
const text = (path: string) => read(path).toString("utf8")

const SVGS = [
  "public/icons/hundredfold-mark.svg",
  "public/icons/hundredfold-mark-maskable.svg",
  "public/icons/hundredfold-mark-mono.svg",
]

const png = (path: string) => {
  const buf = read(path)
  expect(buf.subarray(1, 4).toString("ascii"), path).toBe("PNG")
  return { width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) }
}

describe("brand assets", () => {
  it.each(SVGS)("%s carries no letters, titles or editor metadata", (path) => {
    const svg = text(path)
    expect(svg).not.toMatch(/<text|<title|<desc|<metadata|<!--|inkscape|sodipodi|aria-label|role=/i)
  })

  it.each([
    ["public/icons/icon-192.png", 192],
    ["public/icons/icon-512.png", 512],
    ["public/icons/icon-maskable-512.png", 512],
    ["public/apple-touch-icon.png", 180],
    ["public/icons/favicon-32.png", 32],
  ])("%s is %i px square", (path, size) => {
    expect(png(path)).toEqual({ width: size, height: size })
  })

  it("derives every app icon from the sidebar's mark (pnpm --filter @hundredfold/web icons:brand)", async () => {
    expect(await stale()).toEqual([])
  }, 60_000)

  it("keeps the maskable tile full-bleed", () => {
    expect(text("public/icons/hundredfold-mark-maskable.svg")).not.toContain("rx=")
  })

  it("takes the browser and manifest colours from HeroUI's canvas, --background, in each theme", () => {
    const variables = readFileSync(
      path.join(path.dirname(createRequire(import.meta.url).resolve("@heroui/styles/package.json")), "dist/themes/default/variables.css"),
      "utf8",
    )
    const background = (selector: RegExp) => {
      const block = variables.match(selector)?.[0] ?? ""
      const value = block.match(/--background:\s*([^;]+);/)?.[1]
      expect(value, String(selector)).toBeTruthy()
      return hex(resolve(value!, new Map()))
    }
    const light = background(/\[data-theme="light"\][^{]*\{[^}]*\}/)
    const dark = background(/\.dark,\s*\[data-theme="dark"\][^{]*\{[^}]*\}/)
    const manifest = JSON.parse(text("public/manifest.webmanifest"))
    expect(manifest.background_color.toUpperCase()).toBe(dark)
    expect(manifest.theme_color.toUpperCase()).toBe(dark)

    const html = text("index.html")
    expect(html).toContain(`<meta name="theme-color" content="${light}" media="(prefers-color-scheme: light)" />`)
    expect(html).toContain(`<meta name="theme-color" content="${dark}" media="(prefers-color-scheme: dark)" />`)
  })

  it("points the tab icon at the sidebar's mark, with a PNG fallback", () => {
    const html = text("index.html")
    expect(html).toContain('href="/icons/hundredfold-mark.svg"')
    expect(html).toContain(`href="${BRAND_MARK_SRC}"`)
    expect(html).toContain('href="/icons/favicon-32.png"')
  })

  it("declares the three install icons the manifest needs", () => {
    const { icons } = JSON.parse(text("public/manifest.webmanifest"))
    expect(icons.map((i: { src: string; purpose: string }) => [i.src, i.purpose])).toEqual([
      ["/icons/icon-192.png", "any"],
      ["/icons/icon-512.png", "any"],
      ["/icons/icon-maskable-512.png", "maskable"],
    ])
  })
})
