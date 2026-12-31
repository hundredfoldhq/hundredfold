/**
 * Random rounds: an agent saves while somebody types, a quarter of them in the same paragraph, then two agents. No
 * accepted word is lost, none is put in twice, and every copy ends the same. The seed is printed; one round is
 * replayed with NOTES_MARKDOWN_SEED, and NOTES_MARKDOWN_ROUNDS runs longer.
 *
 * Accepted means the gateway had it when the save ran, or it arrives for a block that is still there. Words still
 * on their way to a block the agent has removed or turned into another kind are not this module's to place.
 */
import { describe, expect, it } from "vitest"
import * as Y from "yjs"
import { random } from "./random.js"
import { type NoteRead, saveNote } from "../index.js"
import { note, options, read, stored, type Stored } from "./fixtures.js"

const ROUNDS = Number(process.env.NOTES_MARKDOWN_ROUNDS ?? 200)
const SEED = Number(process.env.NOTES_MARKDOWN_SEED ?? 20_261_231)

type Random = ReturnType<typeof random>

const SYLLABLES = ["ba", "ko", "mi", "ru", "te", "lo", "su", "ne", "da", "fi"]

/** A vocabulary large enough that two unrelated sentences seldom look alike, with the awkward ones often. */
const WORDS = [
  ...SYLLABLES.flatMap((first) => SYLLABLES.map((second) => `${first}${second}`)),
  ...Array.from({ length: 6 }, () => ["the", "on", "مرحبا", "👍", "it's", "a-b"]).flat(),
]

const sentence = (dice: Random, length = 2 + dice.below(6)): string =>
  Array.from({ length }, () => WORDS[dice.below(WORDS.length)]).join(" ")

/** What notes are full of: the same short lines again and again, long enough to be looked for or not. */
const STOCK = ["the", "Done", "Follow up next week.", "To be decided with the team.", "مرحبا 👍"]
const stock = (dice: Random): string => STOCK[dice.below(STOCK.length)]

const chunk = (dice: Random): string => {
  const kinds = [
    () => stock(dice),
    () => {
      const item = stock(dice)
      return `- ${item}\n- ${item}\n- ${item}`
    },
    () => `- [ ] ${stock(dice)}\n- [ ] ${stock(dice)}`,
    () => sentence(dice),
    () => sentence(dice),
    () => `## ${sentence(dice)}`,
    () => `- ${sentence(dice)}\n- ${sentence(dice)}\n  - ${sentence(dice)}`,
    () => `- [ ] ${sentence(dice)}\n- [x] ${sentence(dice)}`,
    () => `1. ${sentence(dice)}\n2. ${sentence(dice)}`,
    () => `> ${sentence(dice)}\n>\n> - ${sentence(dice)}`,
    () => `\`\`\`js\n${sentence(dice)}\n${sentence(dice)}\n\`\`\``,
    () => `| ${sentence(dice, 1)} | ${sentence(dice, 1)} |\n| --- | --- |\n| ${sentence(dice)} | ${sentence(dice)} |`,
    () => `**${sentence(dice)}** and _${sentence(dice)}_ with [${sentence(dice)}](https://a.example/x)`,
    () => "---",
  ]
  return kinds[dice.below(kinds.length)]()
}

function body(dice: Random): string {
  const chunks = Array.from({ length: 3 + dice.below(5) }, () => chunk(dice))
  if (dice.below(2)) chunks.push(`\`\`\`canvas\ncard a: ${sentence(dice)}\ncard b: ${sentence(dice)}\narrow page -> a\n\`\`\``)
  return chunks.join("\n\n")
}

interface Round {
  dice: Random
  server: Y.Doc
  /** Every token put in, which must be there once at the end. */
  tokens: string[]
  next: number
}

const token = (round: Round, who: string): string => {
  // The last letter is one that no block id can hold, so an id is never counted as a word.
  const made = `${who}${round.next++}ß`
  round.tokens.push(made)
  return made
}

/** The texts somebody can type in: paragraphs, items, code, table cells and cards' words. */
function texts(doc: Y.Doc): { block: string; text: Y.Text }[] {
  return [...stored(doc)].flatMap(([block, value]: [string, Stored]) =>
    value.get("sys:flavour") === "affine:page"
      ? []
      : [...value.values()].flatMap((text) => (text instanceof Y.Text ? [{ block, text }] : [])),
  )
}

