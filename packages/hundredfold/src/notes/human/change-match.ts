/**
 * Which text of one transaction is a copy of which. The page sends what a person does as one update, so a copy
 * and what it was made from arrive together. Only the shapes named here are taken for copies, each unbroken and
 * character for character, and only between the places the shape needs. Nothing is guessed from likeness: a
 * missed copy brings deleted text back or leaves the change's own standing, a wrong one destroys somebody's
 * words.
 */
import type { Place, Snap, UnitId } from "./change-types.js"
import { plain } from "./change-values.js"
import { spend } from "./change-work.js"
import { parentsRead, type Blocks, type Parents } from "./change-tree.js"
import {
  afterSection,
  collapsedHeading,
  couldFollow,
  directlyBefore,
  followed,
  inPlace,
  newAfter,
  rightAfter,
  tookPlace,
} from "./change-shape.js"

/** Code units whose ids follow each other and are formatted alike: writer, first clock, how many, formatting. */
export type Part = [client: number, clock: number, length: number, format: Record<string, unknown>]

/** Characters that stand together, which may be one end of a copy. */
export interface TextRun {
  text: string
  /** Its ids and formatting, for each code unit of `text` in turn. */
  parts: Part[]
  /** The `Y.Text` whose end it is, or nothing for the whole text of a block that came or went. */
  of?: object
}

/** A block that came or went whole. */
export interface Block {
  id: string
  snap: Snap
  /** Where it was put, or where it stood when it went. */
  place?: Place
  /** Its own text, if that is nothing but characters. */
  run?: TextRun
}

/** What one transaction did to the text of a note. */
export interface Facts {
  blocks: Blocks
  removed: Block[]
  added: Block[]
  /** By block, what was taken from the end of its text. */
  cuts: Map<string, TextRun>
  /** By block, what was put at the end of its text. */
  tails: Map<string, TextRun>
  /** The blocks that came or went. */
  churned: Set<string>
}

/** `length` characters of `from`, starting at `fromAt`, are those of `to` starting at `toAt`. */
export interface Link {
  from: TextRun
  fromAt: number
  to: TextRun
  toAt: number
  length: number
}

type Texted = Block & { run: TextRun }

type Shape = (facts: Facts & { parents: Parents }) => Link[]

/** A stretch of a link along which both sides keep their ids in step and one formatting each. */
export interface Segment {
  old: UnitId
  fresh: UnitId
  length: number
  before: Record<string, unknown>
  after: Record<string, unknown>
}

/** The part of `parts` that holds the unit at `at`, and how far into it that is. */
function partAt(parts: Part[], at: number): [part: number, into: number] {
  let part = 0
  let into = at
  while (part < parts.length && into >= parts[part][2]) into -= parts[part++][2]
  return [part, into]
}

export function* segments({ from, fromAt, to, toAt, length }: Link): Generator<Segment> {
  let [a, x] = partAt(from.parts, fromAt)
  let [b, y] = partAt(to.parts, toAt)
  for (let left = length; left > 0; ) {
    const [client, clock, size, before] = from.parts[a]
    const [toClient, toClock, toSize, after] = to.parts[b]
    const step = Math.min(left, size - x, toSize - y)
    yield { old: [client, clock + x], fresh: [toClient, toClock + y], length: step, before, after }
    left -= step
    if ((x += step) === size) [a, x] = [a + 1, 0]
    if ((y += step) === toSize) [b, y] = [b + 1, 0]
  }
}

/** All of `to` is the end of `from`. */
function fromEnd(from: TextRun, to: TextRun): Link[] {
  if (!from.text.endsWith(to.text)) return []
  return [{ from, fromAt: from.text.length - to.text.length, to, toAt: 0, length: to.text.length }]
}

/** All of `from` is the end of `to`. */
function toEnd(from: TextRun, to: TextRun): Link[] {
  if (!to.text.endsWith(from.text)) return []
  return [{ from, fromAt: 0, to, toAt: to.text.length - from.text.length, length: from.text.length }]
}

/**
 * The links of each end of a block with each block near it, in the order that trying every block for every end would
 * give them. `near` names the blocks whose ends one could be linked with.
 */
function meeting<B>(
  ends: Map<string, TextRun>,
  blocks: B[],
  near: (one: B) => Iterable<string>,
  links: (block: string, end: TextRun, one: B) => Link[],
): Link[] {
  if (!ends.size) return []
  const all = [...ends]
  const order = new Map(all.map(([block], i) => [block, i]))
  const found: [end: number, block: number][] = []
  blocks.forEach((one, at) => {
    for (const block of new Set(near(one))) {
      spend()
      const end = order.get(block)
      if (end !== undefined) found.push([end, at])
    }
  })
  found.sort((a, b) => a[0] - b[0] || a[1] - b[1])
  return found.flatMap(([end, at]) => links(all[end][0], all[end][1], blocks[at]))
}

const prop = ({ snap }: Block, key: string): unknown => {
  const value = snap.kind === "map" ? snap.entries.find(([name]) => name === key)?.[1] : undefined
  return value && plain(value)
}

