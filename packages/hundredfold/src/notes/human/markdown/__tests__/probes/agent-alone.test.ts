/** From a review: with nobody else there, three saves in a row each read back as they were sent. */
import { describe, expect, it } from "vitest"
import { saveNote } from "../../index.js"
import { note, options, read } from "../fixtures.js"
import { random } from "../random.js"

type Node = { k: string; t: string; c: Node[] }
const LINES = ["Done", "the plan", "Follow up next week.", "Call them", "one two three four five", "alpha beta", "gamma delta epsilon", "To be decided with the team.", "ship 🚀 now", "مرحبا 👍"]
type D = ReturnType<typeof random>
const pick = <T,>(d: D, l: T[]) => l[d.below(l.length)]
const leaf = (d: D): string => pick(d, LINES)
const gen = (d: D, depth: number): Node => {
  const k = pick(d, depth ? ["ul", "ul", "todo", "ol", "p", "code"] : ["p", "p", "ul", "todo", "ol", "quote", "h2", "code", "table", "hr"])
  const c = (k === "ul" || k === "todo" || k === "ol") && depth < 2 && d.below(3) === 0 ? Array.from({ length: 1 + d.below(2) }, () => gen(d, depth + 1)) : []
  if (k === "table") return { k, t: `${leaf(d)}|${leaf(d)}\n${leaf(d)}|${leaf(d)}\n${leaf(d)}|${leaf(d)}`, c }
  return { k, t: leaf(d), c }
}
const isList = (n: Node) => ["ul", "todo", "ol", "done"].includes(n.k)
function render(nodes: Node[]): string {
  let out = ""
  nodes.forEach((n, i) => {
    if (i) out += isList(n) && isList(nodes[i - 1]) && (n.k === "ol") === (nodes[i - 1].k === "ol") ? "\n" : "\n\n"
    out += one(n)
  })
  return out
}
function one(n: Node): string {
  const kids = (w: number) => (n.c.length ? `\n${isList(n.c[0]) ? "" : "\n"}${render(n.c).split("\n").map((l) => (l ? " ".repeat(w) + l : l)).join("\n")}` : "")
  switch (n.k) {
    case "p": return n.t
    case "h2": return `## ${n.t}`
    case "quote": return `> ${n.t}`
    case "ul": return `- ${n.t}${kids(2)}`
    case "todo": return `- [ ] ${n.t}${kids(2)}`
    case "done": return `- [x] ${n.t}${kids(2)}`
    case "ol": return `1. ${n.t}${kids(3)}`
    case "code": return "```\n" + n.t + "\n```"
    case "table": { const [h, ...r] = n.t.split("\n").map((l) => `| ${l.split("|").join(" | ")} |`); return [h, "| --- | --- |", ...r].join("\n") }
    default: return "---"
  }
}
const lists = (nodes: Node[]): Node[][] => [nodes, ...nodes.flatMap((n) => (n.c.length ? lists(n.c) : []))]
function mutate(d: D, nodes: Node[]): void {
  for (let n = 1 + d.below(4); n > 0; n--) {
    const all = lists(nodes).filter((l) => l.length)
    if (!all.length) return
    const list = pick(d, all); const i = d.below(list.length); const node = list[i]
    const what = d.below(11)
    if (what === 0) list.splice(i, 1)
    else if (what === 1) { list.splice(i, 1); const to = pick(d, lists(nodes)); to.splice(d.below(to.length + 1), 0, node) }
    else if (what === 2 && i > 0 && isList(list[i - 1]) && isList(node)) { list.splice(i, 1); list[i - 1].c.push(node) }
    else if (what === 3) node.k = pick(d, ["p", "ul", "todo", "ol", "h2", "quote"]), node.k === "p" || node.k === "h2" || node.k === "quote" ? (list.splice(i + 1, 0, ...node.c), (node.c = [])) : 0
    else if (what === 4) node.t = node.k === "table" ? node.t.replace(/[a-z]+/, "changed") : `${node.t} and more`
    else if (what === 5) list.splice(d.below(list.length + 1), 0, gen(d, 1))
    else if (what === 6 && node.k === "p" && list[i + 1]?.k === "p") { node.t += ` ${list[i + 1].t}`; list.splice(i + 1, 1) }
    else if (what === 7 && node.k !== "table" && node.t.includes(" ")) { const at = node.t.indexOf(" "); list.splice(i + 1, 0, { k: node.k, t: node.t.slice(at + 1), c: [] }); node.t = node.t.slice(0, at) }
    else if (what === 8) node.t = node.k === "table" ? node.t : leaf(d)
    else if (what === 9) list.reverse()
    else if (what === 10 && node.c.length) { list.splice(i + 1, 0, ...node.c); node.c = [] }
  }
}

const norm = (s: string) => s
describe("oracle", () => {
  it("a save with nobody else reads as the text sent", { timeout: 300_000 }, () => {
    const bad = new Map<string, { seed: number; start: string; sent: string; got: string; want: string; n: number }>()
    const ROUNDS = Number(process.env.NOTES_MARKDOWN_ROUNDS ?? 200)
    for (let seed = 1; seed <= ROUNDS; seed++) {
      const d = random(seed)
      const nodes = Array.from({ length: 2 + d.below(6) }, () => gen(d, 0))
      const doc = note(render(nodes), "Plan", 1 + seed)
      const step = () => {
        const was = read(doc)
        mutate(d, nodes)
        const sent = render(nodes)
        saveNote(doc, was, sent, options)
        const [got, want] = [read(doc).markdown, read(note(sent)).markdown]
        if (norm(got) === norm(want)) return true
        const said = (x: string) => x.split(/\s+/).filter((one) => /\p{L}/u.test(one))
        const sorted = (x: string) => said(x).sort().join(" ")
        const kind = sorted(got) !== sorted(want) ? "WORDS" : said(got).join(" ") !== said(want).join(" ") ? "ORDER" : "SHAPE"
        if (sent.length < (bad.get(kind)?.n ?? Infinity)) bad.set(kind, { seed, start: was.markdown, sent, got, want, n: sent.length })
        counts[kind] = (counts[kind] ?? 0) + 1
        return false
      }
      try {
        void (step() && step() && step())
      } catch (error) {
        counts.THREW = (counts.THREW ?? 0) + 1
        bad.set("THREW", { seed, start: "", sent: render(nodes), got: String((error as Error).stack), want: "", n: 0 })
      }
    }
    expect(counts, [...bad].map(([kind, one]) => `${kind} seed ${one.seed}\n--- read\n${one.start}\n--- sent\n${one.sent}\n--- got\n${one.got}\n--- want\n${one.want}`).join("\n")).toEqual({})
  })
})
const counts: Record<string, number> = {}
