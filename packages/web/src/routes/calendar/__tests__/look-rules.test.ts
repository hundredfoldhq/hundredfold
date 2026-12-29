import { readdirSync, readFileSync } from "node:fs"
import path from "node:path"
import postcss from "postcss"
import { describe, expect, it } from "vitest"
import { contrast, resolve } from "@/routes/__tests__/css-colour"
import { paletteTokens, SCHEMES, type Scheme } from "@/routes/__tests__/palette"

/** The rules of the calendar's look that its sources can be held to (docs/design/hero-theme/CALENDAR-LOOK.md). The ones that
 *  need a drawn page are measured by e2e/ui-capture/calendar-look/measure.mjs. */

const DIR = path.resolve(__dirname, "..")
const css = postcss.parse(readFileSync(path.join(DIR, "calendar.css"), "utf8"))
const rules: Array<{ selector: string; prop: string; value: string }> = []
css.walkDecls((decl) => { if (decl.parent?.type === "rule") rules.push({ selector: (decl.parent as postcss.Rule).selector, prop: decl.prop, value: decl.value }) })

const sourcesIn = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
  if (entry.name === "__tests__") return []
  const file = path.join(dir, entry.name)
  return entry.isDirectory() ? sourcesIn(file) : /\.tsx?$/.test(entry.name) ? [file] : []
})
const ROUTES = path.resolve(DIR, "..")
const calendar = sourcesIn(DIR).map((file) => [path.relative(ROUTES, file), readFileSync(file, "utf8")] as const)

const HUES = ["--board-0", "--board-1", "--board-2", "--board-3", "--board-4", "--board-5"]

type Rgb = [number, number, number]
/** What each kind of red-green colour blindness sees, in linear light (Machado 2009, full strength), as mockups/build/hues.mjs has it. */
const SIGHT: Record<string, Rgb[]> = {
  normal: [[1, 0, 0], [0, 1, 0], [0, 0, 1]],
  deutan: [[0.367322, 0.860646, -0.227968], [0.280085, 0.672501, 0.047413], [-0.01182, 0.04294, 0.968881]],
  protan: [[0.152286, 1.052583, -0.204868], [0.114503, 0.786281, 0.099216], [-0.003882, -0.048116, 1.051998]],
}
const times = (matrix: Rgb[], colour: Rgb) => matrix.map((row) => row.reduce((sum, k, index) => sum + k * colour[index]!, 0)) as Rgb
const clip = (colour: Rgb) => colour.map((x) => Math.min(1, Math.max(0, x))) as Rgb
const linear = ({ L, a, b }: { L: number; a: number; b: number }): Rgb => {
  const lms = times([[1, 0.3963377774, 0.2158037573], [1, -0.1055613458, -0.0638541728], [1, -0.0894841775, -1.291485548]], [L, a, b]).map((x) => x ** 3) as Rgb
  return clip(times([[4.0767416621, -3.3077115913, 0.2309699292], [-1.2684380046, 2.6097574011, -0.3413193965], [-0.0041960863, -0.7034186147, 1.707614701]], lms))
}
const lab = (colour: Rgb): Rgb =>
  times([[0.2104542553, 0.793617785, -0.0040720468], [1.9779984951, -2.428592205, 0.4505937099], [0.0259040371, 0.7827717662, -0.808675766]],
    times([[0.4122214708, 0.5363325363, 0.0514459929], [0.2119034982, 0.6806995451, 0.1073969566], [0.0883024619, 0.2817188376, 0.6299787005]], colour).map(Math.cbrt) as Rgb)
const apart = (one: Rgb, other: Rgb, sight: string) => {
  const [a, b] = [one, other].map((colour) => lab(clip(times(SIGHT[sight]!, colour)))) as [Rgb, Rgb]
  return 100 * Math.hypot(...a.map((x, index) => x - b[index]!))
}

describe("the board colours (rule 15)", () => {
  it.each(SCHEMES)("carry white text, and are told from each other and from the accent by everybody, in %s", (scheme: Scheme) => {
    const tokens = paletteTokens(scheme)
    const colours = HUES.map((name) => [name, resolve(`var(${name})`, tokens)] as const)
    const accent = linear(resolve("var(--accent)", tokens))
    for (const [index, [name, colour]] of colours.entries()) {
      expect(contrast(resolve("white", tokens), colour, colour), `white on ${name}`).toBeGreaterThanOrEqual(4.5)
      expect(apart(linear(colour), accent, "normal"), `${name} from the accent`).toBeGreaterThanOrEqual(12)
      for (const [other, second] of colours.slice(index + 1)) {
        for (const sight of Object.keys(SIGHT)) expect(apart(linear(colour), linear(second), sight), `${name} and ${other}, ${sight}`).toBeGreaterThanOrEqual(9)
      }
    }
  })
})