/** Every place in a text where a person could type without cutting a character or a word that was put in. */
function places(content: string): number[] {
  const taken = [...content.matchAll(/[ap]\d+ß/g)].map((found) => [found.index, found.index + found[0].length])
  return Array.from({ length: content.length + 1 }, (_, at) => at).filter(
    (at) => !/[\uDC00-\uDFFF]/.test(content[at] ?? "") && !taken.some(([from, to]) => at > from && at < to),
  )
}

/** Types a word of its own somewhere, mid-word as often as not. */
function type(round: Round, doc: Y.Doc, avoid: Set<string>, only?: string): void {
  const all = texts(doc).filter((found) => !avoid.has(found.block))
  const wanted = all.filter((found) => found.block === only)
  const from = wanted.length ? wanted : all
  if (!from.length) return
  const { text } = from[round.dice.below(from.length)]
  const at = places(text.toString())
  text.insert(at[round.dice.below(at.length)], ` ${token(round, "p")} `)
}

/** Splits a paragraph as the editor does: the tail goes to a new block. */
function split(round: Round, doc: Y.Doc): void {
  const found = [...stored(doc)].filter(([, block]) => block.get("sys:flavour") === "affine:paragraph")
  if (!found.length) return
  const [id, block] = found[round.dice.below(found.length)]
  const text = block.get("prop:text") as Y.Text
  const content = text.toString()
  const spaces = [...content.matchAll(/ /g)].map((one) => one.index)
  if (!spaces.length) return
  const at = spaces[round.dice.below(spaces.length)]
  const tail = content.slice(at)
  text.delete(at, tail.length)
  const made = new Y.Map<unknown>()
  const newId = `split${round.next++}`
  for (const [key, value] of [["sys:id", newId], ["sys:flavour", "affine:paragraph"], ["sys:version", 1]] as const) made.set(key, value)
  made.set("sys:children", new Y.Array())
  made.set("prop:type", block.get("prop:type"))
  made.set("prop:text", new Y.Text(tail))
  stored(doc).set(newId, made)
  for (const parent of stored(doc).values()) {
    const children = parent.get("sys:children") as Y.Array<string>
    const index = children.toArray().indexOf(id)
    if (index >= 0) children.insert(index + 1, [newId])
  }
}

/** Turns a paragraph into a task as the editor does: a new block with a copy of its words, and the old one goes. */
function turn(round: Round, doc: Y.Doc): void {
  const found = [...stored(doc)].filter(([, block]) => block.get("sys:flavour") === "affine:paragraph")
  if (!found.length) return
  const [id, block] = found[round.dice.below(found.length)]
  const newId = `turned${round.next++}`
  const made = new Y.Map<unknown>()
  made.set("sys:id", newId)
  made.set("sys:flavour", "affine:list")
  made.set("sys:version", 1)
  // The editor's transforms keep what was under it.
  made.set("sys:children", Y.Array.from((block.get("sys:children") as Y.Array<string>).toArray()))
  made.set("prop:type", "todo")
  made.set("prop:checked", false)
  made.set("prop:text", (block.get("prop:text") as Y.Text).clone())
  stored(doc).set(newId, made)
  for (const parent of stored(doc).values()) {
    const children = parent.get("sys:children") as Y.Array<string>
    const index = children.toArray().indexOf(id)
    if (index < 0) continue
    children.insert(index, [newId])
    children.delete(index + 1)
  }
  stored(doc).delete(id)
}

/** Writes a line the note already has, in a new paragraph of their own. */
function repeat(round: Round, doc: Y.Doc): { id: string; words: string } | null {
  // Not one that has been typed in: a word of the person's own would then be there twice.
  const lines = texts(doc).map(({ text }) => text.toString()).filter((words) => words && !/[\nß]/.test(words))
  const page = [...stored(doc).values()].find((block) => block.get("sys:flavour") === "affine:note")
  if (!lines.length || !page) return null
  const words = lines[round.dice.below(lines.length)]
  const id = `repeat${round.next++}`
  const made = new Y.Map<unknown>()
  for (const [key, value] of [["sys:id", id], ["sys:flavour", "affine:paragraph"], ["sys:version", 1]] as const) made.set(key, value)
  made.set("sys:children", new Y.Array())
  made.set("prop:type", "text")
  made.set("prop:text", new Y.Text(words))
  stored(doc).set(id, made)
  const children = page.get("sys:children") as Y.Array<string>
  children.insert(round.dice.below(children.length + 1), [id])
  return { id, words }
}

