/**
 * Random rounds: somebody indents, drags, deletes and turns blocks while an agent moves, removes and rewrites them.
 * The save never fails part way, every block stays where it can be seen, no word is lost or put in twice, and with
 * nobody else there the note reads back as it was sent. `NOTES_MARKDOWN_ROUNDS` and `NOTES_MARKDOWN_SEED` as in
 * `rounds.test.ts`.
 */
import { describe, expect, it } from "vitest"
import * as Y from "yjs"
import { parse } from "../parse.js"
import { saveNote } from "../index.js"
import { write } from "../write.js"
import { note, options, person, read, stored, type Stored } from "./fixtures.js"
import { random } from "./random.js"

const ROUNDS = Number(process.env.NOTES_MARKDOWN_ROUNDS ?? 200)
const SEED = Number(process.env.NOTES_MARKDOWN_SEED ?? 20_261_231)

type Random = ReturnType<typeof random>
type Kind = "p" | "ul" | "todo" | "ol"
interface Node {
  kind: Kind
  words: string
  under: Node[]
  /** Its tokens as they were read, and whether the agent has changed its words since. */
  first: string[]
  changed?: boolean
}

const tokensIn = (text: string): string[] => text.match(/w\d+ß/g) ?? []
const pick = <T>(dice: Random, list: readonly T[]): T => list[dice.below(list.length)]

interface Round {
  dice: Random
  next: number
}

const token = (round: Round): string => `w${round.next++}ß`

function line(round: Round): string {
  const fillers = Array.from({ length: round.dice.below(3) }, () => pick(round.dice, ["the", "👍🏽", "a-b", "𠜎"]))
  return [token(round), ...fillers, token(round), ...(round.dice.below(2) ? [token(round)] : [])].join(" ")
}

function node(round: Round, depth: number): Node {
  const kind = pick<Kind>(round.dice, depth ? ["ul", "todo", "ol"] : ["p", "p", "ul", "todo", "ol"])
  const words = line(round)
  const deeper = kind !== "p" && depth < 2 && round.dice.below(3) === 0
  const under = deeper ? Array.from({ length: 1 + round.dice.below(2) }, () => node(round, depth + 1)) : []
  return { kind, words, under, first: tokensIn(words) }
}

const MARKS: Record<Kind, string> = { p: "", ul: "- ", todo: "- [ ] ", ol: "1. " }

function render(nodes: Node[]): string {
  return nodes
    .map(({ kind, words, under }, i) => {
      const before = nodes[i - 1]
      const tight = before && kind !== "p" && before.kind !== "p" && (kind === "ol") === (before.kind === "ol")
      const width = kind === "ol" ? 3 : 2
      const rest = under.length ? `\n${render(under).replace(/^(?=.)/gm, " ".repeat(width))}` : ""
      return `${i ? (tight ? "\n" : "\n\n") : ""}${MARKS[kind]}${words}${rest}`
    })
    .join("")
}

const lists = (nodes: Node[]): Node[][] => [nodes, ...nodes.flatMap((one) => (one.under.length ? lists(one.under) : []))]
const all = (nodes: Node[]): Node[] => nodes.flatMap((one) => [one, ...all(one.under)])

/** What an agent might do to the outline it read. Only words are touched when `rewordOnly`. */
function agent(round: Round, nodes: Node[], removed: Set<string>, rewordOnly: boolean): void {
  const { dice } = round
  for (let n = 1 + dice.below(3); n > 0; n--) {
    const list = pick(dice, lists(nodes).filter((one) => one.length) as Node[][])
    if (!list) return
    const at = dice.below(list.length)
    const one = list[at]
    const what = rewordOnly ? 5 + dice.below(2) : dice.below(8)
    if (what === 0) {
      list.splice(at, 1)
      for (const word of all([one]).flatMap((gone) => tokensIn(gone.words))) removed.add(word)
    } else if (what === 1) {
      list.splice(at, 1)
      const to = pick(dice, lists(nodes))
      if (to === nodes || one.kind !== "p") to.splice(dice.below(to.length + 1), 0, one)
      else nodes.push(one)
    } else if (what === 2 && at > 0 && list[at - 1].kind !== "p" && one.kind !== "p") {
      list.splice(at, 1)
      list[at - 1].under.push(one)
    } else if (what === 3) {
      const fresh = node(round, list === nodes ? 0 : 1)
      list.splice(dice.below(list.length + 1), 0, { ...fresh, under: [], first: [], changed: true })
    } else if (what === 4 && !one.under.length && list === nodes) {
      one.kind = one.kind === "p" ? "ul" : "p"
    } else if (what === 5) {
      one.words += ` ${token(round)}`
      one.changed = true
    } else if (what === 6) {
      const found = [...one.words.matchAll(/(?<=^| )[^ *]+(?= |$)/g)]
      const word = pick(dice, found)
      if (!word) continue
      one.words = `${one.words.slice(0, word.index)}**${word[0]}**${one.words.slice(word.index + word[0].length)}`
      one.changed = true
    }
  }
}

