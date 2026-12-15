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
 * The chart colours are the data-viz palette's first slots, in their validated order, each theme in its own steps (the
 * validator passed each set against white and #18181b, the two --surface values). The values are in globals.css and
 * are changed only by re-running the validator; what is held here is that no theme is left without a token.
 */
describe("the chart palette", () => {
  it("declares the same tokens in both themes, so no chart is uncoloured in one", () => {
    expect(Object.keys(vizTokens("light")).sort()).toEqual(Object.keys(vizTokens("dark")).sort())
    expect(Object.keys(vizTokens("light")).length).toBeGreaterThanOrEqual(8)
  })

  it("gives every token a plain colour (globals.css has no light-dark())", () => {
    for (const theme of ["light", "dark"] as const) {
      for (const value of Object.values(vizTokens(theme))) expect(value).toMatch(/^#[0-9a-f]{6}$/)
    }
  })
})