/** A text without what was typed into it, taken out the last first, as one may have been typed inside another. */
function untyped(text: string): string {
  const numbers = [...text.matchAll(/p(\d+)ß/g)].map((found) => Number(found[1])).sort((a, b) => b - a)
  return numbers.reduce((left, n) => left.replace(` p${n}ß `, ""), text)
}

/** Each block's own words. */
const wordsByBlock = (doc: Y.Doc): Map<string, string> =>
  new Map([...stored(doc)].flatMap(([id, block]) => (block.get("prop:text") instanceof Y.Text ? [[id, String(block.get("prop:text"))]] : [])))

interface Sent {
  markdown: string
  /** The blocks this save removes or turns into another kind. */
  gone: Set<string>
  /** The blocks whose words it changes. */
  reworded: string[]
  /** The blocks that only had words changed, or only moved: each must be the same block afterwards. */
  kept: string[]
}

/** The block each chunk of the read text starts with, by the chunk's place. */
interface Chunk {
  text: string
  block: string | undefined
  line: number
  moved?: boolean
  changed?: boolean
  /** As it was read. */
  first?: string
}

function chunks(was: NoteRead): Chunk[] {
  const canvasAt = was.markdown.search(/(^|\n\n)```canvas\n/)
  const page = canvasAt < 0 ? was.markdown : was.markdown.slice(0, canvasAt)
  let line = 1
  const out: Chunk[] = []
  let open = false
  let part: string[] = []
  let start = 1
  const close = () => {
    if (part.length) out.push({ text: part.join("\n"), first: part.join("\n"), block: was.page[start], line: start })
    part = []
  }
  for (const content of page.split("\n")) {
    if (content === "" && !open) close()
    else {
      if (!part.length) start = line
      part.push(content)
      if (/^ *(```|~~~)/.test(content)) open = !open
    }
    line++
  }
  close()
  return out
}

