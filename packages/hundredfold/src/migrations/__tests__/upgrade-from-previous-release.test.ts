import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { compareSemver, isStrictSemver } from "../../shared/version.js"
import { syncTemplateSkills } from "../sync-template-skills.js"

// A home stamped with the release before the newest bundle, upgraded to the
// shipped template. The home is built from the bundle's own base payloads, which
// are the files that release shipped, so this runs against what an install following
// that release really has. Every skill the bundle changes must arrive, and a second
// boot must change nothing. The boot sync only touches skills: the bundle's other
// records (CLAUDE.md, calendar.md, docs/) are not written by it and are not asserted here.

// Resolved from the package root, as shipped-migration-bundles.test.ts does: TEMPLATE_DIR points at the built layout.
const TEMPLATE_DIR = path.resolve("template")
const migrationsRoot = path.join(TEMPLATE_DIR, "migrations")
const temps: string[] = []

afterEach(() => {
  for (const dir of temps.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

interface ManifestRecord {
  path: string
  operation: "add" | "modify" | "remove"
  basePayload: string | null
  targetPayload: string | null
}

const version = fs.readdirSync(migrationsRoot, { withFileTypes: true })
  .filter((entry) => entry.isDirectory() && isStrictSemver(entry.name))
  .map((entry) => entry.name)
  .sort(compareSemver)
  .at(-1)!
const bundle = path.join(migrationsRoot, version)
const manifest = JSON.parse(fs.readFileSync(path.join(bundle, "manifest.json"), "utf8")) as { baseVersion: string; files: ManifestRecord[] }
const skillRecords = manifest.files.filter((entry) => entry.path.startsWith("skills/") && entry.operation !== "remove")

function homeAtBaseVersion(): string {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "hundredfold-upgrade-"))
  temps.push(home)
  fs.writeFileSync(path.join(home, "config.yaml"), `hundredfold:\n  version: "${manifest.baseVersion}"\n`)
  for (const entry of manifest.files) {
    if (!entry.basePayload) continue
    const destination = path.join(home, entry.path)
    fs.mkdirSync(path.dirname(destination), { recursive: true })
    fs.copyFileSync(path.join(bundle, entry.basePayload), destination)
  }
  return home
}

function snapshot(home: string): Map<string, string> {
  const seen = new Map<string, string>()
  const visit = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const file = path.join(dir, entry.name)
      if (entry.isDirectory()) visit(file)
      else seen.set(path.relative(home, file), fs.readFileSync(file, "utf8"))
    }
  }
  visit(home)
  return seen
}

const upgrade = (home: string) => syncTemplateSkills({ instanceHome: home, templateDir: TEMPLATE_DIR, packageVersion: version })

describe(`a home stamped ${manifest.baseVersion} upgraded to ${version}`, () => {
  it("receives every skill the bundle changes, exactly as the bundle ships it", () => {
    expect(skillRecords.length, "the newest bundle changes no skill; nothing for this upgrade to deliver").toBeGreaterThan(0)
    const home = homeAtBaseVersion()
    for (const entry of skillRecords) {
      const base = entry.basePayload ? fs.readFileSync(path.join(bundle, entry.basePayload), "utf8") : null
      const target = fs.readFileSync(path.join(bundle, entry.targetPayload!), "utf8")
      expect(target, `${entry.path} still holds a template placeholder, so a copy would not match it byte for byte`).not.toContain("{{")
      if (entry.operation === "modify") expect(fs.readFileSync(path.join(home, entry.path), "utf8")).toBe(base)
    }

    const result = upgrade(home)

    for (const entry of skillRecords) {
      expect(fs.readFileSync(path.join(home, entry.path), "utf8"), entry.path)
        .toBe(fs.readFileSync(path.join(bundle, entry.targetPayload!), "utf8"))
      const skill = entry.path.split("/")[1]
      expect(entry.operation === "add" ? result.added : result.updated, `${skill} reported`).toContain(skill)
    }
    expect(fs.readFileSync(path.join(home, "config.yaml"), "utf8")).toContain(`version: "${version}"`)
    expect(result.backupDir).not.toBeNull()
  })

  it("changes nothing on the second boot", () => {
    const home = homeAtBaseVersion()
    upgrade(home)
    const afterFirst = snapshot(home)

    const second = upgrade(home)

    expect(second).toEqual({ added: [], updated: [], removed: [], backupDir: null })
    expect(snapshot(home)).toEqual(afterFirst)
  })
})
