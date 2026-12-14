#!/usr/bin/env node
// `node scripts/lint-baseline.mjs` regenerates lint-baseline.json: the
// grandfather list of files that predate the lint floor, recorded per file per
// rule. Deterministic: keys and rule names are sorted, paths are POSIX, and
// nothing but violations reaches the output.
//
// `--check [--base <ref>]` writes nothing and fails when the committed file
// differs from the tree, when it has an entry `<ref>` did not (measured from
// their merge base), or when a linted file holds a lint directive comment.
import { spawnSync } from "node:child_process"
import { readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { parseArgs } from "node:util"

import {
  BASELINE,
  baselineAt,
  directivesIn,
  filesFromDiagnostics,
  git,
  growth,
  renamesSince,
  renderBaseline,
  staleness,
  unlintedIn,
} from "./lint-floor.mjs"

// Loaded at run time: a static import of a `.mts` file would need
// `allowImportingTsExtensions` in the tsconfig that checks these scripts.
const config = new URL("../oxlint.config.mts", import.meta.url).href
const { CAPPED_RULES, LINTED, default: CONFIG } = await import(config)

// The same flags `pnpm lint` passes. `--no-ignore=vcs,cli` stops ignore files
// from dropping a file; the config's `ignorePatterns` alone decide what is skipped.
const OXLINT_FLAGS = ["--disable-nested-config", "--no-ignore=vcs,cli"]

const root = fileURLToPath(new URL("..", import.meta.url))
const target = path.join(root, BASELINE)

function measure() {
  const oxlint = path.join(root, "node_modules/oxlint/bin/oxlint")
  const args = [oxlint, "-c", "oxlint.measure.config.mts", ...OXLINT_FLAGS, "--format=json"]
  const run = spawnSync(process.execPath, args, { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })
  // 1 means findings, which are what is being measured.
  if (run.status !== 0 && run.status !== 1) throw new Error(`oxlint did not run: ${run.error ?? run.stderr}`)
  let report
  try {
    report = JSON.parse(run.stdout)
  } catch {
    throw new Error(`oxlint did not report:\n${run.stdout}${run.stderr}`)
  }
  return filesFromDiagnostics(report.diagnostics, CAPPED_RULES)
}

/** The paths oxlint walks under the real config and flags, without linting them. */
function walked() {
  const oxlint = path.join(root, "node_modules/oxlint/bin/oxlint")
  const args = [oxlint, "-c", "oxlint.config.mts", ...OXLINT_FLAGS, "--debug=files"]
  const run = spawnSync(process.execPath, args, { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })
  if (run.status !== 0) throw new Error(`oxlint did not list its files: ${run.error ?? run.stderr}`)
  return run.stdout.split(/\r?\n/).filter(Boolean)
}

function unlintedProblems() {
  return unlintedIn(root, LINTED, CONFIG.ignorePatterns, walked()).map(
    (file) =>
      `${file}: in the linted trees, but oxlint did not lint it. Only the config's ignorePatterns may skip a ` +
      "file: no ignore file (.gitignore, .eslintignore, .git/info/exclude) takes one out of the lint floor.",
  )
}

function ratchet(ref, committed) {
  const rev = git(root, "merge-base", ref, "HEAD").trim()
  return growth(committed, baselineAt(root, rev), renamesSince(root, rev))
}

function directiveProblems() {
  return directivesIn(root, LINTED).map(
    (at) =>
      `${at}: lint directive comments are not allowed. ${BASELINE} is the only suppression channel, ` +
      "so that no file can excuse itself: change the code instead.",
  )
}

function check(base) {
  const text = readFileSync(target, "utf8")
  const problems = [
    ...directiveProblems(),
    ...unlintedProblems(),
    ...staleness(text, measure()),
    ...(base ? ratchet(base, JSON.parse(text).files) : []),
  ]
  for (const problem of problems) console.error(problem)
  if (problems.length === 0) return console.log(`lint floor: ${BASELINE} matches the tree`)
  console.error(`\nlint floor: ${problems.length} problem(s). Regenerate with \`node scripts/lint-baseline.mjs\`.`)
  process.exitCode = 1
}

function regenerate() {
  const files = measure()
  writeFileSync(target, renderBaseline(files))
  const exemptions = Object.values(files).reduce((total, rules) => total + rules.length, 0)
  console.log(`${BASELINE}: ${Object.keys(files).length} files, ${exemptions} file+rule exemptions`)
}

const { values } = parseArgs({ options: { check: { type: "boolean" }, base: { type: "string" } } })
if (values.base !== undefined && !(values.check && values.base)) throw new Error("--base takes a ref, with --check")
if (values.check) check(values.base)
else regenerate()
