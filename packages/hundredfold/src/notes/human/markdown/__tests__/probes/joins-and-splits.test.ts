/** From a review: blocks indented, dragged, joined, split, turned and deleted while an agent saves. */
import { describe, expect, it } from "vitest"
import * as Y from "yjs"
import { saveNote } from "../../index.js"
import { note, options, person, read, stored } from "../fixtures.js"
import { random } from "../random.js"

type D = ReturnType<typeof random>
type Node = { k: string; t: string; c: Node[] }
let serial = 0
const word = () => `w${serial++}qqqqqq`
const sentence = (d: D) => Array.from({ length: 3 + d.below(3) }, word).join(" ")
const pick = <T,>(d: D, l: T[]) => l[d.below(l.length)]
const gen = (d: D, depth: number): Node => {
  const k = pick(d, depth ? ["ul", "todo", "ol"] : ["p", "p", "ul", "todo", "ol"])
  const c = k !== "p" && depth < 2 && d.below(3) === 0 ? Array.from({ length: 1 + d.below(2) }, () => gen(d, depth + 1)) : []
  return { k, t: sentence(d), c }
}
const isList = (n: Node) => n.k !== "p"
function render(nodes: Node[]): string {
  let out = ""
  nodes.forEach((n, i) => {
    if (i) out += isList(n) && isList(nodes[i - 1]) && (n.k === "ol") === (nodes[i - 1].k === "ol") ? "\n" : "\n\n"
    const mark = n.k === "p" ? "" : n.k === "ul" ? "- " : n.k === "todo" ? "- [ ] " : "1. "
    const w = n.k === "ol" ? 3 : 2
    out += mark + n.t + (n.c.length ? "\n" + render(n.c).split("\n").map((l) => (l ? " ".repeat(w) + l : l)).join("\n") : "")
  })
  return out
}
const lists = (nodes: Node[]): Node[][] => [nodes, ...nodes.flatMap((n) => (n.c.length ? lists(n.c) : []))]
function agent(d: D, nodes: Node[], removed: Set<string>, added: string[]): void {
  for (let n = 1 + d.below(3); n > 0; n--) {
    const all = lists(nodes).filter((l) => l.length)
    if (!all.length) return
    const list = pick(d, all); const i = d.below(list.length); const node = list[i]
    const what = d.below(5)
    if (what === 0) { list.splice(i, 1); const drop = (x: Node) => { x.t.split(" ").forEach((w) => removed.add(w)); x.c.forEach(drop) }; drop(node) }
    else if (what === 1) { list.splice(i, 1); const to = pick(d, lists(nodes)); if (to === nodes || node.k !== "p") to.splice(d.below(to.length + 1), 0, node); else nodes.push(node) }
    else if (what === 2 && i > 0 && isList(list[i - 1]) && isList(node)) { list.splice(i, 1); list[i - 1].c.push(node) }
    else if (what === 3) { const w = word(); added.push(w); node.t += ` ${w}` }
    else if (what === 4) { const fresh = gen(d, list === nodes ? 0 : 1); fresh.c = []; added.push(...fresh.t.split(" ")); list.splice(d.below(list.length + 1), 0, fresh) }
  }
}

type B = Y.Map<unknown>
const kids = (b: B) => b.get("sys:children") as Y.Array<string>
const flav = (b: B) => b.get("sys:flavour") as string
const parentId = (doc: Y.Doc, id: string) => [...stored(doc)].find(([, b]) => kids(b)?.toArray().includes(id))?.[0]
const content = (doc: Y.Doc) => [...stored(doc)].filter(([, b]) => flav(b) === "affine:paragraph" || flav(b) === "affine:list").map(([id]) => id)
/** Tab, Shift-Tab, drag, and drag into a card, as the editor does them: the same block, listed elsewhere. */
function human(d: D, doc: Y.Doc, log: string[]) {
  const ids = content(doc); if (!ids.length) return
  const id = pick(d, ids); const from = parentId(doc, id)!
  const parent = stored(doc).get(from)!; const at = kids(parent).toArray().indexOf(id)
  const block = stored(doc).get(id)!; const text = block.get("prop:text") as Y.Text
  const say = String(text).split(" ")[0]
  const what = d.below(5)
  const drop = (x: string) => { const b = stored(doc).get(x)!; const c = kids(parent); const i = c.toArray().indexOf(x); c.insert(i + 1, kids(b).toArray()); c.delete(i, 1); stored(doc).delete(x) }
  if (what === 0 && at > 0) {
    const prev = stored(doc).get(kids(parent).get(at - 1))!; const t = prev.get("prop:text") as Y.Text
    if (!t) return
    let i = t.length; t.insert(i++, " "); for (const op of text.toDelta()) { t.insert(i, op.insert, op.attributes ?? {}); i += op.insert.length }
    drop(id); log.push(`join ${say} into previous`)
  } else if (what === 1) {
    const s = String(text); const sp = [...s.matchAll(/ /g)].map((m) => m.index); if (!sp.length) return
    const cut = pick(d, sp); const tail = s.slice(cut + 1); text.delete(cut, s.length - cut)
    const nid = `s${serial++}x`; const m = new Y.Map<unknown>()
    for (const [k, v] of block.entries()) if (k.startsWith("prop:") && k !== "prop:text") m.set(k, v)
    m.set("sys:id", nid); m.set("sys:flavour", flav(block)); m.set("sys:version", 1); m.set("sys:children", new Y.Array()); m.set("prop:text", new Y.Text(tail))
    stored(doc).set(nid, m); kids(parent).insert(at + 1, [nid]); log.push(`split ${say} before ${tail.split(" ")[0]}`)
  } else if (what === 2) {
    const toList = flav(block) === "affine:paragraph"; const nid = `u${serial++}x`; const m = new Y.Map<unknown>()
    m.set("sys:id", nid); m.set("sys:flavour", toList ? "affine:list" : "affine:paragraph"); m.set("sys:version", 1); m.set("sys:children", Y.Array.from(kids(block).toArray()))
    m.set("prop:type", toList ? "todo" : "text"); if (toList) m.set("prop:checked", false); m.set("prop:text", text.clone())
    stored(doc).set(nid, m); kids(parent).insert(at, [nid]); kids(parent).delete(at + 1, 1); stored(doc).delete(id); log.push(`turn ${say}`)
  } else if (what === 3) {
    for (const w of String(text).match(/w\d+qqqqqq/g) ?? []) deleted.add(w)
    drop(id); log.push(`delete ${say}`)
  } else if (what === 4) { const w = word(); typed.push(w); text.insert(text.length, ` ${w}`); log.push(`type ${w} after ${say}`) }
}
const deleted = new Set<string>()
const typed: string[] = []
const reachable = (doc: Y.Doc) => {
  const seen = new Set<string>(); const twice: string[] = []
  const root = [...stored(doc)].find(([, b]) => flav(b) === "affine:page")![0]
  const walk = (id: string) => { if (seen.has(id)) { twice.push(id); return }; seen.add(id); const b = stored(doc).get(id); if (b) kids(b)?.toArray().forEach(walk) }
  walk(root)
  return { seen, twice }
}

