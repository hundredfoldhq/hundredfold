import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { createRequire } from "node:module"
import path from "node:path"

import postcss from "postcss"
import { describe, expect, it } from "vitest"

import { contrast, hex, resolve, type Tokens } from "./css-colour"

const SRC = path.resolve(__dirname, "../..")
const ROUTES = path.join(SRC, "routes")
const require = createRequire(import.meta.url)
const HEROUI = path.dirname(require.resolve("@heroui/styles/package.json"))

const read = (file: string) => readFileSync(file, "utf8")
const GLOBALS = read(path.join(ROUTES, "globals.css"))
const APP = read(path.join(ROUTES, "app.css"))
const HEROUI_VARIABLES = read(path.join(HEROUI, "dist/themes/default/variables.css"))

/** The glass identity and the bridge it was drawn through. */
const RETIRED = ["heroui-bridge.css", "heroui-glass.css", "glass-identity.css", "heroui-theme-restore.css", "glass-chat.css"]

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const full = path.join(dir, name)
    if (statSync(full).isDirectory()) return name === "node_modules" ? [] : sources(full)
    return /\.(tsx?|css)$/.test(name) ? [full] : []
  })
}

describe("the retired stylesheets", () => {
  it.each(RETIRED)("%s is gone", (file) => {
    const where = file === "glass-chat.css" ? path.join(ROUTES, "chat", file) : path.join(ROUTES, file)
    expect(existsSync(where)).toBe(false)
  })

  it("are imported nowhere", () => {
    const importer = new RegExp(`(?:import\\s+|@import\\s+|from\\s+)["'][^"']*(?:${RETIRED.map((f) => f.replace(".", "\\.")).join("|")})["']`)
    const offenders = sources(SRC).filter((file) => importer.test(read(file)))
    expect(offenders.map((file) => path.relative(SRC, file))).toEqual([])
  })
})

describe("app.css", () => {
  const imports = [...APP.matchAll(/@import\s+["']([^"']+)["']/g)].map((m) => m[1])

  it("imports HeroUI's default theme (its theme map, then its variables) after globals.css, and not its variants", () => {
    expect(imports.indexOf("@heroui/styles/themes/default")).toBeGreaterThan(imports.indexOf("./globals.css"))
    // The entry imports the theme map and then the variables, in that order.
    const entry = read(path.join(HEROUI, "dist/themes/default/index.css"))
    expect(entry.indexOf("../shared/theme.css")).toBeGreaterThan(-1)
    expect(entry.indexOf("./variables.css")).toBeGreaterThan(entry.indexOf("../shared/theme.css"))
    expect(imports.some((file) => file.includes("variants"))).toBe(false)
  })

  it("puts the radius names back after HeroUI's theme map", () => {
    const putBack = APP.match(/@theme inline\s*\{([^}]*)\}/)?.[1] ?? ""
    for (const step of ["sm", "md", "lg", "xl", "2xl"]) expect(putBack).toContain(`--radius-${step}: var(--radius-${step})`)
    // globals.css defines 2xl, so a Tailwind value for it here would only be a name it never takes.
    const tailwind = APP.match(/@theme\s*\{([^}]*)\}/)?.[1] ?? ""
    expect(tailwind).not.toContain("--radius-2xl")
  })
})

/* D2's premise: HeroUI keys its dark values on the attribute the app sets, so dark mode stays on data-theme. If an
   upgrade moves them to prefers-color-scheme, this fails and the values have to be copied into globals.css. */