/** Puts a word in, puts one in another's place, or takes one out, on a line that holds words. */
function reword(round: Round, content: string): string {
  // A fence, a table's second row and an arrow hold no words to change.
  const skip = /^ *(```|~~~)|^arrow |^\|( --- \|)+$/
  const prefix = /^(?:card [\w-]+: |[>#\-*0-9. ]*(?:\[[ x]\] )?)/.exec(content)![0]
  const rest = content.slice(prefix.length)
  const found = [...rest.matchAll(/(?<=^| )[\p{L}\p{N}'-]+(?= |$)/gu)]
  if (skip.test(content) || !found.length) return content
  const word = found[round.dice.below(found.length)]
  const [from, to] = [word.index, word.index + word[0].length]
  const what = round.dice.below(3)
  if (what === 0) return `${prefix}${rest.slice(0, from)}${token(round, "a")} ${rest.slice(from)}`
  if (/^[ap]\d+ß$/.test(word[0])) return content
  if (what === 1) return `${prefix}${rest.slice(0, from)}${token(round, "a")}${rest.slice(to)}`
  return found.length > 2 && from > 0 ? `${prefix}${rest.slice(0, from - 1)}${rest.slice(to)}` : content
}

/** The blocks none of whose words are left. */
function rewritten(page: Chunk[], owners: NoteRead["page"]): string[] {
  const said = (line = ""): string[] => line.match(/[\p{L}\p{N}]{2,}/gu) ?? []
  return page.flatMap(({ text, first, line }) => {
    const lines = text.split("\n")
    return (first?.split("\n") ?? []).flatMap((was, i) => {
      const block = owners[line + i]
      const left = said(was).some((word) => said(lines[i]).includes(word))
      return block && said(was).length && !left ? [block] : []
    })
  })
}

/** What an agent might do with the text it read. */
function agentEdit(round: Round, was: NoteRead, first = false): Sent {
  const { dice } = round
  const gone = new Set<string>()
  const reworded: string[] = []
  const page = chunks(was)
  const canvasAt = was.markdown.search(/(^|\n\n)```canvas\n/)
  let canvas = canvasAt < 0 ? "" : was.markdown.slice(canvasAt).trim()
  const change = (at: number): void => {
    const lines = page[at].text.split("\n")
    const line = dice.below(lines.length)
    const changed = reword(round, lines[line])
    const block = was.page[page[at].line + line]
    if (changed !== lines[line] && block) reworded.push(block)
    lines[line] = changed
    page[at] = { ...page[at], text: lines.join("\n"), changed: page[at].changed || changed !== page[at].text }
  }
  /** The blocks a chunk's lines start. */
  const blocksIn = ({ text, line, block }: Chunk): string[] =>
    block ? text.split("\n").flatMap((_, i) => was.page[line + i] ?? []) : []
  // At least one change of words, for somebody to be typing in the same paragraph.
  for (let tries = 0; first && !reworded.length && tries < 8 && page.length; tries++) change(dice.below(page.length))
  for (let n = 1 + dice.below(4); n > 0; n--) {
    const at = page.length ? dice.below(page.length) : 0
    const what = dice.below(10)
    if (!page.length || what === 0) {
      page.splice(at, 0, { text: `${token(round, "a")} ${sentence(dice)}`, block: undefined, line: 0 })
    } else if (what === 1 && page[at].block && !(first && page.length < 3)) {
      // A list or a quote goes whole, with every block in it.
      for (const id of blocksIn(page[at])) gone.add(id)
      page.splice(at, 1)
    } else if (what === 2) {
      page.push(...page.splice(at, 1))
      page[page.length - 1] = { ...page[page.length - 1], moved: true }
    }
    else if (what === 3 && /^\p{L}/u.test(page[at].text) && !page[at].text.includes("\n")) {
      if (page[at].block) gone.add(page[at].block!)
      page[at] = { ...page[at], text: `- [ ] ${page[at].text}` }
    } else if (what === 4) page[at] = { ...page[at], text: page[at].text.replace("- [ ] ", "- [x] ").replace(/^## /, "### ") }
    else if (what === 5 && canvas) canvas = canvas.replace(/^(card [\w-]+:.*)$/m, `$1 ${token(round, "a")}`)
    else change(at)
  }
  // Moved and reworded at once, a short block cannot be told from one removed and another written.
  for (const chunk of page.filter((one) => one.moved && one.changed)) for (const id of blocksIn(chunk)) gone.add(id)
  // With one block removed and another rewritten from end to end, either could be the one that stayed.
  if (gone.size) for (const id of rewritten(page, was.page)) gone.add(id)
  const kept = page.filter((one) => Boolean(one.moved) !== Boolean(one.changed)).flatMap(blocksIn)
  return { markdown: [...page.map((part) => part.text), canvas].filter(Boolean).join("\n\n"), gone, reworded, kept: kept.filter((id) => !gone.has(id)) }
}

const copy = (server: Y.Doc, client: number): Y.Doc => {
  const doc = new Y.Doc()
  doc.clientID = client
  Y.applyUpdate(doc, Y.encodeStateAsUpdate(server))
  return doc
}

function sync(a: Y.Doc, b: Y.Doc): void {
  Y.applyUpdate(a, Y.encodeStateAsUpdate(b, Y.encodeStateVector(a)))
  Y.applyUpdate(b, Y.encodeStateAsUpdate(a, Y.encodeStateVector(b)))
}

/** No block is listed twice or listed and missing. */
function sound(doc: Y.Doc): string[] {
  const seen = new Set<string>()
  return [...stored(doc).values()].flatMap((block) =>
    (block.get("sys:children") as Y.Array<string>).toArray().flatMap((id) => {
      const twice = seen.has(id)
      seen.add(id)
      return twice || !stored(doc).has(id) ? [id] : []
    }),
  )
}

const count = (text: string, word: string): number => text.split(word).length - 1

/** How often the rounds did each thing, so that a change to them cannot quietly stop one happening. */
const seen = { sameParagraph: 0, split: 0, turned: 0, repeated: 0 }

function play(seed: number, agents: number): void {
  const dice = random(seed)
  // From the seed alone, so that one round replays as it ran.
  const sameParagraph = seed % 4 === 0
  const server = note(body(dice), "Plan", 1 + dice.below(1 << 30))
  const round: Round = { dice, server, tokens: [], next: 0 }
  const reads = Array.from({ length: agents }, () => read(server))
  const person = copy(server, 1 + dice.below(1 << 30))
  const atRead = wordsByBlock(server)
  const listed = new Set([...stored(server)].filter(([, block]) => block.get("sys:flavour") === "affine:list").map(([id]) => id))
  const sends = reads.map((was, i) => agentEdit(round, was, i === 0))
  const gone = new Set(sends.flatMap((sent) => [...sent.gone]))
  // Two blocks saying the same are one like the other, so which of them went or moved cannot be told.
  const goneWords = new Set([...gone].map((id) => atRead.get(id)))
  const twins = new Set([...atRead].filter(([, words]) => [...atRead.values()].filter((other) => other === words).length > 1).map(([id]) => id))
  for (const id of twins) if (goneWords.has(atRead.get(id))) gone.add(id)
  const same = sends[0].reworded
  const target = sameParagraph && same.length ? same[dice.below(same.length)] : undefined
  if (target) seen.sameParagraph++
  // What reaches the gateway before the save: typing anywhere, and now and then a split, a new task or a new line.
  for (let n = dice.below(4); n > 0; n--) type(round, person, new Set(), target)
  if (dice.below(5) === 0) (seen.split++, split(round, person))
  if (dice.below(6) === 0) (seen.turned++, turn(round, person))
  const written = dice.below(3) === 0 ? repeat(round, person) : null
  if (written) seen.repeated++
  sync(server, person)
  // Two dividers are one like the other, so which of them went cannot be told.
  const existed = new Set([...stored(server)].filter(([id, block]) => block.get("sys:flavour") !== "affine:divider" && !twins.has(id)).map(([id]) => id))
  // What is still on its way.
  for (let n = 1 + dice.below(4); n > 0; n--) type(round, person, gone, target)
  sends.forEach((sent, i) => saveNote(server, reads[i], sent.markdown, options))
  sync(server, person)
  if (agents === 1) {
    // A block the person turned into another kind has a new id of their making.
    expect(sends[0].kept.filter((id) => existed.has(id) && !stored(server).has(id))).toEqual([])
  }
  const [mine, theirs] = [read(server).markdown, read(person).markdown]
  expect(theirs).toBe(mine)
  expect(sound(server)).toEqual([])
  // What somebody wrote since the read is theirs, however like the agent's text it is. One case cannot be told: a
  // list item's words written again as a paragraph where the item stood, and the item then removed by one agent, is
  // to another, rewording it, the item turned into a paragraph.
  const lookedTurned = agents > 1 && [...gone].some((id) => atRead.get(id) === written?.words && listed.has(id))
  if (written && !lookedTurned) {
    const now = wordsByBlock(server).get(written.id)
    expect(now === undefined ? now : untyped(now), ["--- read", reads[0].markdown, "--- now", mine].join("\n")).toBe(written.words)
  }
  // A word the agent wrote and then took out again before saving was never saved.
  const saved = round.tokens.filter((word) => word.startsWith("p") || sends.some((sent) => sent.markdown.includes(word)))
  const wrong = saved.filter((word) => count(mine, word) !== 1)
  const detail = () =>
    [`lost or doubled: ${wrong.join(" ")}`, "--- read", reads[0].markdown, "--- sent", ...sends.map((sent) => sent.markdown), "--- now", mine].join("\n")
  expect(wrong, wrong.length ? detail() : "").toEqual([])
}

describe.each([
  ["one agent and somebody typing", 1],
  ["two agents and somebody typing", 2],
])("%s", (_name, agents) => {
  it(`loses no word over ${ROUNDS} rounds`, { timeout: 30_000 + ROUNDS * 200 }, () => {
    process.stdout.write(`notes markdown rounds: ${agents} agent(s), seed ${SEED}, ${ROUNDS} rounds\n`)
    for (let i = 0; i < ROUNDS; i++) {
      const seed = SEED + i * 7919 + agents
      try {
        play(seed, agents)
      } catch (error) {
        process.stdout.write(`failed at round ${i}: NOTES_MARKDOWN_SEED=${SEED + i * 7919}\n`)
        throw error
      }
    }
    process.stdout.write(`same paragraph ${seen.sameParagraph}, split ${seen.split}, turned ${seen.turned}, repeated ${seen.repeated} (running totals)\n`)
    if (ROUNDS >= 100) expect(seen.sameParagraph).toBeGreaterThan(ROUNDS / 6)
  })
})
