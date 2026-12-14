/** The placer is a function of its arguments (plan §2). Reading the source is the only way to hold that. */

import fs from "node:fs"
import { fileURLToPath } from "node:url"

import { describe, expect, it } from "vitest"

const directory = fileURLToPath(new URL("..", import.meta.url))
const sources = fs.readdirSync(directory).filter((name) => name.endsWith(".ts"))

describe("placer purity", () => {
  it.each(sources)("%s imports only the placer and reads no clock", (name) => {
    const source = fs.readFileSync(`${directory}/${name}`, "utf8")
    const imports = [...source.matchAll(/\bfrom\s+"([^"]+)"/g)].map((match) => match[1])
    expect(imports.filter((target) => !target.startsWith("./"))).toEqual([])
    expect(source).not.toMatch(/Date\.now\(|new Date\(\)|process\.env/)
  })
})