const kinds = new WeakMap<Block, string>()

export function kindOf(block: Block): string {
  let kind = kinds.get(block)
  if (kind === undefined) kinds.set(block, (kind = `${prop(block, "sys:flavour")} ${prop(block, "prop:type") ?? ""}`))
  return kind
}

const withText = (list: Block[]): (Block & { run: TextRun })[] =>
  list.filter((block): block is Block & { run: TextRun } => !!block.run?.text)

/**
 * Enter: what was cut from the end of a block is the new block straight after it or first inside it. With text
 * selected, the selection goes too, and the new block is the end of what was cut.
 */
const split: Shape = ({ cuts, added, churned }) =>
  meeting(
    cuts,
    withText(added),
    (came) => (came.place ? directlyBefore(came.place, churned) : []),
    (block, cut, came) =>
      came.place && cut.text.endsWith(came.run.text) && rightAfter(came.place, block, churned)
        ? fromEnd(cut, came.run)
        : [],
  )

/** Enter in a collapsed heading puts the new block after the section the heading hides. */
const splitOfCollapsed: Shape = ({ blocks, cuts, added, parents }) => {
  const headings = [...cuts].filter(([block]) => collapsedHeading(blocks, block))
  if (!headings.length) return []
  const cames = withText(added)
  return headings.flatMap(([block, cut]) => {
    spend(cames.length >> 3)
    return cames.flatMap((came) =>
      came.run.text === cut.text && afterSection(blocks, block, came.id, parents) ? fromEnd(cut, came.run) : [],
    )
  })
}

/**
 * Several blocks pasted at the cursor: the first line goes on the end of the block, and the text that was after
 * the cursor ends the last block pasted.
 */
const pasteAtCursor: Shape = ({ blocks, cuts, tails, added, parents }) => {
  if (!added.length) return []
  const made = new Map(withText(added).map((came) => [came.id, came.run]))
  const ids = new Set(added.map((came) => came.id))
  return [...cuts].flatMap(([block, cut]) => {
    if (!tails.has(block)) return []
    const last = newAfter(blocks, block, ids, parents).flatMap((id) => made.get(id) ?? []).at(-1)
    return last ? toEnd(cut, last) : []
  })
}

/**
 * Backspace or delete between two blocks: the whole of the second goes on the end of the first. Deleting a
 * selection over both takes the end of the first and the start of the second, and what is left of the second
 * goes on.
 */
const join: Shape = ({ blocks, cuts, tails, removed, churned, parents }) => {
  const near = couldFollow(blocks, churned, parents)
  return meeting(
    tails,
    withText(removed),
    (gone) => (gone.place ? near(gone.place) : []),
    (block, tail, gone) => {
      const whole = gone.run.text === tail.text
      if (!whole && !(cuts.has(block) && gone.run.text.endsWith(tail.text))) return []
      return gone.place && followed(blocks, gone.place, block, churned, parents) ? fromEnd(gone.run, tail) : []
    },
  )
}

/**
 * What the editor takes as a shortcut at the start of a block to make another of it, by the flavour typed in and
 * the kind made: the patterns of 0.22.4 in `affine-block-list/src/markdown.ts` and, for a list item made a
 * heading or a quote, `affine-block-paragraph/src/markdown.ts`. The fence below is from
 * `affine-block-code/src/markdown.ts`. Check them all again when the editor is upgraded. The space that sets a
 * shortcut off is in the text that goes, or not, as the update took it.
 */
const SHORTCUTS: [from: string, kind: string, typed: RegExp][] = [
  ["affine:paragraph", "affine:list numbered", /^\d+\.\s?$/],
  ["affine:paragraph", "affine:list bulleted", /^[-*]\s?$/],
  ["affine:paragraph", "affine:list todo", /^\[[ x]?\]\s?$/],
  ...[1, 2, 3, 4, 5, 6].map(
    (level): [string, string, RegExp] => ["affine:list", `affine:paragraph h${level}`, new RegExp(`^#{${level}}\\s?$`)],
  ),
  ["affine:list", "affine:paragraph quote", /^>\s?$/],
]

const shortcut = (gone: Block, came: Block, start: string): boolean =>
  SHORTCUTS.some(
    ([from, kind, typed]) => prop(gone, "sys:flavour") === from && kindOf(came) === kind && typed.test(start),
  )

/** As much of a text as is read for a typed shortcut, which covers a list number of ten digits. */
const TYPED = 12

/** What could be left of `text` once a shortcut typed at its start has gone, the whole of it first. */
const leftOf = (text: string): string[] => [
  text,
  ...Array.from({ length: Math.min(text.length, TYPED) }, (_, i) => i + 1)
    .filter((at) => SHORTCUTS.some(([, , typed]) => typed.test(text.slice(0, at))))
    .map((at) => text.slice(at)),
]

/** No more than two of those that pass: two are enough to know that there is no single one. */
export function firstTwo<T>(list: Iterable<T>, test: (one: T) => boolean): T[] {
  const found: T[] = []
  for (const one of list) if (!found.includes(one) && test(one) && found.push(one) === 2) break
  return found
}