describe("the stylesheet", () => {
  it("puts nothing behind the grid: one ground to the edges of the pane (rule 2)", () => {
    const holders = [".cal-main", ".cal-grid", ".cal-heads", ".cal-strips", ".cal-scroll", ".cal-col", ".cal-month", ".cal-month__g"]
    for (const holder of holders) {
      const own = rules.filter(({ selector, prop }) => selector.split(",").some((part) => part.trim() === holder) && /^(background(-color)?|border-radius|box-shadow)$/.test(prop))
      expect(own, holder).toEqual([])
    }
  })

  it("has the danger colour only where something is late (rule 5)", () => {
    const red = rules.filter(({ value }) => value.includes("--danger")).map(({ selector }) => selector)
    for (const selector of red) expect(selector).toMatch(/\[data-late\]/)
    // And no source draws with it: Delete's own button is HeroUI's.
    for (const [file, source] of calendar) expect(source.match(/var\(--(danger|system-red)/g) ?? [], file).toEqual([])
  })

  it("hatches blocked time and nothing else (rule 6)", () => {
    const hatched = rules.filter(({ value }) => value.includes("135deg")).map(({ selector }) => selector)
    expect(hatched).toEqual(['.cal-ev[data-tone="block"], .cal-closed'])
    for (const [file, source] of calendar) expect(source, file).not.toContain("repeating-linear-gradient")
  })

  it("draws no border on a coloured block: a dashed one is a repeat that is not a Todo yet (rules 6 and 7)", () => {
    const bordered = rules.filter(({ selector, prop }) => /\.cal-(ev|ml)/.test(selector) && /^border(-(style|width|color))?$/.test(prop))
    expect(bordered.map(({ selector }) => selector)).toEqual(['.cal-ev[data-tone="preview"]', '.cal-ml[data-tone="preview"]'])
    expect(bordered.every(({ value }) => value.includes("dashed"))).toBe(true)
  })

  it("sets no text under 11px (rule 14)", () => {
    for (const { selector, prop, value } of rules) if (prop === "font-size") expect(parseFloat(value), selector).toBeGreaterThanOrEqual(11)
    const pickers = sourcesIn(path.join(ROUTES, "todos/pickers")).map((file) => [path.relative(ROUTES, file), readFileSync(file, "utf8")] as const)
    const drawn = [...calendar, ...pickers.filter(([file]) => /(month-grid|date-field|time-field|date-picker-content)\.tsx$/.test(file))]
    for (const [file, source] of drawn) for (const [, size] of source.matchAll(/text-\[(\d+(?:\.\d+)?)px\]/g)) expect(Number(size), file).toBeGreaterThanOrEqual(11)
  })

  it("gives a list's row no level of its own, so the day's name that stays in view is over it", () => {
    const levelled = rules.filter(({ selector, prop }) => selector.includes(".cal-pl__r") && prop === "z-index")
    expect(levelled).toEqual([])
  })

  it("rings what is picked in ink (rule 16)", () => {
    const rings = rules.filter(({ selector, prop }) => selector.includes("data-picked") && prop === "outline")
    expect(rings).toHaveLength(2)
    for (const { value } of rings) expect(value).toBe("2px solid var(--foreground)")
  })
})

describe("what a calendar screen is made of", () => {
  it("never asks the browser for a date or a time: the app draws its own", () => {
    const screens = [
      ...calendar,
      ...["settings/calendar", "todos/pickers", "todos/task-page/schedule"].flatMap((dir) => sourcesIn(path.join(ROUTES, dir)).map((file) => [path.relative(ROUTES, file), readFileSync(file, "utf8")] as const)),
    ]
    expect(screens.length).toBeGreaterThan(80)
    for (const [file, source] of screens) expect(source.match(/type=(?:\{\s*)?["'`](?:date|time|datetime-local|month|week)["'`]/g) ?? [], file).toEqual([])
  })

  it("never says that it is loading (rule 13)", () => {
    for (const [file, source] of calendar) expect(source, file).not.toMatch(/Loading the calendar|Loading calendar/)
  })
})