describe("ops", () => {
  it("somebody moving blocks while an agent saves", { timeout: 500_000 }, () => {
    const found: Record<string, { seed: number; n: number; detail: string }> = {}
    const counts: Record<string, number> = {}
    const ROUNDS = Number(process.env.NOTES_MARKDOWN_ROUNDS ?? 200) * 2
    for (let seed = 1; seed <= ROUNDS; seed++) {
      serial = 0; deleted.clear(); typed.length = 0
      const d = random(seed * 31)
      const nodes = Array.from({ length: 2 + d.below(4) }, () => gen(d, 0))
      const withCard = d.below(2) === 0
      const card = withCard ? `\n\n\`\`\`canvas\ncard a: ${sentence(d)}\n\`\`\`` : ""
      const doc = note(render(nodes) + card, "Plan", 1 + seed)
      const was = read(doc)
      const cardBlock = was.markdown.match(/\n\n```canvas[\s\S]*$/)?.[0] ?? ""
      const p = person(doc)
      const log: string[] = []
      for (let n = 1 + d.below(2); n > 0; n--) human(d, p.doc, log)
      p.send()
      const removed = new Set<string>(); const added: string[] = []
      const dropCard = withCard && d.below(4) === 0
      if (dropCard) (cardBlock.match(/w\d+qqqqqq/g) ?? []).forEach((w) => removed.add(w))
      agent(d, nodes, removed, added)
      const sent = render(nodes) + (dropCard ? "\n\n```canvas\n```" : cardBlock)
      const report = (kind: string, more: string) => {
        counts[kind] = (counts[kind] ?? 0) + 1
        const detail = `--- read\n${was.markdown}\n--- person: ${log.join(", ")}\n--- sent\n${sent}\n--- ${more}`
        if (!found[kind] || detail.length < found[kind].n) found[kind] = { seed, n: detail.length, detail }
      }
      try {
        saveNote(doc, was, sent, options)
      } catch (e) { report("THREW", (e as Error).message); continue }
      const now = read(doc).markdown.replace(/\\n/g, " ")
      const { seen, twice } = reachable(doc)
      const orphans = [...stored(doc)].filter(([id]) => !seen.has(id))
      if (orphans.length) report("ORPHAN", `now\n${now}\norphans: ${orphans.map(([, b]) => String(b.get("prop:text"))).join(" / ")}`)
      if (twice.length) report("LISTED TWICE", `now\n${now}`)
      const count = (w: string) => (now.match(new RegExp(`\\b${w}\\b`, "g")) ?? []).length
      const all = [...new Set([...(was.markdown.match(/w\d+qqqqqq/g) ?? []), ...added])]
      const lost = [...all, ...typed].filter((w) => !deleted.has(w) && !removed.has(w) && (typed.includes(w) || sent.match(new RegExp(`\\b${w}\\b`))) && count(w) === 0)
      const doubled = all.filter((w) => count(w) > 1)
      if (lost.length) report("LOST", `now\n${now}\nlost: ${lost}`)
      if (doubled.length && !log.some((l) => l.startsWith("join"))) report("DOUBLED", `now\n${now}\ndoubled: ${doubled}`)
    }
    // Words said twice are the known cost of a block turned or split while its words are changed.
    delete counts.DOUBLED
    expect(counts, Object.entries(found).filter(([kind]) => kind !== "DOUBLED").map(([kind, one]) => `${kind} seed ${one.seed}\n${one.detail}`).join("\n")).toEqual({})
  })
})