/** Whether `came` could be what `gone` was turned into: in its place, of another kind, with what was left of it. */
function turnedInto(gone: Texted, came: Texted, churned: Set<string>): boolean {
  const { text } = gone.run
  if (!came.place || !text.endsWith(came.run.text) || kindOf(gone) === kindOf(came)) return false
  const start = text.slice(0, text.length - came.run.text.length)
  if (start && !shortcut(gone, came, start)) return false
  return tookPlace(gone.id, came.place, gone.place, churned)
}

/**
 * A block turned into another kind is a new block in its place, without any shortcut that was typed for it.
 * Blocks are looked for by their text and place, and no further than a second one, from either side: a thousand with
 * the same words turned at once would otherwise be a million pairs.
 */
const turned: Shape = ({ removed, added, churned }) => {
  const [gones, cames] = [withText(removed), withText(added)]
  const near = inPlace(
    gones,
    cames,
    churned,
    (gone) => ({ id: gone.id, keys: leftOf(gone.run.text), kind: kindOf(gone), at: gone.place }),
    (came) => ({ key: came.run.text, kind: kindOf(came), place: came.place }),
  )
  const fits = (gone: Texted, came: Texted) => turnedInto(gone, came, churned)
  return [
    ...gones.flatMap((gone) =>
      firstTwo(near.cames(gone), (came) => fits(gone, came)).flatMap((came) => fromEnd(gone.run, came.run)),
    ),
    ...cames.flatMap((came) =>
      firstTwo(near.gones(came), (gone) => fits(gone, came)).flatMap((gone) => fromEnd(gone.run, came.run)),
    ),
  ]
}

/** By block, those of `cames` that may stand directly after it, in their order. */
function byWhatIsBefore(cames: Texted[], churned: Set<string>): Map<string, Texted[]> {
  const after = new Map<string, Texted[]>()
  for (const came of cames) {
    if (!came.place) continue
    for (const id of new Set(directlyBefore(came.place, churned))) {
      const held = after.get(id)
      if (held) held.push(came)
      else after.set(id, [came])
    }
  }
  return after
}

/** The links from a fenced paragraph to what of it went on after the code block made of its fence. */
function restAfter(gone: Texted, cames: Texted[], code: Block, opening: string, churned: Set<string>): Link[] {
  if (!gone.run.text.startsWith(opening)) return []
  const rest = cames.filter((came) => {
    const start = gone.run.text.slice(0, gone.run.text.length - came.run.text.length)
    return start.replace(/\s$/, "") === opening && came.place && rightAfter(came.place, code.id, churned)
  })
  if (!rest.length || !tookPlace(gone.id, code.place as Place, gone.place, churned)) return []
  return rest.flatMap((came) => fromEnd(gone.run, came.run))
}

/**
 * "```" and a language typed at the start of a paragraph: a code block takes its place, and the rest of the
 * text goes into a new paragraph after that.
 */
const fenced: Shape = ({ removed, added, churned }) => {
  // Only a paragraph with the fence typed at its start, so that no other is held against each code block.
  const fences = withText(removed).filter(
    (gone) => gone.run.text.startsWith("```") && prop(gone, "sys:flavour") === "affine:paragraph",
  )
  if (!fences.length) return []
  const after = byWhatIsBefore(withText(added), churned)
  return added
    .filter((code) => prop(code, "sys:flavour") === "affine:code")
    .flatMap((code) => {
      const cames = after.get(code.id)
      if (!cames || !code.place) return []
      const opening = `\`\`\`${prop(code, "prop:language") ?? ""}`
      spend(fences.length * cames.length)
      return fences.flatMap((gone) => restAfter(gone, cames, code, opening, churned))
    })
}

const SHAPES: Shape[] = [split, splitOfCollapsed, pasteAtCursor, join, turned, fenced]

/** How often each value of `key` is found. */
function tally<T, K>(list: T[], key: (one: T) => K): Map<K, number> {
  const counts = new Map<K, number>()
  for (const one of list) counts.set(key(one), (counts.get(key(one)) ?? 0) + 1)
  return counts
}

/** The id of the first of its characters. */
const first = ({ parts: [[client, clock]] }: TextRun): string => `${client}:${clock}`

/** The copies of one transaction. Where two could be made of the same text, or from it, neither is. */
export function linksIn(facts: Facts): Link[] {
  // Two shapes can name the same copy. By key: where many blocks hold the same text, every pair of them can fit.
  const read = { ...facts, parents: parentsRead(facts.blocks) }
  const named = SHAPES.flatMap((shape) => shape(read)).map(
    (link) => [`${first(link.from)} ${first(link.to)} ${link.fromAt}`, link] as const,
  )
  const found = [...new Map(named).values()]
  const sources = tally(found, (link) => link.from)
  const targets = tally(found, (link) => link.to)
  return found.filter((link) => sources.get(link.from) === 1 && targets.get(link.to) === 1)
}
