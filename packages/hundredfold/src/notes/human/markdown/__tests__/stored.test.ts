/**
 * Random notes as they could be stored, not as Markdown would make them: every kind of block under every kind,
 * empty ones too, separators and control characters in every field that holds words, links to the note's own files
 * at full and relative addresses, and trees that are no trees. `NOTES_MARKDOWN_ROUNDS` and `NOTES_MARKDOWN_SEED` as in
 * `rounds.test.ts`. Every call has a limit on steps, so that a walk that does not end fails.
 */
import { describe, expect, it } from "vitest"
import * as Y from "yjs"
import { findBreaks } from "../../repair.js"
import { PAGE, splitCanvas } from "../canvas.js"
import { appendToNote, BrokenNoteError, readNote, saveNote } from "../index.js"
import { type NoteRead, noteFiles } from "../read.js"
import { type Block, flatten } from "../types.js"
import { parse } from "../parse.js"
import { counted, stored } from "./fixtures.js"
import { build, pick, type Round } from "./stored-build.js"
import { within } from "./steps.js"

const ROUNDS = Number(process.env.NOTES_MARKDOWN_ROUNDS ?? 250)
const SEED = Number(process.env.NOTES_MARKDOWN_SEED ?? 20_261_231)

const plainly = (value: unknown): unknown => {
  if (value instanceof Y.Text) return value.toDelta()
  if (value instanceof Y.Array) return value.toArray()
  if (value instanceof Y.Map) return Object.fromEntries([...value].map(([key, one]) => [key, plainly(one)]))
  return value
}

const snapshot = (doc: Y.Doc): Map<string, Record<string, unknown>> =>
  new Map([...stored(doc)].map(([id, one]) => [id, plainly(one) as Record<string, unknown>]))

const KIND: Record<string, Block["kind"]> = {
  "affine:paragraph": "paragraph",
  "affine:list": "list",
  "affine:code": "code",
  "affine:divider": "divider",
  "affine:image": "image",
  "affine:attachment": "file",
  "affine:table": "table",
}

const LIMIT = 4_000_000

const limited = <T>(work: () => T): T => within(LIMIT, work)

/** Every block read back from a part of the Markdown is the stored one of its line, and there are no others. */
function sameShape(round: Round, was: NoteRead, part: string, markdown: string): string[] {
  const { doc, options } = round
  const known = noteFiles(doc, options)
  const parsing = {
    isNoteFile: (address: string) => address in known,
    isPicture: (address: string) => known[address]?.attachment === false,
    isAttachment: (address: string) => known[address]?.attachment === true,
  }
  const read = flatten(parse(markdown, parsing))
  const owners = part === PAGE ? was.page : was.cards[part]
  const owned = Object.entries(owners).map(([line, id]) => `${line} ${KIND[stored(doc).get(id)!.get("sys:flavour") as string]}`)
  const found = read.map(({ block: one }) => `${one.line} ${one.kind}`)
  return owned.sort().join() === found.sort().join() ? [] : [`${part}: stored ${owned.join(", ")} read ${found.join(", ")}`]
}

/** The ids under `id`, and it. */
const under = (doc: Y.Doc, id: string): string[] => [
  id,
  ...((stored(doc).get(id)?.get("sys:children") as Y.Array<string> | undefined)?.toArray() ?? []).flatMap((child) => under(doc, child)),
]

const pageNoteId = (doc: Y.Doc): string =>
  [...stored(doc)].find(([, one]) => one.get("sys:flavour") === "affine:note" && one.get("prop:displayMode") !== "edgeless")![0]

