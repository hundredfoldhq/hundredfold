import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"

import postcss from "postcss"

import { contrast, resolve, type Colour, type Tokens } from "./css-colour"

/**
 * The palette as the stylesheets define it, for tests that check how legible something renders: jsdom loads no CSS,
 * so a rendered element's colours are read from the utilities it carries (`text-[var(--x)]`, `bg-[var(--y)]`) and
 * resolved against HeroUI's variables and globals.css, as the browser resolves them.
 */

const require = createRequire(import.meta.url)
const HEROUI = path.dirname(require.resolve("@heroui/styles/package.json"))
const SOURCES = [
  readFileSync(path.join(HEROUI, "dist/themes/default/variables.css"), "utf8"),
  readFileSync(path.resolve(__dirname, "../globals.css"), "utf8"),
]

export type Scheme = "light" | "dark"
export const SCHEMES: Scheme[] = ["light", "dark"]

/** The grounds a control can sit on: the canvas, the panels on it, the wells in them, and what floats above. */
export const GROUNDS = ["--background", "--surface", "--surface-secondary", "--overlay"]

function appliesTo(selector: string, scheme: Scheme): boolean {
  return selector.split(",").some((part) => {
    const s = part.trim()
    return s === ":root" || s === "[data-theme]" || s === `[data-theme="${scheme}"]` || s === `html[data-theme="${scheme}"]` || s === `.${scheme}`
  })
}

/** The custom properties <html data-theme=scheme> ends with: HeroUI's (layered, so first), then globals.css. */
export function paletteTokens(scheme: Scheme): Tokens {
  const out: Tokens = new Map()
  for (const css of SOURCES) {
    postcss.parse(css).walkRules((rule) => {
      if (rule.parent?.type === "atrule" && (rule.parent as postcss.AtRule).name === "media") return
      if (!appliesTo(rule.selector, scheme)) return
      rule.walkDecls(/^--/, (decl) => {
        out.set(decl.prop, decl.value)
      })
    })
  }
  return out
}

/** The token an element's `text-[var(--x)]` or `bg-[var(--x)]` utility names (the unprefixed one, not hover: etc.). */
function utilityToken(element: Element, kind: "text" | "bg"): string {
  const match = [...element.classList].map((name) => name.match(new RegExp(`^${kind}-\\[var\\((--[a-z0-9-]+)\\)\\]$`))).find(Boolean)
  if (!match) throw new Error(`${element.outerHTML.slice(0, 120)} has no ${kind}-[var(--…)] colour`)
  return match[1]
}

/** The lowest contrast of an element's text on its own fill, over every ground the fill may sit on. */
export function inkOnFill(element: Element, scheme: Scheme): number {
  const tokens = paletteTokens(scheme)
  const colour = (name: string): Colour => resolve(`var(${name})`, tokens)
  const ink = colour(utilityToken(element, "text"))
  const fill = colour(utilityToken(element, "bg"))
  return Math.min(...GROUNDS.map((ground) => contrast(ink, fill, colour(ground))))
}
