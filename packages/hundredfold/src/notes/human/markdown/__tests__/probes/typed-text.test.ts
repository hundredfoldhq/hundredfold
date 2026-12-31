/** From a review: whatever somebody types in a block reads back as the same words in the same kind of block. */
import { describe, expect, it } from "vitest"
import * as Y from "yjs"
import { parse } from "../../parse.js"
import { flatten, plain } from "../../types.js"
import { note, read, stored } from "../fixtures.js"
import { random } from "../random.js"

const BITS = ["a", "word", " ", " ", "*", "_", "[", "]", "(", ")", "<", ">", "#", "+", "-", ".", "!", "|", "`", "~", "&", "$", "$$", "^", ":", "\\", "\"", "=", "1.", "[ ]", "[x]", "](", "http://x.example", "www.x.example", "@x.example", "![", "<br>", "&amp;", "\n", "[^1]", "://", "|---|", "```", "\t"]
const SHAPES: [string, string, string][] = [
  ["paragraph", "PH", "paragraph:text"], ["bullet", "- PH", "list:bulleted"], ["todo", "- [ ] PH", "list:todo"], ["num", "1. PH", "list:numbered"],
  ["quote", "> PH", "paragraph:quote"], ["heading", "## PH", "paragraph:h2"], ["cell", "| PH | x |\n| --- | --- |", "table"],
]
describe("rt", () => {
  it("typed text reads back as itself", { timeout: 300_000 }, () => {
    const found: Record<string, [string, string]> = {}; const counts: Record<string, number> = {}
    for (let seed = 1; seed <= 15 * Number(process.env.NOTES_MARKDOWN_ROUNDS ?? 200); seed++) {
      const d = random(seed)
      const [shape, md, want] = SHAPES[d.below(SHAPES.length)]
      const text = Array.from({ length: 1 + d.below(7) }, () => BITS[d.below(BITS.length)]).join("")
      if (!text.trim()) continue
      const doc = note(`${md}\n\nlast line`)
      const target = [...stored(doc).values()].flatMap((b) => [...b.values()]).find((v) => v instanceof Y.Text && v.toString() === "PH") as Y.Text
      target.delete(0, 2); target.insert(0, text)
      let was
      try { was = read(doc) } catch { const k=`READ THREW ${shape}`; counts[k]=(counts[k]??0)+1; if (!found[k] || text.length < found[k][0].length) found[k]=[text,'']; continue }
      const blocks = flatten(parse(was.markdown)).map((x) => x.block)
      const first = blocks[0]
      const got = !first ? "none" : first.kind === "table" ? "table" : `${first.kind}:${"type" in first ? first.type : ""}`
      const gotText = first?.kind === "table" ? plain(first.rows[0][0] ?? []) : first && "text" in first ? plain(first.text) : ""
      const loose = (s: string) => s.split("\n").map((l) => l.trim()).join("\n").trim()
      const kind = got !== want ? `KIND ${shape} -> ${got}` : blocks.length !== 2 && shape !== "cell" ? `COUNT ${shape}` : loose(gotText) !== loose(text) ? `TEXT ${shape}` : ""
      if (!kind) continue
      counts[kind] = (counts[kind] ?? 0) + 1
      if (!found[kind] || text.length < found[kind][0].length) found[kind] = [text, was.markdown]
    }
    expect(counts, Object.entries(found).map(([kind, [text, written]]) => `${kind}: stored ${JSON.stringify(text)} written ${JSON.stringify(written)}`).join("\n")).toEqual({})
  })
})
