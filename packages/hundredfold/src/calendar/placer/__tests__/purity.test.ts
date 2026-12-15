/** The placer is a function of its arguments (plan §2). Reading the source is the only way to hold that. */

import fs from "node:fs"
import { fileURLToPath } from "node:url"

import { describe, expect, it } from "vitest"

const directory = fileURLToPath(new URL("..", import.meta.url))
/** The calendar's zone and day helpers: the one file outside the placer it may use, and held to the same rule. */
const SHARED = "../time.js"
const sources = [...fs.readdirSync(directory).filter((name) => name.endsWith(".ts")), "../time.ts"]

describe("placer purity", () => {
  it.each(sources)("%s imports only the placer and reads no clock", (name) => {
    const source = fs.readFileSync(`${directory}/${name}`, "utf8")
    const imports = [...source.matchAll(/\bfrom\s+"([^"]+)"/g)].map((match) => match[1])
    const allowed = name === "../time.ts" ? [] : imports.filter((target) => target.startsWith("./") || target === SHARED)
    expect(imports).toEqual(allowed)
    expect(source).not.toMatch(/Date\.now\(|new Date\(\)|process\.env/)
  })

  it.each(sources.filter((name) => name !== "../time.ts"))("%s does not read the host's zone", (name) => {
    expect(fs.readFileSync(`${directory}/${name}`, "utf8")).not.toContain("hostTimeZone")
  })
})
