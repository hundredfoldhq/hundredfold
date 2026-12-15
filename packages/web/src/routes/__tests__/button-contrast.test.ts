import { readFileSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"

import postcss from "postcss"
import { describe, expect, it } from "vitest"

import { hexToContrastText } from "@/lib/settings"
import { contrast, resolve, type Tokens } from "./css-colour"
import { paletteTokens, SCHEMES, type Scheme } from "./palette"

const require = createRequire(import.meta.url)
const HEROUI = path.dirname(require.resolve("@heroui/styles/package.json"))
// HeroUI's button, then app.css, which is imported after it into the same layer.
const SHEETS = [path.join(HEROUI, "dist/components/button.css"), path.resolve(__dirname, "../app.css")].map((file) =>
  postcss.parse(readFileSync(file, "utf8")),
)

/** The palette plus what a filled button of this variant sets for itself. */
function buttonTokens(variant: string, scheme: Scheme): Tokens {
  const out = new Map(paletteTokens(scheme))
  for (const sheet of SHEETS) {
    sheet.walkRules((rule) => {
      if (!rule.selectors.includes(`.button--${variant}`)) return
      rule.walkDecls(/^--button-/, (decl) => {
        out.set(decl.prop, decl.value)
      })
    })
  }
  return out
}

/** What `:root[style*="--accent-contrast"]` and the inline properties make of a picked swatch. */
function withSwatch(tokens: Tokens, swatch: string): Tokens {
  const out = new Map(tokens)
  postcss.parse(readFileSync(path.resolve(__dirname, "../globals.css"), "utf8")).walkRules((rule) => {
    if (!rule.selector.includes('[style*="--accent-contrast"]')) return
    rule.walkDecls(/^--/, (decl) => {
      out.set(decl.prop, decl.value)
    })
  })
  return out.set("--accent", swatch).set("--accent-contrast", hexToContrastText(swatch))
}

function textOn(fill: string, tokens: Tokens): number {
  return contrast(resolve("var(--button-fg)", tokens), resolve(`var(${fill})`, tokens), resolve("var(--background)", tokens))
}

const STATES = ["--button-bg", "--button-bg-hover", "--button-bg-pressed"]

describe.each(SCHEMES)("a filled button in the %s theme", (scheme) => {
  it.each(["primary", "danger"])("%s keeps its text at AA at rest, hovered and pressed", (variant) => {
    const tokens = buttonTokens(variant, scheme)
    for (const state of STATES) expect(textOn(state, tokens), state).toBeGreaterThanOrEqual(4.5)
  })

  // A swatch whose own contrast is short is the picker's to answer for; hovering it must not make it worse.
  it.each(["#2563eb", "#7c3aed", "#dc2626", "#f59e0b", "#facc15"])("hovering a picked %s stays at AA, or loses nothing", (swatch) => {
    const tokens = withSwatch(buttonTokens("primary", scheme), swatch)
    const rest = textOn("--button-bg", tokens)
    expect(textOn("--button-bg-hover", tokens)).toBeGreaterThanOrEqual(Math.min(rest, 4.5))
  })
})