const childrenOf = (block: Stored) => block.get("sys:children") as Y.Array<string>
const flavour = (block: Stored) => block.get("sys:flavour") as string
const parentOf = (doc: Y.Doc, id: string): string =>
  [...stored(doc)].find(([, block]) => childrenOf(block)?.toArray().includes(id))![0]
const words = (block: Stored): string => String(block.get("prop:text") ?? "")
const movable = (doc: Y.Doc): string[] =>
  [...stored(doc)].filter(([, block]) => ["affine:paragraph", "affine:list"].includes(flavour(block))).map(([id]) => id)
const holds = (doc: Y.Doc, id: string, under: string): boolean =>
  id === under || childrenOf(stored(doc).get(id)!).toArray().some((child) => holds(doc, child, under))

function unlist(doc: Y.Doc, id: string): void {
  const list = childrenOf(stored(doc).get(parentOf(doc, id))!)
  list.delete(list.toArray().indexOf(id), 1)
}

function list(doc: Y.Doc, id: string, under: string, at = Number.MAX_SAFE_INTEGER): void {
  const to = childrenOf(stored(doc).get(under)!)
  to.insert(Math.min(at, to.length), [id])
}

const move = (doc: Y.Doc, id: string, under: string, at?: number): void => (unlist(doc, id), list(doc, id, under, at))

interface Person {
  /** The words of blocks deleted, and of blocks turned into another kind, as they were. */
  deleted: Set<string>
  turned: Set<string>
  moved: boolean
}

/** Tab, Shift-Tab, drag, drag into a card, delete and turn, as the editor does them. */
function act(round: Round, doc: Y.Doc, done: Person, noMoves: boolean): void {
  const { dice } = round
  const ids = movable(doc)
  if (!ids.length) return
  const id = pick(dice, ids)
  const block = stored(doc).get(id)!
  const above = parentOf(doc, id)
  const parent = stored(doc).get(above)!
  const at = childrenOf(parent).toArray().indexOf(id)
  const what = noMoves ? 4 + dice.below(2) : dice.below(6)
  if (what < 4) done.moved = true
  if (what === 0 && at > 0) move(doc, id, childrenOf(parent).get(at - 1))
  else if (what === 1 && flavour(parent) !== "affine:note") {
    // The siblings after it come along as its own.
    for (const next of childrenOf(parent).toArray().slice(at + 1)) move(doc, next, id)
    move(doc, id, parentOf(doc, above), childrenOf(stored(doc).get(parentOf(doc, above))!).toArray().indexOf(above) + 1)
  } else if (what === 2) {
    const to = pick(dice, ids)
    if (to === id || holds(doc, id, to)) return
    unlist(doc, id)
    const holder = parentOf(doc, to)
    list(doc, id, holder, childrenOf(stored(doc).get(holder)!).toArray().indexOf(to) + dice.below(2))
  } else if (what === 3) {
    const card = [...stored(doc)].find(([, one]) => one.get("prop:displayMode") === "edgeless")
    if (card) move(doc, id, card[0])
  } else if (what === 4) {
    for (const word of tokensIn(words(block))) done.deleted.add(word)
    childrenOf(block).toArray().forEach((child, i) => list(doc, child, above, at + 1 + i))
    unlist(doc, id)
    stored(doc).delete(id)
  } else if (what === 5) {
    for (const word of tokensIn(words(block))) done.turned.add(word)
    const made = new Y.Map<unknown>()
    const newId = `turned${round.next++}`
    const kind = flavour(block) === "affine:list" ? "affine:paragraph" : "affine:list"
    for (const [key, value] of [["sys:id", newId], ["sys:flavour", kind], ["sys:version", 1]] as const) made.set(key, value)
    made.set("sys:children", Y.Array.from(childrenOf(block).toArray()))
    made.set("prop:type", kind === "affine:list" ? "bulleted" : "text")
    made.set("prop:text", (block.get("prop:text") as Y.Text).clone())
    stored(doc).set(newId, made)
    list(doc, newId, above, at)
    unlist(doc, id)
    stored(doc).delete(id)
  }
}

