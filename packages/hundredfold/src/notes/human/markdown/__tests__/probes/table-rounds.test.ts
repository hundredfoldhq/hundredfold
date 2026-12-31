/** From a review: tables rearranged by an agent, alone and while somebody types in the cells. */
import { describe, expect, it } from "vitest"
import * as Y from "yjs"
import { saveNote } from "../../index.js"
import { note, options, person, read, stored } from "../fixtures.js"
import { random } from "../random.js"

type D = ReturnType<typeof random>
const SCALE = Number(process.env.NOTES_MARKDOWN_ROUNDS ?? 200) / 200
const pick = <T,>(d: D, l: T[]) => l[d.below(l.length)]
const STOCK = ["Done", "yes", "no", "To be decided with the team.", "1", "2", "", "n/a"]
let serial = 0
const word = () => `w${serial++}q`
const render = (t: string[][]) => { const row = (r: string[]) => `| ${r.join(" | ")} |`; return [row(t[0]), row(t[0].map(() => "---")), ...t.slice(1).map(row)].join("\n") }
function agent(d: D, t: string[][], unique: boolean) {
  const cell = () => (unique ? word() : pick(d, STOCK))
  for (let n = 1 + d.below(4); n > 0; n--) {
    const what = d.below(7); const r = d.below(t.length); const c = d.below(t[0].length)
    if (what === 0) t[r][c] = cell()
    else if (what === 1) t.splice(1 + d.below(t.length), 0, t[0].map(cell))
    else if (what === 2 && t.length > 1) t.splice(Math.max(1, r), 1)
    else if (what === 3) { const at = d.below(t[0].length + 1); t.forEach((row) => row.splice(at, 0, cell())) }
    else if (what === 4 && t[0].length > 1) t.forEach((row) => row.splice(c, 1))
    else if (what === 5 && t.length > 2) { const [x] = t.splice(Math.max(1, r), 1); t.splice(1 + d.below(t.length), 0, x) }
    else if (what === 6 && t[0].length > 1) { const to = d.below(t[0].length); t.forEach((row) => { const [x] = row.splice(c, 1); row.splice(to, 0, x) }) }
  }
}
const gen = (d: D, unique: boolean) => { const w = 1 + d.below(3); return Array.from({ length: 2 + d.below(4) }, () => Array.from({ length: w }, () => (unique ? word() : pick(d, STOCK)))) }
const cells = (doc: Y.Doc) => [...stored(doc).values()].filter((b) => b.get("sys:flavour") === "affine:table").flatMap((b) => [...b.entries()].filter(([k]) => k.startsWith("prop:cells.")).map(([, v]) => v as Y.Text))

describe("tables", () => {
  it("alone: reads as sent", { timeout: 300_000 }, () => {
    let bad = 0; let first = ""; let smallest = 1e9
    for (let seed = 1; seed <= 200 * SCALE; seed++) {
      const d = random(seed); const t = gen(d, false)
      const doc = note(render(t), "Plan", 1 + seed)
      const step = () => {
        const was = read(doc)
        agent(d, t, false)
        const sent = render(t)
        saveNote(doc, was, sent, options)
        const [got, want] = [read(doc).markdown, read(note(sent)).markdown]
        if (got === want) return true
        bad++
        if (sent.length < smallest) {
          smallest = sent.length
          first = `seed ${seed}\n${was.markdown}\n--- sent\n${sent}\n--- got\n${got}\n--- want\n${want}`
        }
        return false
      }
      // Three saves in a row, stopping at the first that reads back wrong.
      void (step() && step() && step())
    }
    expect(bad, first).toBe(0)
  })
  it("with typing and person rows", { timeout: 300_000 }, () => {
    const counts: Record<string, number> = {}; const found: Record<string, string> = {}
    for (let seed = 1; seed <= 200 * SCALE; seed++) {
      serial = 0
      const d = random(seed * 13); const unique = true; const t = gen(d, unique)
      const doc = note(render(t), "Plan", 1 + seed)
      const was = read(doc); const p = person(doc); const typed: string[] = []
      for (let n = 1 + d.below(3); n > 0; n--) { const all = cells(p.doc); const x = pick(d, all); const w = word(); typed.push(w); x.insert(x.length, ` ${w} `) }
      p.send()
      agent(d, t, unique); const sent = render(t)
      try { saveNote(doc, was, sent, options) } catch (e) { counts.THREW = (counts.THREW ?? 0) + 1; found.THREW = (e as Error).stack!; continue }
      const now = read(doc).markdown
      const n = (w: string) => (now.match(new RegExp(`\\b${w}\\b`, "g")) ?? []).length
      const lost = [...typed, ...(sent.match(/w\d+q/g) ?? [])].filter((w) => n(w) === 0)
      const doubled = [...new Set(now.match(/w\d+q/g) ?? [])].filter((w) => n(w) > 1)
      const report = (kind: string, words: string[]) => {
        if (!words.length) return
        counts[kind] = (counts[kind] ?? 0) + 1
        const detail = `seed ${seed}\n${was.markdown}\n--- typed ${typed}\n--- sent\n${sent}\n--- now\n${now}\n${kind} ${words}`
        if (!found[kind] || detail.length < found[kind].length) found[kind] = detail
      }
      report("LOST", lost)
      report("DOUBLED", doubled)
    }
    expect(counts, Object.entries(found).map(([kind, detail]) => `${kind}\n${detail}`).join("\n")).toEqual({})
  })
})
