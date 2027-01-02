import { INLINE_ROOT_ATTR } from "@blocksuite/affine/std/inline"
import { afterEach, describe, expect, it, vi } from "vitest"
import { pasteNoteIntoText } from "./note-links"

/** A new line the browser has its caret in, whose editor has yet to record one. */
function newLine() {
  const host = document.createElement("div")
  const root = document.createElement("div")
  root.setAttribute(INLINE_ROOT_ATTR, "true")
  const words = document.createTextNode("")
  root.append(words)
  host.append(root)
  document.body.append(host)
  const at = { index: 0, length: 0 }
  const editor = { getInlineRange: () => null, toInlineRange: () => at, insertText: vi.fn(), setInlineRange: vi.fn(), waitForUpdate: () => Promise.resolve() }
  Object.assign(root, { inlineEditor: editor })
  window.getSelection()!.collapse(words, 0)
  const std = { host, store: { captureSync: () => {} }, selection: { find: () => undefined } }
  return { std: std as unknown as Parameters<typeof pasteNoteIntoText>[0], editor, at }
}

describe("a note's address pasted before a new line has recorded the caret", () => {
  afterEach(() => document.body.replaceChildren())

  it.each([
    ["with words of its own", "plan", "plan"],
    ["with none", undefined, " "],
  ])("is still a link, %s", (_, words, shown) => {
    const { std, editor, at } = newLine()
    expect(pasteNoteIntoText(std, { address: "/notes/all/n/plan", words })).toBe(true)
    expect(editor.insertText).toHaveBeenCalledWith(at, shown, { link: "/notes/all/n/plan" })
  })
})
