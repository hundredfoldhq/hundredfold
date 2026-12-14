// @vitest-environment node
import path from "node:path"

import { ESLint, Linter } from "eslint"
import { describe, expect, it } from "vitest"

/* The repository's own lint config decides the rule's options for a path inside the web app, as `pnpm lint`
   applies them; the fixture is code given as text, so no file on disk trips the real lint run. It is linted with
   that one rule alone: the typed parser the config uses refuses a file that is not in a tsconfig. */
const ROOT = path.resolve(__dirname, "../../../../../..")
const eslint = new ESLint({ cwd: ROOT })
const linter = new Linter({ configType: "flat" })

async function restricted(file: string, code: string): Promise<string[]> {
  const config = await eslint.calculateConfigForFile(path.join(ROOT, file))
  const rule = config.rules?.["no-restricted-imports"]
  if (!rule) return []
  const messages = linter.verify(code, [{ files: ["**/*.tsx"], rules: { "no-restricted-imports": rule } }], file)
  expect(messages.filter((m) => m.fatal)).toEqual([])
  return messages.filter((m) => m.ruleId === "no-restricted-imports").map((m) => m.message)
}

const DIALOG = 'import { Dialog } from "react-aria-components/Dialog"\nexport const D = Dialog\n'
const BARREL = 'import { Dialog } from "react-aria-components"\nexport const D = Dialog\n'

describe("React Aria's components outside components/ui", () => {
  it("are refused by deep path", async () => {
    expect(await restricted("packages/web/src/routes/fixture-page.tsx", DIALOG)).toEqual([
      expect.stringContaining("Only `src/components/ui` imports React Aria's components"),
    ])
  })

  it("are refused by the package entry", async () => {
    expect(await restricted("packages/web/src/components/chat/fixture-pane.tsx", BARREL)).toHaveLength(1)
  })

  it("are allowed inside components/ui", async () => {
    expect(await restricted("packages/web/src/components/ui/fixture-dialog.tsx", DIALOG)).toEqual([])
  })
})