/** The page without the lines of one of the note's own blocks and everything under it. */
function without(round: Round, was: NoteRead): { markdown: string; gone: string[] } | null {
  const top = (stored(round.doc).get(pageNoteId(round.doc))!.get("sys:children") as Y.Array<string>).toArray()
  const owners = Object.entries(was.page).map(([line, id]) => [Number(line), id] as const).sort(([a], [b]) => a - b)
  const shown = top.filter((id) => owners.some(([, owner]) => owner === id))
  if (shown.length < 2) return null
  const id = pick(round.dice, shown)
  const gone = under(round.doc, id)
  const lines = was.markdown.split("\n")
  const from = owners.find(([, owner]) => owner === id)![0]
  const next = owners.find(([line, owner]) => line > from && !gone.includes(owner))
  // What follows the page, the canvas block, stays.
  const fence = lines.findIndex((line, i) => i >= from && /^`{3,}canvas$/.test(line))
  const to = next ? next[0] : fence >= 0 ? fence + 1 : lines.length + 1
  // Of two that are written alike, or two items with no words, nothing says which one was taken out.
  const own = lines[from - 1]
  const bare = (line: string) => /^\s*(- |\d+\. ?)$|^\s*\d+\.$|^\s*-$/.test(line)
  if (lines.filter((line) => line === own || (bare(own) && bare(line))).length > 1) return null
  lines.splice(from - 1, to - from)
  // What comes after must not run on from what comes before.
  if (from > 1 && lines[from - 2] && lines[from - 1] && !/^(- |\d+\. )/.test(lines[from - 1])) lines.splice(from - 1, 0, "")
  return { markdown: lines.join("\n").replace(/\n{3,}$/, "\n\n"), gone }
}

/** Saves a changed text and says what else in the note it touched. */
/** `renumbers` is for a change that can join two numbered lists, or part one. */
function changesNothingElse(round: Round, sent: (was: NoteRead) => { markdown: string; touched: string[] } | null, renumbers = false): string[] {
  const { doc, options } = round
  const was = limited(() => readNote(doc, options))
  const change = sent(was)
  if (!change) return []
  const before = snapshot(doc)
  limited(() => saveNote(doc, was, change.markdown, options))
  const after = snapshot(doc)
  const holds = new Set([...before].filter(([, one]) => (one["sys:children"] as string[]).some((child) => change.touched.includes(child))).map(([id]) => id))
  const wrong = [...before].flatMap(([id, one]) => {
    if (change.touched.includes(id)) return []
    const now = after.get(id)
    const same = (a: Record<string, unknown>, b: Record<string, unknown>) =>
      JSON.stringify(comparable(a)) === JSON.stringify(comparable(b))
    const comparable = (one: Record<string, unknown>) => ({ ...one, ...(holds.has(id) && { "sys:children": 0 }), ...(renumbers && { "prop:order": 0 }) })
    return now && same(one, now) ? [] : [`${id} ${String(one["sys:flavour"])} ${JSON.stringify(one)} is now ${JSON.stringify(now)}`]
  })
  const breaks = findBreaks(doc)
  return [...wrong, ...(breaks.length ? [`broken ${JSON.stringify(breaks)}`] : [])].map((line) => `${line}\n--- read\n${JSON.stringify(was.markdown)}\n--- sent\n${JSON.stringify(change.markdown)}`)
}

/** A word added at the end of one line that starts a paragraph or an item. */
function reword(round: Round, was: NoteRead): { markdown: string; touched: string[] } | null {
  const lines = was.markdown.split("\n")
  const found = Object.entries(was.page).filter(([line, id]) => {
    const flavour = stored(round.doc).get(id)!.get("sys:flavour")
    // A line ending in a fence, a rule or nothing has no words to add to.
    return (flavour === "affine:paragraph" || flavour === "affine:list") && /ß[^ß]{0,3}$/.test(lines[Number(line) - 1])
  })
  if (!found.length) return null
  const [line, id] = pick(round.dice, found)
  lines[Number(line) - 1] += " added"
  return { markdown: lines.join("\n"), touched: [id] }
}

function play(seed: number): void {
  const round = build(seed)
  const { doc, options } = round
  const fail = (problems: string[]) => expect(problems.slice(0, 2), `seed ${seed}`).toEqual([])
  expect(findBreaks(doc)).toEqual([])
  const was = limited(() => readNote(doc, options))
  const split = splitCanvas(was.markdown, true)
  fail(sameShape(round, was, PAGE, split.page))
  for (const { name, text } of split.canvas?.cards ?? []) fail(sameShape(round, was, name, text))
  // Sent back as it was: nothing at all.
  expect(counted(doc, () => limited(() => saveNote(doc, was, was.markdown, options))).updates).toBe(0)
  // Sent back with a line ending changed: read the same, so nothing is changed.
  fail(changesNothingElse(round, (now) => ({ markdown: now.markdown.replaceAll("\n", "\r\n"), touched: [] })))
  fail(changesNothingElse(round, (now) => reword(round, now)))
  fail(changesNothingElse(round, (now) => (now.markdown.includes("canvas") ? null : { markdown: `${now.markdown}\n\nat the end`, touched: [pageNoteId(doc)] })))
  let removed: string[] = []
  let sent = ""
  fail(
    changesNothingElse(round, (now) => {
      const change = without(round, now)
      removed = change?.gone ?? []
      sent = change?.markdown ?? ""
      return change && { markdown: change.markdown, touched: change.gone }
    }, true),
  )
  // One exception: a picture not yet given a source is not shown, and its caption is words, so it stays.
  const unshown = (id: string) => stored(doc).get(id)!.get("prop:sourceId") === "" && Boolean(stored(doc).get(id)!.get("prop:caption"))
  // Another: a file whose address is still somewhere in what was sent.
  const named = (id: string) => {
    const source = String(stored(doc).get(id)!.get("prop:sourceId") ?? "")
    return source !== "" && sent.includes(source.startsWith("https:") ? source : options.fileAddress(source))
  }
  // And each stays with what is in it.
  const staying = new Set(removed.filter((id) => stored(doc).has(id) && (unshown(id) || named(id))).flatMap((id) => under(doc, id)))
  const left = removed.filter((id) => stored(doc).has(id) && !staying.has(id))
  fail(left.map((id) => `${id} was removed and is still there: ${JSON.stringify(plainly(stored(doc).get(id)))}`))
}

/** Each way two people's edits can leave a tree that is none. */
function breaks(round: Round): void {
  const { dice, doc } = round
  const page = pageNoteId(doc)
  const list = (id: string) => stored(doc).get(id)!.get("sys:children") as Y.Array<string>
  const blocks = under(doc, page).slice(1)
  const holder = (id: string) => [...stored(doc).keys()].find((one) => list(one)?.toArray().includes(id))!
  const unlist = (id: string) => list(holder(id)).delete(list(holder(id)).toArray().indexOf(id), 1)
  const [a, b] = [pick(dice, blocks), pick(dice, blocks)]
  const what = a === b ? 1 + dice.below(3) : dice.below(4)
  if (what === 0) {
    // Each moved under the other: a loop cut off from the page.
    unlist(a)
    if (!under(doc, a).includes(b)) (unlist(b), list(a).push([b]))
    list(b).push([a])
  } else if (what === 1) list(page).push([a])
  else if (what === 2) list(page).push(["gone"])
  else unlist(a)
}

describe("notes as they could be stored", () => {
  it(`are read and saved without touching what was not sent, over ${ROUNDS} rounds`, { timeout: 30_000 + ROUNDS * 400 }, () => {
    for (let i = 0; i < ROUNDS; i++) {
      const seed = SEED + i * 7919
      try {
        play(seed)
      } catch (error) {
        process.stdout.write(`failed at round ${i}: NOTES_MARKDOWN_SEED=${seed}\n`)
        throw error
      }
    }
  })

  it(`with no tree are refused, unchanged and at once, over ${ROUNDS} rounds`, { timeout: 30_000 + ROUNDS * 200 }, () => {
    for (let i = 0; i < ROUNDS; i++) {
      const round = build(SEED + i * 7919)
      const { doc, options } = round
      const was = readNote(doc, options)
      doc.transact(() => breaks(round))
      expect(findBreaks(doc).length, `seed ${SEED + i * 7919}`).toBeGreaterThan(0)
      const written = counted(doc, () => {
        expect(() => limited(() => readNote(doc, options))).toThrow(BrokenNoteError)
        expect(() => limited(() => saveNote(doc, was, `${was.markdown.replaceAll("ß", "ß more")}\n\nat the end`, options))).toThrow(BrokenNoteError)
        expect(() => limited(() => appendToNote(doc, "at the end", options))).toThrow(BrokenNoteError)
      })
      expect(written.updates).toBe(0)
    }
  })
})
