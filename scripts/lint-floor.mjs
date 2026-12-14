// The logic behind `scripts/lint-baseline.mjs`: what the grandfather file should
// hold, whether it only shrinks, and whether any source file excuses itself.
import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"

export const BASELINE = "lint-baseline.json"
const LEGACY_BASELINE = "eslint-baseline.json"
const LEGACY_RULES = {
  "@typescript-eslint/no-floating-promises": "typescript/no-floating-promises",
  "@typescript-eslint/no-unused-vars": "no-unused-vars",
}

const INSTRUCTIONS =
  "Every entry is code that predates the lint floor, exempt from exactly the rules listed. " +
  "To leave the list: split the function at its seams into named helpers, give the branchy part its own " +
  "function with an early return per case, hoist a nested loop or condition into a helper so the body reads " +
  "flat, group related parameters into one options object, await the promise or hand it to `void`. Then run " +
  "`node scripts/lint-baseline.mjs` and commit the shrunken file. Add nothing here by hand — inline " +
  "lint directive comments are rejected outright, so this file is the only suppression channel, and " +
  "it is meant to shrink."

// The import boundary is not grandfathered: the plain lint run fails on it.
const UNBASELINED = new Set(["no-restricted-imports"])

/** `eslint(max-depth)` → `max-depth`, `typescript(no-x)` → `typescript/no-x`. */
function ruleId(code) {
  const match = /^([\w-]+)\((.+)\)$/.exec(code ?? "")
  if (!match) return undefined
  return match[1] === "eslint" ? match[2] : `${match[1]}/${match[2]}`
}

/** File → sorted rules. A diagnostic that is no rule of ours (a parse or program
 *  error) throws, since a file that was not linted would read as a clean one. */
export function filesFromDiagnostics(diagnostics, cappedRules) {
  const capped = new Set(cappedRules)
  const found = new Map()
  for (const { code, filename, message } of diagnostics) {
    const rule = ruleId(code)
    if (rule && UNBASELINED.has(rule)) continue
    if (!rule || !capped.has(rule)) throw new Error(`${filename}: ${message} (not a lint floor finding)`)
    const file = filename.split(path.sep).join("/")
    found.set(file, (found.get(file) ?? new Set()).add(rule))
  }
  return Object.fromEntries([...found.keys()].sort().map((file) => [file, [...found.get(file)].sort()]))
}

export function renderBaseline(files) {
  return `${JSON.stringify({ _instructions: INSTRUCTIONS, files }, null, 2)}\n`
}

/** The `file: rule` pairs of `files` that `other` does not have. */
export function pairsMissingFrom(files, other) {
  return Object.entries(files).flatMap(([file, rules]) =>
    rules.filter((rule) => !other[file]?.includes(rule)).map((rule) => `${file}: ${rule}`),
  )
}

export function staleness(committedText, measured) {
  const committed = JSON.parse(committedText).files
  const stale = pairsMissingFrom(committed, measured)
  const unlisted = pairsMissingFrom(measured, committed)
  const problems = [
    ...stale.map((pair) => `stale entry, a fix landed, so shrink the file: ${pair}`),
    ...unlisted.map((pair) => `violation the baseline does not list: ${pair}`),
  ]
  if (problems.length > 0) return problems
  if (committedText.replaceAll("\r\n", "\n") === renderBaseline(measured)) return []
  return [`${BASELINE} is not as generated`]
}

/** Entries the base did not have. `renames` maps a base path to its path now. */
export function growth(committed, base, renames) {
  const moved = Object.fromEntries(Object.entries(base).map(([file, rules]) => [renames.get(file) ?? file, rules]))
  return pairsMissingFrom(committed, moved).map((pair) => `new entry, but the baseline only shrinks: ${pair}`)
}

export function git(root, ...args) {
  return execFileSync("git", args, { cwd: root, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 })
}

function fileAt(root, rev, file) {
  if (git(root, "ls-tree", "--name-only", rev, "--", file).trim() === "") return undefined
  return JSON.parse(git(root, "show", `${rev}:${file}`)).files
}

/** The grandfather list at `rev`, from before the move to oxlint if need be. */
export function baselineAt(root, rev) {
  const current = fileAt(root, rev, BASELINE)
  if (current) return current
  const legacy = fileAt(root, rev, LEGACY_BASELINE)
  if (!legacy) throw new Error(`neither ${BASELINE} nor ${LEGACY_BASELINE} exists at ${rev}`)
  const renamed = Object.entries(legacy).map(([file, rules]) => [file, rules.map((rule) => LEGACY_RULES[rule] ?? rule)])
  return Object.fromEntries(renamed)
}

export function renamesSince(root, rev) {
  // `-l0`: no rename limit, or a large change would report moves as new files.
  const fields = git(root, "diff", "-z", "-M", "-l0", "--name-status", "--diff-filter=R", rev).split("\0")
  const renames = new Map()
  for (let at = 0; at + 2 < fields.length; at += 3) renames.set(fields[at + 1], fields[at + 2])
  return renames
}

// What oxlint takes for a directive: a comment that opens with one. The pattern
// does not match its own source.
const DIRECTIVE = /\/[/*][\s\u0085]*(?:oxlint|eslint)-(?:disable|enable)/g

export function directiveLines(source) {
  return [...source.matchAll(DIRECTIVE)].map((match) => source.slice(0, match.index).split("\n").length)
}

// oxlint lints dot files and directories, which `matchesGlob` never matches
// through a wildcard, so each leading dot is masked for the comparison.
function inTrees(file, trees) {
  const visible = file.replace(/(^|\/)\./g, "$1_")
  return trees.some((tree) => path.posix.matchesGlob(visible, tree))
}

/** The tracked or addable files of `trees` that are on disk: what the lint floor
 *  judges. Tracked means tracked: an ignore file does not take one out. */
function floorFiles(root, trees) {
  const listed = git(root, "ls-files", "-z", "--cached", "--others", "--exclude-standard").split("\0")
  return listed.filter((file) => file && inTrees(file, trees) && existsSync(path.join(root, file)))
}

/** `file:line` of every directive comment in the tracked or addable files of `trees`. */
export function directivesIn(root, trees) {
  return floorFiles(root, trees)
    .flatMap((file) => directiveLines(readFileSync(path.join(root, file), "utf8")).map((line) => `${file}:${line}`))
}

/**
 * Files of `trees` that oxlint did not lint (`linted`, the paths it walked) and
 * that no pattern of the config's `ignores` excuses. oxlint also skips what
 * `.gitignore`, `.eslintignore` and `.git/info/exclude` list, which ESLint never
 * did, so an ignore file would otherwise be a second suppression channel.
 */
export function unlintedIn(root, trees, ignores, linted) {
  const seen = new Set([...linted].map((file) => file.split(path.sep).join("/")))
  return floorFiles(root, trees).filter((file) => !seen.has(file) && !inTrees(file, ignores))
}
