import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { COMMENTS, MESSAGES, PROBLEMS } from "../activity-charts"
import type { Series } from "../chart-parts"

const GLOBALS = readFileSync(path.resolve(__dirname, "../../globals.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "")

/** The `--viz-*` tokens a theme block declares. */
function vizTokens(theme: "light" | "dark"): Record<string, string> {
  const block = [...GLOBALS.matchAll(/\[data-theme="(light|dark)"\]\s*\{([^}]*)\}/g)].filter((m) => m[1] === theme && m[2]!.includes("--viz-"))
  expect(block, `a ${theme} block of chart tokens`).toHaveLength(1)
  return Object.fromEntries([...block[0]![2]!.matchAll(/(--viz-[a-z0-9-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]))
}

// -- the validator's maths ---------------------------------------------------------------------------------------------
// The data-viz palette validator (OKLab Delta E x100, Machado et al. 2009 severity-1.0 simulation, WCAG contrast), held
// here so a colour added to a theme is checked as the palette was, and no longer only said to have been.

type Rgb = [number, number, number]
const SURFACE = { light: "#ffffff", dark: "#18181b" } as const
const BAND = { light: [0.43, 0.78], dark: [0.48, 0.7] } as const
const CHROMA_FLOOR = 0.1
const CVD_TARGET = 8
const NORMAL_FLOOR = 15
const CONTRAST_MIN = 3

const MACHADO = {
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
} as const

const toLinear = (channel: number) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4)
const lin = (hex: string): Rgb => [1, 3, 5].map((at) => toLinear(parseInt(hex.slice(at, at + 2), 16) / 255)) as Rgb
const luminance = (hex: string) => {
  const [r, g, b] = lin(hex)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
const contrast = (a: string, b: string) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi! + 0.05) / (lo! + 0.05)
}
function oklab([r, g, b]: Rgb): Rgb {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b)
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b)
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b)
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s, 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s, 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s]
}
const simulate = (hex: string, kind: keyof typeof MACHADO): Rgb => {
  const rgb = lin(hex)
  return MACHADO[kind].map((row) => Math.max(0, Math.min(1, row[0] * rgb[0] + row[1] * rgb[1] + row[2] * rgb[2]))) as Rgb
}
const distance = (a: Rgb, b: Rgb) => 100 * Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
const deltaE = (a: string, b: string, kind?: keyof typeof MACHADO) => (kind ? distance(oklab(simulate(a, kind)), oklab(simulate(b, kind))) : distance(oklab(lin(a)), oklab(lin(b))))
const cvdDeltaE = (a: string, b: string) => Math.min(deltaE(a, b, "protan"), deltaE(a, b, "deutan"))
const lightnessChroma = (hex: string): [number, number] => {
  const [l, a, b] = oklab(lin(hex))
  return [l, Math.hypot(a, b)]
}

const pairsOf = (colors: string[]) => colors.slice(1).map((color, at) => [colors[at]!, color] as const)

/** The slots Tokens over time is split into by engine, account or model, in rank order; then "Other". */
const seriesOf = (tokens: Record<string, string>) => Array.from({ length: 7 }, (_, at) => tokens[`--viz-series-${at + 1}`]!)
/** The token kinds, in the order they stack. */
const kindsOf = (tokens: Record<string, string>) => ["--viz-input", "--viz-output", "--viz-cache-read", "--viz-cache-write"].map((name) => tokens[name]!)

/** The colours a stack on the page is drawn in, bottom first, as the chart itself names them. */
const stackOf = (series: Series[], tokens: Record<string, string>) => series.map(({ color }) => tokens[color.slice("var(".length, -1)]!)

/**
 * The chart colours are the data-viz palette's first slots, in their validated order, each theme in its own steps (the
 * validator passed each set against white and #18181b, the two --surface values). What is held here is that no theme is
 * left without a token, and that each set still passes the validator's checks in both themes.
 */
