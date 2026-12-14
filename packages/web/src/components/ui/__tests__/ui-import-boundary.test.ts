// @vitest-environment node
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { pathToFileURL } from "node:url"

import { afterAll, beforeAll, describe, expect, it } from "vitest"

/* The repository's own lint config decides the rule's options for a path inside the web app, as `pnpm lint`
   applies them. The fixtures are written to a throwaway tree shaped like the repository, so no file in it trips
   the real lint run, and linted there with that config's overrides and without its type-aware rule. */
const ROOT = path.resolve(__dirname, "../../../../../..")
const OXLINT = path.join(ROOT, "node_modules/oxlint/bin/oxlint")

const DIALOG = 'import { Dialog } from "react-aria-components/Dialog"\nexport const D = Dialog\n'
const BARREL = 'import { Dialog } from "react-aria-components"\nexport const D = Dialog\n'
const FIXTURES = {
  "packages/web/src/routes/fixture-page.tsx": DIALOG,
  "packages/web/src/components/chat/fixture-pane.tsx": BARREL,
  "packages/web/src/components/ui/fixture-dialog.tsx": DIALOG,
}

let tree = ""
let reported: { filename: string; code: string; help: string }[] = []

function lint(): string {
  const args = [OXLINT, "-c", "oxlint.config.mjs", "--disable-nested-config", "--format=json"]
  try {
    return execFileSync(process.execPath, args, { cwd: tree, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
  } catch (error) {
    // Findings exit 1, and the report is still on stdout.
    return (error as { stdout: string }).stdout
  }
}

beforeAll(() => {
  tree = mkdtempSync(path.join(tmpdir(), "ui-import-boundary-"))
  const repoConfig = pathToFileURL(path.join(ROOT, "oxlint.config.mts")).href
  writeFileSync(
    path.join(tree, "oxlint.config.mjs"),
    `import { enforcement } from ${JSON.stringify(repoConfig)}\n` +
      `export default { categories: { correctness: "off" }, plugins: [], overrides: enforcement.filter((o) => o.rules["no-restricted-imports"]) }\n`,
  )
  for (const [file, code] of Object.entries(FIXTURES)) {
    mkdirSync(path.dirname(path.join(tree, file)), { recursive: true })
    writeFileSync(path.join(tree, file), code)
  }
  reported = JSON.parse(lint()).diagnostics
}, 60_000)

afterAll(() => rmSync(tree, { recursive: true, force: true }))

function restricted(file: keyof typeof FIXTURES): string[] {
  const found = reported.filter((d) => d.filename.replaceAll("\\", "/") === file)
  expect(found.filter((d) => d.code !== "eslint(no-restricted-imports)")).toEqual([])
  // oxlint carries a restriction's own message as the diagnostic's help.
  return found.map((d) => d.help)
}

describe("React Aria's components outside components/ui", () => {
  it("are refused by deep path", () => {
    expect(restricted("packages/web/src/routes/fixture-page.tsx")).toEqual([
      expect.stringContaining("Only `src/components/ui` imports React Aria's components"),
    ])
  })

  it("are refused by the package entry", () => {
    expect(restricted("packages/web/src/components/chat/fixture-pane.tsx")).toHaveLength(1)
  })

  it("are allowed inside components/ui", () => {
    expect(restricted("packages/web/src/components/ui/fixture-dialog.tsx")).toEqual([])
  })
})
