import { execFileSync } from "node:child_process"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { compareSemver, isStrictSemver } from "../../shared/version.js"
import { fillSettings, parseRunConfig } from "../../calendar/runs/config.js"
import { syncTemplateSkills } from "../sync-template-skills.js"

// A home stamped with the release before the newest bundle, upgraded to the
// shipped template. The home is built from the bundle's own base payloads, which
// are the files that release shipped, so this runs against what an install following
// that release really has. Every skill the bundle changes must arrive, and a second
// boot must change nothing. The boot sync only touches skills: the other records
// (CLAUDE.md, calendar.md, docs/) are the operator's own files, so they must come out
// of the upgrade exactly as they went in.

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
const operatorRecords = manifest.files.filter((entry) => !entry.path.startsWith("skills/"))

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

  // A bundle that changes only skills has no operator file to keep.
  it.skipIf(operatorRecords.length === 0)("leaves the operator's own files as they were", () => {
    const home = homeAtBaseVersion()

    upgrade(home)

    for (const entry of operatorRecords) {
      expect(fs.readFileSync(path.join(home, entry.path)), entry.path)
        .toEqual(fs.readFileSync(path.join(bundle, entry.basePayload!)))
    }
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

// The commit main held when installs recorded each bundle's base version: a bundle's base payloads are that commit's template.
const BASE_COMMITS: Record<string, string> = { "0.34.1": "a91e1ded7", "0.34.2": "cd14a9902" }

function commitAvailable(commit: string): boolean {
  try {
    execFileSync("git", ["cat-file", "-e", `${commit}^{commit}`], { stdio: "ignore" })
    return true
  } catch {
    return false
  }
}

const baseCommit = BASE_COMMITS[version]

describe.skipIf(baseCommit === undefined)(`${version} bundle: its base is what a ${manifest.baseVersion} install has`, () => {
  // A shallow checkout may not hold the commit; the hashes in the manifest are still checked by shipped-migration-bundles.
  it.skipIf(baseCommit === undefined || !commitAvailable(baseCommit))(`carries base payloads equal to the template files at the ${manifest.baseVersion} commit`, () => {
    expect(manifest.files.length).toBeGreaterThan(0)
    for (const entry of manifest.files) {
      const shipped = execFileSync("git", ["show", `${baseCommit}:./template/${entry.path}`], { encoding: null })
      expect(fs.readFileSync(path.join(bundle, entry.basePayload!)), entry.path).toEqual(shipped)
    }
  })
})

describe.skipIf(version !== "0.34.1")("0.34.1 bundle: a 0.34.0 calendar.md", () => {
  it("treats a calendar.md without runs.enabled as AI runs on", () => {
    const base = fs.readFileSync(path.join(bundle, "files/base/calendar.md"), "utf8")
    const parsed = parseRunConfig(base)
    expect(parsed.problems).toEqual([])
    expect(parsed.set.runs).not.toHaveProperty("enabled")
    expect(fillSettings(parsed.set).runs).toEqual({ enabled: true, hourly: true })
  })
})
