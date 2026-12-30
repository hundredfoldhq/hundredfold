/** `pnpm typecheck` drops what tsc reports inside the editor's own files, and nothing else. */
import { describe, expect, it } from 'vitest'
import { ownDiagnostics } from '../../../scripts/typecheck.mjs'

const theirs = "../../node_modules/.pnpm/@blocksuite+std@0.22.4/node_modules/@blocksuite/std/src/a.ts(1,1): error TS2729: Property 'a' is used before its initialization."
const ours = "src/lib/notes-editor/mount.ts(2,3): error TS2322: Type 'string' is not assignable to type 'number'."

describe('the typecheck filter', () => {
  it('drops an error inside the editor, with the lines that explain it', () => {
    expect(ownDiagnostics(`${theirs}\n  its explanation\n`)).toEqual([])
  })

  it('keeps our errors, one that names an editor type included', () => {
    const mentions = `${ours}\n  Type 'import(".../node_modules/@blocksuite/store/src/a").Store' is wrong.`
    expect(ownDiagnostics(`${theirs}\n${mentions}\n`)).toEqual([mentions])
  })

  it('keeps errors from any other package, and ones with no file', () => {
    const other = 'node_modules/other/index.ts(1,1): error TS1005: ; expected.'
    const config = "error TS5023: Unknown compiler option 'x'."
    expect(ownDiagnostics(`${other}\n${config}`)).toEqual([other, config])
  })
})
