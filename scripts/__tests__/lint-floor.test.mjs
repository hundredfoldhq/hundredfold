import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, describe, it } from "node:test"

import {
  baselineAt,
  directiveLines,
  directivesIn,
  filesFromDiagnostics,
  git,
  growth,
  renamesSince,
  renderBaseline,
  staleness,
  unlintedIn,
} from "../lint-floor.mjs"

const RULES = ["max-depth", "typescript/no-floating-promises", "no-unused-vars"]
// Assembled, so that this file does not hold a directive comment of its own.
const DISABLE = ["oxlint", "disable"].join("-")
const ESLINT_DISABLE = ["eslint", "disable"].join("-")

const temporary = []
afterEach(() => {
  for (const dir of temporary.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function write(root, file, text) {
  mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
  writeFileSync(path.join(root, file), text)
}

function repository(files) {
  const root = mkdtempSync(path.join(tmpdir(), "lint-floor-"))
  temporary.push(root)
  git(root, "init", "--quiet")
  for (const [file, text] of Object.entries(files)) write(root, file, text)
  git(root, "add", "--all")
  // A tree serves as the base here: a commit would need a git identity.
  return { root, base: git(root, "write-tree").trim() }
}

describe("filesFromDiagnostics", () => {
  it("records each file's rules once, sorted, under the config's rule names", () => {
    const found = filesFromDiagnostics(
      [
        { code: "typescript(no-floating-promises)", filename: "b.ts" },
        { code: "eslint(max-depth)", filename: "b.ts" },
        { code: "eslint(max-depth)", filename: "b.ts" },
        { code: "eslint(no-unused-vars)", filename: "a.ts" },
        { code: "eslint(no-restricted-imports)", filename: "c.ts" },
      ],
      RULES,
    )
    assert.deepEqual(Object.entries(found), [
      ["a.ts", ["no-unused-vars"]],
      ["b.ts", ["max-depth", "typescript/no-floating-promises"]],
    ])
  })

  it("throws on a parse error instead of reading the file as clean", () => {
    assert.throws(() => filesFromDiagnostics([{ message: "Expected `}`", filename: "a.ts" }], RULES), /Expected/)
    assert.throws(() => filesFromDiagnostics([{ code: "eslint(eqeqeq)", filename: "a.ts" }], RULES), /a\.ts/)
  })
})

describe("staleness", () => {
  const measured = { "a.ts": ["max-depth"] }

  it("passes the generated file, whatever its line endings", () => {
    assert.deepEqual(staleness(renderBaseline(measured), measured), [])
    assert.deepEqual(staleness(renderBaseline(measured).replaceAll("\n", "\r\n"), measured), [])
  })

  it("rejects a stale entry", () => {
    const committed = renderBaseline({ "a.ts": ["max-depth", "no-unused-vars"] })
    assert.match(staleness(committed, measured).join(), /stale entry.*a\.ts: no-unused-vars/)
  })

  it("rejects a violation that is not listed", () => {
    assert.match(staleness(renderBaseline({}), measured).join(), /does not list: a\.ts: max-depth/)
  })

  it("rejects a hand-edited file with the same entries", () => {
    const edited = JSON.stringify({ files: measured })
    assert.match(staleness(edited, measured).join(), /not as generated/)
  })
})

describe("growth", () => {
  const base = { "old.ts": ["max-depth"] }

  it("lets the list shrink and follows a rename", () => {
    assert.deepEqual(growth({}, base, new Map()), [])
    assert.deepEqual(growth({ "new.ts": ["max-depth"] }, base, new Map([["old.ts", "new.ts"]])), [])
  })

  it("rejects a new file, and a new rule for a listed one", () => {
    assert.equal(growth({ "new.ts": ["max-depth"] }, base, new Map()).length, 1)
    assert.match(growth({ "old.ts": ["max-depth", "no-unused-vars"] }, base, new Map()).join(), /no-unused-vars/)
  })
})

describe("the base", () => {
  const legacy = JSON.stringify({ files: { "a.ts": ["@typescript-eslint/no-floating-promises", "max-depth"] } })

  it("reads the ESLint baseline under its new rule names", () => {
    const { root, base } = repository({ "eslint-baseline.json": legacy })
    assert.deepEqual(baselineAt(root, base), { "a.ts": ["typescript/no-floating-promises", "max-depth"] })
  })

  it("prefers lint-baseline.json", () => {
    const current = renderBaseline({ "b.ts": ["max-depth"] })
    const { root, base } = repository({ "eslint-baseline.json": legacy, "lint-baseline.json": current })
    assert.deepEqual(baselineAt(root, base), { "b.ts": ["max-depth"] })
  })

  it("refuses a base with no grandfather list, and an unknown one", () => {
    const { root, base } = repository({ "a.txt": "a" })
    assert.throws(() => baselineAt(root, base), /neither/)
    assert.throws(() => baselineAt(root, "no-such-ref"))
  })

  it("reports a moved file as a rename", () => {
    const { root, base } = repository({ "src/old.ts": "export const kept = 1\n" })
    renameSync(path.join(root, "src/old.ts"), path.join(root, "src/new.ts"))
    git(root, "add", "--all")
    assert.deepEqual([...renamesSince(root, base)], [["src/old.ts", "src/new.ts"]])
  })
})

describe("directive comments", () => {
  it("are found in every form oxlint honours, with their line", () => {
    const forms = [`// ${DISABLE}`, `x() // ${DISABLE}-line max-depth`, `/* ${DISABLE} */`, `{/*${ESLINT_DISABLE}*/}`]
    for (const form of forms) assert.deepEqual(directiveLines(`\n${form}\n`), [2], form)
    assert.deepEqual(directiveLines(`/*\n  ${DISABLE} max-depth\n*/`), [1])
    assert.deepEqual(directiveLines(`// ${["oxlint", "enable"].join("-")}`), [1])
  })

  it("leaves prose that only names one", () => {
    assert.deepEqual(directiveLines(`// never write ${DISABLE} here\n`), [])
  })

  it("are searched for in the linted trees, untracked files included", () => {
    const { root } = repository({ "scripts/a.mjs": `// ${DISABLE}\n`, "docs/b.mjs": `// ${DISABLE}\n` })
    write(root, "scripts/deep/c.mjs", `\n// ${DISABLE}\n`)
    assert.deepEqual(directivesIn(root, ["scripts/**/*.mjs"]).sort(), ["scripts/a.mjs:1", "scripts/deep/c.mjs:2"])
  })

  it("are searched for in dot files and directories, which oxlint lints too", () => {
    const { root } = repository({ "scripts/.hidden/a.mjs": `// ${DISABLE}\n`, "scripts/.b.mjs": `// ${DISABLE}\n` })
    const found = directivesIn(root, ["scripts/**/*.mjs"]).sort()
    assert.deepEqual(found, ["scripts/.b.mjs:1", "scripts/.hidden/a.mjs:1"])
  })
})

describe("ignore files", () => {
  it("cannot take a tracked file out of the lint", () => {
    const { root } = repository({ "scripts/a.mjs": "", "scripts/hidden/b.mjs": "", "scripts/hidden/.gitignore": "*.mjs\n" })
    git(root, "add", "--force", "scripts/hidden/b.mjs")
    // What oxlint walks when it honours that .gitignore.
    assert.deepEqual(unlintedIn(root, ["scripts/**/*.mjs"], [], ["scripts/a.mjs"]), ["scripts/hidden/b.mjs"])
    assert.deepEqual(unlintedIn(root, ["scripts/**/*.mjs"], [], ["scripts/a.mjs", "scripts/hidden/b.mjs"]), [])
  })

  it("leaves a file the config's own ignorePatterns skip", () => {
    const { root } = repository({ "scripts/a.mjs": "", "scripts/dist/b.mjs": "" })
    assert.deepEqual(unlintedIn(root, ["scripts/**/*.mjs"], ["**/dist/**"], ["scripts/a.mjs"]), [])
  })

  it("are switched off wherever the lint runs", () => {
    const root = path.join(import.meta.dirname, "..", "..")
    const lint = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")).scripts.lint
    assert.match(lint, /oxlint [^&]*--no-ignore=vcs,cli/)
    assert.match(readFileSync(path.join(root, "scripts", "lint-baseline.mjs"), "utf8"), /"--no-ignore=vcs,cli"/)
  })
})