it("HeroUI's installed theme keys dark on [data-theme=\"dark\"], not on the OS scheme", () => {
  expect(HEROUI_VARIABLES).toMatch(/\[data-theme="dark"\][^{]*\{[^}]*--background:/)
  expect(HEROUI_VARIABLES).not.toContain("prefers-color-scheme")
})

type Scheme = "light" | "dark"
const SCHEMES: Scheme[] = ["light", "dark"]

/** Whether a selector list applies to <html data-theme=scheme> (no descendant, no media query). */
function appliesTo(selector: string, scheme: Scheme): boolean {
  return selector.split(",").some((part) => {
    const s = part.trim()
    return s === ":root" || s === "[data-theme]" || s === `[data-theme="${scheme}"]` || s === `html[data-theme="${scheme}"]` || s === `.${scheme}`
  })
}

/** The custom properties <html data-theme=scheme> ends with: HeroUI's (layered, so first), then globals.css
 *  (unlayered, so it wins), each in source order. `inside` adds a descendant context (the routed sheet). */
function tokens(scheme: Scheme, inside?: string): Tokens {
  const out: Tokens = new Map()
  for (const css of [HEROUI_VARIABLES, GLOBALS]) {
    postcss.parse(css).walkRules((rule) => {
      if (rule.parent?.type === "atrule" && (rule.parent as postcss.AtRule).name === "media") return
      if (!appliesTo(rule.selector, scheme) && rule.selector !== inside) return
      rule.walkDecls(/^--/, (decl) => {
        out.set(decl.prop, decl.value)
      })
    })
  }
  return out
}

const AA = 4.5

describe.each(SCHEMES)("the %s palette", (scheme) => {
  const t = tokens(scheme)
  const sheet = tokens(scheme, '[data-shell="sheet"]')
  const colour = (name: string, from: Tokens = t) => resolve(`var(${name})`, from)
  const canvas = colour("--background")
  const GROUNDS = ["--background", "--surface", "--surface-secondary", "--overlay", "--bg", "--bg-secondary", "--bg-tertiary"]
  const INK = [
    "--text-primary",
    "--text-secondary",
    "--text-tertiary",
    // Timestamps, counts and hints are text too, so the faintest ink is held to AA as well.
    "--text-quaternary",
    "--accent",
    "--accent-soft-foreground",
    "--system-blue",
    "--system-indigo",
    "--system-purple",
    "--system-green",
    "--system-red",
    "--system-orange",
    "--system-yellow",
  ]

  it("defines every product token as a colour", () => {
    for (const name of [...INK, ...GROUNDS, "--fill-primary", "--fill-secondary", "--fill-tertiary", "--fill-quaternary", "--separator", "--separator-opaque", "--scrim", "--accent-fill", "--accent-contrast", "--danger-fill", "--material-thick", "--material-thick-opaque", "--code-bg"]) {
      expect(() => colour(name), name).not.toThrow()
    }
  })

  it.each(INK)("%s reads as text on every ground at AA", (ink) => {
    for (const ground of GROUNDS) {
      expect(contrast(colour(ink), colour(ground), canvas), `${ink} on ${ground}`).toBeGreaterThanOrEqual(AA)
    }
  })

  it("puts the accent's own text on the accent at AA, and accent text on its soft fill", () => {
    expect(contrast(colour("--accent-contrast"), colour("--accent"), canvas)).toBeGreaterThanOrEqual(AA)
    // Text on the accent's soft fill is the soft foreground: the accent itself falls short there on the raised grounds.
    for (const ground of GROUNDS) {
      expect(contrast(colour("--accent-soft-foreground"), colour("--accent-fill"), colour(ground)), `on the fill over ${ground}`).toBeGreaterThanOrEqual(AA)
    }
  })

  it("keeps the xterm palette on the sheet, the ink, the accent and the state colours", () => {
    const term = read(path.join(SRC, "components/cli-terminal.tsx"))
    const palette = term.slice(term.indexOf(`XTERM_THEME_${scheme.toUpperCase()}: ITheme = {`)).split("};")[0]
    const hexOf = (name: string) => hex(colour(name))
    expect(palette).toContain(`background: "${hexOf("--surface")}"`)
    expect(palette).toContain(`foreground: "${hexOf("--foreground")}"`)
    expect(palette).toContain(`cursor: "${hexOf("--accent")}"`)
    expect(palette).toContain(`brightBlack: "${hexOf("--muted")}"`)
    for (const [ansi, name] of [["red", "--system-red"], ["green", "--system-green"], ["yellow", "--system-yellow"], ["blue", "--system-blue"], ["magenta", "--system-purple"]]) {
      expect(palette, ansi).toContain(`${ansi}: "${hexOf(name)}"`)
    }
  })

  it("makes the sheet the page colour inside it, so sticky headers and scrims match it", () => {
    expect(resolve("var(--bg)", sheet)).toEqual(colour("--surface"))
    expect(resolve("var(--material-thick-opaque)", sheet)).toEqual(colour("--surface"))
  })
})

describe("the palette's shape", () => {
  it("leaves the light/dark split to HeroUI: no light-dark() and no prefers-color-scheme in globals.css", () => {
    const code = GLOBALS.replace(/\/\*[\s\S]*?\*\//g, "")
    expect(code).not.toContain("light-dark(")
    expect(code).not.toContain("prefers-color-scheme")
  })

  it("keeps nothing that blurs", () => {
    const code = GLOBALS.replace(/\/\*[\s\S]*?\*\//g, "")
    expect(code).not.toMatch(/backdrop-filter\s*:\s*(?!none|var\(--glass-blur)/)
    expect(tokens("light").get("--glass-blur")).toBe("none")
    expect(tokens("light").get("--glass-live")).toBe("0")
  })

  it("uses Hero's radii, 8 / 12 / 16 / 24px", () => {
    const t = tokens("light")
    expect(["sm", "md", "lg", "xl"].map((step) => t.get(`--radius-${step}`))).toEqual(["8px", "12px", "16px", "24px"])
  })

  it("sizes type on Hero's six steps, 12 / 14 / 16 / 18 / 22 / 28px, each times the Text size setting", () => {
    const sizes = [...GLOBALS.matchAll(/--text-[a-z0-9-]+(?<!line-height|letter-spacing):\s*calc\(([\d.]+)rem \* var\(--text-scale\)\)/g)].map((m) => Number(m[1]) * 16)
    expect(sizes.length).toBeGreaterThan(10)
    expect([...new Set(sizes)].sort((a, b) => a - b)).toEqual([12, 14, 16, 18, 22, 28])
  })

  it("draws one focus ring from --focus for what the keyboard reaches", () => {
    expect(GLOBALS).toMatch(/:focus-visible[^{]*\{\s*outline: 2px solid var\(--focus\);\s*outline-offset: 2px;/)
  })
})

/** The components U1a owns (plan.md, Units table). Glass at every other call site is U1b's to rename. */
const U1A_COMPONENTS = [
  ...sources(path.join(SRC, "components/ui")).filter((file) => !file.endsWith("image-lightbox.tsx")),
  ...sources(path.join(SRC, "components/stt")),
  ...sources(path.join(ROUTES, "auto-dispatch")),
  path.join(SRC, "components/global-search.tsx"),
  path.join(SRC, "components/cli-terminal.tsx"),
  path.join(ROUTES, "cron/page.tsx"),
  path.join(ROUTES, "todos/todo-filter-sheet.tsx"),
  path.join(ROUTES, "todos/todo-filter-sheet-lazy.tsx"),
].filter((file) => file.endsWith(".tsx") && !file.includes("__tests__"))

describe("U1a's components", () => {
  it("draw on HeroUI's surfaces, with no glass class or glass token", () => {
    const offenders = U1A_COMPONENTS.flatMap((file) =>
      read(file)
        .split("\n")
        .map((line, index) => [index + 1, line] as const)
        .filter(([, line]) => /\bglass-|--glass-/.test(line))
        .map(([line]) => `${path.relative(SRC, file)}:${line}`),
    )
    expect(offenders).toEqual([])
  })
})
