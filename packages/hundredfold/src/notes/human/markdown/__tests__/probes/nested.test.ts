/** From a review: random nested items and quotes read back with every word, in order. */
import { describe, expect, it } from "vitest"
import * as Y from "yjs"
import { type Block, plain } from "../../types.js"
import { parse } from "../../parse.js"
import { addBlock } from "../../build.js"
import { note, read, stored } from "../fixtures.js"
import { random } from "../random.js"

type Node = { k: string; t: string; order?: number | null; c: Node[] }
const WORDS = ["", "", "word", "two words", "- x", "1. y", "[x] z", "---", "> q", "# h"]
function gen(d: ReturnType<typeof random>, depth: number): Node {
  const k = ["bulleted", "numbered", "todo", "text", "quote", "bulleted", "numbered"][d.below(7)]
  const t = WORDS[d.below(WORDS.length)]
  const c = depth < 2 ? Array.from({ length: d.below(3) }, () => gen(d, depth + 1)) : []
  return { k, t, c, ...(k === "numbered" && { order: d.below(3) === 0 ? 1 + d.below(5) : null }) }
}
function put(doc: Y.Doc, parent: Y.Map<unknown>, n: Node) {
  const list = ["bulleted", "numbered", "todo"].includes(n.k)
  const b = addBlock(doc, list ? "affine:list" : "affine:paragraph", list
    ? { "prop:type": n.k, "prop:checked": false, "prop:order": n.order ?? null, "prop:collapsed": false }
    : { "prop:type": n.k, "prop:collapsed": false })
  b.set("prop:text", new Y.Text(n.t))
  ;(parent.get("sys:children") as Y.Array<string>).push([b.get("sys:id") as string])
  n.c.forEach((c) => put(doc, b, c))
}
// What a reader should get back: empty paragraphs hold nothing to say.
const shape = (n: Node): string => `${n.k}(${JSON.stringify(n.t)})[${n.c.map(shape).filter(Boolean).join(",")}]`
const got = (b: Block): string => {
  const said = b.kind === "paragraph" || b.kind === "list" ? plain(b.text) : b.kind === "code" ? b.code : ""
  return `${b.kind === "list" || b.kind === "paragraph" ? b.type : b.kind}(${JSON.stringify(said)})[${b.children.map(got).join(",")}]`
}
const words = (s: string) => (s.match(/"(?:[^"\\]|\\.)*"/g) ?? []).filter((w) => w !== '""').join(" ")

describe("nested", () => {
  it("reads back as it stands", { timeout: 300_000 }, () => {
    const wrong: string[] = []
    for (let seed = 1; seed <= 10 * Number(process.env.NOTES_MARKDOWN_ROUNDS ?? 200); seed++) {
      const d = random(seed)
      const top = Array.from({ length: 1 + d.below(3) }, () => gen(d, 0))
      // Empty paragraphs and quotes are left out: they are known to say nothing.
      const clean = (n: Node): Node[] => { const c = n.c.flatMap(clean); return !n.t && !c.length && (n.k === "text" || n.k === "quote") ? [] : [{ ...n, c }] }
      const tree = top.flatMap(clean)
      if (!tree.length) continue
      const doc = note("PH")
      const card = [...stored(doc).values()].find((b) => b.get("sys:flavour") === "affine:note")!
      doc.transact(() => {
        const list = card.get("sys:children") as Y.Array<string>
        for (const id of list.toArray()) stored(doc).delete(id)
        list.delete(0, list.length)
        for (const one of tree) put(doc, card, one)
      })
      const md = read(doc).markdown.replace(/^# .*\n+/, "")
      const back = parse(md).map(got).join(";")
      const want = tree.map(shape).join(";")
      // Markdown cannot nest every kind under every kind, so it is the words that must all be there, in order.
      if (words(back) !== words(want)) wrong.push(`seed ${seed}: ${want}\n${JSON.stringify(md)}\n${back}`)
    }
    expect(wrong.slice(0, 3)).toEqual([])
  })
})