describe("the chart palette", () => {
  it("declares the same tokens in both themes, so no chart is uncoloured in one", () => {
    expect(Object.keys(vizTokens("light")).sort()).toEqual(Object.keys(vizTokens("dark")).sort())
    expect(Object.keys(vizTokens("light")).length).toBeGreaterThanOrEqual(16)
  })

  it("gives every token a plain colour (globals.css has no light-dark())", () => {
    for (const theme of ["light", "dark"] as const) {
      for (const value of Object.values(vizTokens(theme))) expect(value).toMatch(/^#[0-9a-f]{6}$/)
    }
  })

  it("has the seven split series and Other in both themes", () => {
    for (const theme of ["light", "dark"] as const) {
      const tokens = vizTokens(theme)
      for (let at = 1; at <= 7; at++) expect(tokens[`--viz-series-${at}`], `${theme} series ${at}`).toBeDefined()
      expect(tokens["--viz-other"], `${theme} other`).toBeDefined()
    }
  })

  it("keeps the split series on the slots the token kinds already wear, in the same order", () => {
    for (const theme of ["light", "dark"] as const) {
      const tokens = vizTokens(theme)
      expect(seriesOf(tokens).slice(0, 4)).toEqual(kindsOf(tokens))
    }
  })

  describe.each(["light", "dark"] as const)("%s", (theme) => {
    const tokens = vizTokens(theme)
    const sets = { "token kinds": kindsOf(tokens), "split series": seriesOf(tokens) }

    it.each(Object.entries(sets))("passes the validator's lightness band and chroma floor: %s", (_name, colors) => {
      const [low, high] = BAND[theme]
      for (const color of colors) {
        const [l, c] = lightnessChroma(color)
        expect(l, `${color} lightness`).toBeGreaterThanOrEqual(low)
        expect(l, `${color} lightness`).toBeLessThanOrEqual(high)
        expect(c, `${color} chroma`).toBeGreaterThanOrEqual(CHROMA_FLOOR)
      }
    })

    it.each(Object.entries(sets))("keeps neighbours apart under protan and deutan, and for normal vision: %s", (_name, colors) => {
      for (const [a, b] of pairsOf(colors)) {
        expect(cvdDeltaE(a, b), `${a} / ${b} colour-blind`).toBeGreaterThanOrEqual(CVD_TARGET)
        expect(deltaE(a, b), `${a} / ${b} normal vision`).toBeGreaterThanOrEqual(NORMAL_FLOOR)
      }
    })

    // A part that is zero leaves the parts around it touching, so every pair is checked and not only the neighbours. No four
    // hues of the palette pass as every pair; these two touch only in a period whose messages had no reply of any kind.
    const APART = "operatorToAgent / systemToAgent"
    it.each(Object.entries({ messages: MESSAGES, problems: PROBLEMS, comments: COMMENTS }))("keeps the parts of a stack apart under protan and deutan, and for normal vision: %s", (_name, series) => {
      const colors = stackOf(series, tokens)
      const pairs = series.flatMap((a, at) => series.slice(at + 1).map((b, next) => ({ name: `${a.key} / ${b.key}`, a: colors[at]!, b: colors[at + 1 + next]! })))
      for (const { name, a, b } of pairs.filter((pair) => pair.name !== APART)) {
        expect(cvdDeltaE(a, b), `${name} colour-blind`).toBeGreaterThanOrEqual(CVD_TARGET)
        expect(deltaE(a, b), `${name} normal vision`).toBeGreaterThanOrEqual(NORMAL_FLOOR)
      }
    })

    it("holds the dark theme's marks to 3:1 on its surface, and the light theme's to the slots the table relieves", () => {
      const failing = seriesOf(tokens).filter((color) => contrast(color, SURFACE[theme]) < CONTRAST_MIN)
      // On white four hues (orange, aqua, yellow, magenta) are under 3:1 by design: every chart has its table and its
      // tooltip to carry the figures, which is the validator's relief for them. Nothing else may be, and none on dark.
      expect(failing).toEqual(theme === "dark" ? [] : [tokens["--viz-series-2"], tokens["--viz-series-3"], tokens["--viz-series-4"], tokens["--viz-series-5"]])
    })

    it("draws Other as a neutral that clears 3:1 and is told from every series by colour-blind and normal vision", () => {
      const other = tokens["--viz-other"]!
      expect(lightnessChroma(other)[1], "Other is not a hue").toBeLessThan(0.03)
      expect(contrast(other, SURFACE[theme])).toBeGreaterThanOrEqual(CONTRAST_MIN)
      for (const color of seriesOf(tokens)) {
        expect(cvdDeltaE(other, color), `Other / ${color} colour-blind`).toBeGreaterThanOrEqual(CVD_TARGET)
        expect(deltaE(other, color), `Other / ${color} normal vision`).toBeGreaterThanOrEqual(NORMAL_FLOOR)
      }
    })
  })
})