/** Every block is listed once, under something that leads to the page. */
function wrong(doc: Y.Doc): string[] {
  const root = [...stored(doc)].find(([, block]) => flavour(block) === "affine:page")![0]
  const seen = new Set<string>()
  const twice: string[] = []
  const walk = (id: string): void => {
    if (seen.has(id) || !stored(doc).has(id)) return void twice.push(id)
    seen.add(id)
    childrenOf(stored(doc).get(id)!)?.toArray().forEach(walk)
  }
  walk(root)
  return [...twice, ...[...stored(doc).keys()].filter((id) => !seen.has(id))]
}

const count = (text: string, word: string): number => text.split(word).length - 1
const seen = { alone: 0, moved: 0, deleted: 0, turned: 0, ordered: 0 }

function play(seed: number): void {
  const round: Round = { dice: random(seed), next: 0 }
  const { dice } = round
  const nodes = Array.from({ length: 2 + dice.below(4) }, () => node(round, 0))
  const card = dice.below(2) ? `\n\n\`\`\`canvas\ncard a: ${line(round)}\n\`\`\`` : ""
  const server = note(render(nodes) + card, "Plan", 1 + dice.below(1 << 30))
  const was = read(server)
  const block = /\n\n```canvas[\s\S]*$/.exec(was.markdown)?.[0] ?? ""
  const other = person(server)
  const done: Person = { deleted: new Set(), turned: new Set(), moved: false }
  const alone = dice.below(5) === 0
  // Now and then nothing is moved by anybody, so that the order of what nobody touched can be checked.
  const still = !alone && dice.below(3) === 0
  if (!alone) for (let n = 1 + dice.below(3); n > 0; n--) act(round, other.doc, done, still)
  other.send()
  const theirs = read(server).markdown
  const removed = new Set<string>()
  agent(round, nodes, removed, still)
  const dropCard = !still && card !== "" && dice.below(4) === 0
  if (dropCard) for (const word of tokensIn(block)) removed.add(word)
  const sent = render(nodes) + (dropCard ? "\n\n```canvas\n```" : block)
  const detail = (what: string) => [what, "--- read", was.markdown, "--- person", theirs, "--- sent", sent, "--- now", read(server).markdown].join("\n")
  saveNote(server, was, sent, options)
  other.send()
  const now = read(server).markdown
  expect(read(other.doc).markdown).toBe(now)
  expect(wrong(server), detail("a block is nowhere, or in two places")).toEqual([])
  expect(now.includes("\uFFFD"), detail("half a character")).toBe(false)
  if (alone) {
    seen.alone++
    const whole = [write(parse(render(nodes))).markdown, dropCard ? "" : block.trim()]
    expect(now, detail("not as it was sent")).toBe(whole.filter(Boolean).join("\n\n"))
    return
  }
  if (done.moved) seen.moved++
  if (done.deleted.size) seen.deleted++
  if (done.turned.size) seen.turned++
  // What was deleted stays deleted, unless the agent has changed its words.
  const changed = new Set(all(nodes).filter((one) => one.changed).flatMap((one) => [...one.first, ...tokensIn(one.words)]))
  const must = tokensIn(sent).filter((word) => !removed.has(word) && (!done.deleted.has(word) || changed.has(word)))
  expect(must.filter((word) => count(now, word) === 0), detail("lost")).toEqual([])
  // One turned into another kind may be said twice, where it cannot be told what it became.
  const twice = [...new Set(tokensIn(now))].filter((word) => count(now, word) > 1 && !done.turned.has(word))
  expect(twice, detail("twice")).toEqual([])
  if (still) {
    // Nothing the agent left alone moves because of what the person did.
    seen.ordered++
    const kept = new Set(tokensIn(theirs).filter((word) => !done.turned.has(word) && !changed.has(word) && count(now, word) === 1))
    const order = (text: string) => tokensIn(text).filter((word) => kept.has(word))
    expect(order(now), detail("moved")).toEqual(order(theirs))
  }
}

describe("somebody moving blocks while an agent saves", () => {
  it(`loses nothing over ${ROUNDS} rounds`, { timeout: 30_000 + ROUNDS * 200 }, () => {
    process.stdout.write(`notes markdown move rounds: seed ${SEED}, ${ROUNDS} rounds\n`)
    for (let i = 0; i < ROUNDS; i++) {
      try {
        play(SEED + i * 7919)
      } catch (error) {
        process.stdout.write(`failed at round ${i}: NOTES_MARKDOWN_SEED=${SEED + i * 7919}\n`)
        throw error
      }
    }
    process.stdout.write(`alone ${seen.alone}, moved ${seen.moved}, deleted ${seen.deleted}, turned ${seen.turned}, order checked ${seen.ordered}\n`)
  })
})
