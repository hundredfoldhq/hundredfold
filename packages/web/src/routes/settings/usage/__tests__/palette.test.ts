import { readFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"

const GLOBALS = readFileSync(path.resolve(__dirname, "../../../globals.css"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "")

/** The `--viz-*` tokens a theme block declares. */
function vizTokens(theme: "light" | "dark"): Record<string, string> {
  const block = [...GLOBALS.matchAll(/\[data-theme="(light|dark)"\]\s*\{([^}]*)\}/g)].filter((m) => m[1] === theme && m[2]!.includes("--viz-"))
  expect(block, `a ${theme} block of chart tokens`).toHaveLength(1)
  return Object.fromEntries([...block[0]![2]!.matchAll(/(--viz-[a-z-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]))
}

/**
 * The chart colours are the data-viz palette's first slots, in their validated order, each theme in its own steps:
 * the four token kinds are slots 1 to 4, sessions slot 5, and the message pair slots 6 and 7. The validator
 * (scripts/validate_palette.js, run against white and #18181b, the two --surface values) passed each set; this holds
 * the stylesheet to exactly those values, so a "small" colour tweak is a re-validation and not a drive-by edit.
 */
const LIGHT = { "--viz-input": "#257de0", "--viz-output": "#f47230", "--viz-cache-read": "#00b894", "--viz-cache-write": "#f2a600", "--viz-sessions": "#ee7fac", "--viz-active": "#257de0", "--viz-to-agents": "#008a17", "--viz-from-agents": "#6a4ce2" }
const DARK = { "--viz-input": "#338ced", "--viz-output": "#e76624", "--viz-cache-read": "#00a888", "--viz-cache-write": "#d28e05", "--viz-sessions": "#e24d8b", "--viz-active": "#338ced", "--viz-to-agents": "#0aac23", "--viz-from-agents": "#9887ef" }

describe("the chart palette", () => {
  it("is the validated light set, as plain colours (globals.css has no light-dark())", () => {
    expect(vizTokens("light")).toEqual(LIGHT)
  })

  it("is the validated dark set", () => {
    expect(vizTokens("dark")).toEqual(DARK)
  })

  it("declares the same tokens in both themes, so no chart is uncoloured in one", () => {
    expect(Object.keys(vizTokens("light")).sort()).toEqual(Object.keys(vizTokens("dark")).sort())
  })
})
