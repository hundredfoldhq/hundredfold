/**
 * Which text of one transaction is a copy of which. The page sends what a person does as one update, so a copy
 * and what it was made from arrive together. Only the shapes named here are taken for copies, each unbroken and
 * character for character, and only between the places the shape needs. Nothing is guessed from likeness: a
 * missed copy brings deleted text back or leaves the change's own standing, a wrong one destroys somebody's
 * words.
 */
import type { Place, Snap, UnitId } from "./change-types.js"
import { plain } from "./change-values.js"
import type { Blocks } from "./change-tree.js"
import { afterSection, followed, newAfter, rightAfter, tookPlace } from "./change-shape.js"

/** Characters that stand together, which may be one end of a copy. */
export interface TextRun {
  /** One code unit for each id. */
  text: string
  ids: UnitId[]
  formats: Record<string, unknown>[]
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

type Shape = (facts: Facts) => Link[]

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

const prop = ({ snap }: Block, key: string): unknown => {
  const value = snap.kind === "map" ? snap.entries.find(([name]) => name === key)?.[1] : undefined
  return value && plain(value)
}

export const kindOf = (block: Block): string => `${prop(block, "sys:flavour")} ${prop(block, "prop:type") ?? ""}`

const withText = (list: Block[]): (Block & { run: TextRun })[] =>
  list.filter((block): block is Block & { run: TextRun } => !!block.run?.text)

/**
 * Enter: what was cut from the end of a block is the new block straight after it or first inside it. With text
 * selected, the selection goes too, and the new block is the end of what was cut.
 */
const split: Shape = ({ cuts, added, churned }) =>
  [...cuts].flatMap(([block, cut]) =>
    withText(added).flatMap((came) =>
      came.place && cut.text.endsWith(came.run.text) && rightAfter(came.place, block, churned)
        ? fromEnd(cut, came.run)
        : [],
    ),
  )

/** Enter in a collapsed heading puts the new block after the section the heading hides. */
const splitOfCollapsed: Shape = ({ blocks, cuts, added }) =>
  [...cuts].flatMap(([block, cut]) =>
    withText(added).flatMap((came) =>
      came.run.text === cut.text && afterSection(blocks, block, came.id) ? fromEnd(cut, came.run) : [],
    ),
  )

/**
 * Several blocks pasted at the cursor: the first line goes on the end of the block, and the text that was after
 * the cursor ends the last block pasted.
 */
const pasteAtCursor: Shape = ({ blocks, cuts, tails, added }) => {
  const made = new Map(withText(added).map((came) => [came.id, came.run]))
  const ids = new Set(added.map((came) => came.id))
  return [...cuts].flatMap(([block, cut]) => {
    if (!tails.has(block)) return []
    const last = newAfter(blocks, block, ids).flatMap((id) => made.get(id) ?? []).at(-1)
    return last ? toEnd(cut, last) : []
  })
}

/**
 * Backspace or delete between two blocks: the whole of the second goes on the end of the first. Deleting a
 * selection over both takes the end of the first and the start of the second, and what is left of the second
 * goes on.
 */
const join: Shape = ({ blocks, cuts, tails, removed, churned }) =>
  [...tails].flatMap(([block, tail]) =>
    withText(removed).flatMap((gone) => {
      const whole = gone.run.text === tail.text
      if (!whole && !(cuts.has(block) && gone.run.text.endsWith(tail.text))) return []
      return gone.place && followed(blocks, gone.place, block, churned) ? fromEnd(gone.run, tail) : []
    }),
  )

/**
 * What the editor takes as a shortcut at the start of a block, by the kind of block it then makes. These are the
 * patterns of 0.22.4, in `affine-block-list/src/markdown.ts` and `affine-block-paragraph/src/markdown.ts`, with
 * the fence below from `affine-block-code/src/markdown.ts`: check them all again when the editor is upgraded.
 * The space that sets one off is in the text that goes, or not, as the update took it.
 */
const SHORTCUTS: { from: string; to: string; typed: RegExp }[] = [
  { from: "affine:paragraph", to: "affine:list numbered", typed: /^\d+\.\s?$/ },
  { from: "affine:paragraph", to: "affine:list bulleted", typed: /^[-*]\s?$/ },
  { from: "affine:paragraph", to: "affine:list todo", typed: /^\[[ x]?\]\s?$/ },
  { from: "affine:list", to: "affine:paragraph quote", typed: /^>\s?$/ },
  ...[1, 2, 3, 4, 5, 6].map((level) => ({
    from: "affine:list",
    to: `affine:paragraph h${level}`,
    typed: new RegExp(`^#{${level}}\\s?$`),
  })),
]

const shortcut = (gone: Block, came: Block, start: string): boolean =>
  SHORTCUTS.some(
    ({ from, to, typed }) => prop(gone, "sys:flavour") === from && kindOf(came) === to && typed.test(start),
  )

/** A block turned into another kind is a new block in its place, without any shortcut that was typed for it. */
const turned: Shape = ({ removed, added, churned }) =>
  withText(removed).flatMap((gone) =>
    withText(added).flatMap((came) => {
      const { text } = gone.run
      if (!came.place || !text.endsWith(came.run.text) || kindOf(gone) === kindOf(came)) return []
      const start = text.slice(0, text.length - came.run.text.length)
      if (start && !shortcut(gone, came, start)) return []
      return tookPlace(gone.id, came.place, gone.place, churned) ? fromEnd(gone.run, came.run) : []
    }),
  )

/**
 * "```" and a language typed at the start of a paragraph: a code block takes its place, and the rest of the
 * text goes into a new paragraph after that.
 */
const fenced: Shape = ({ removed, added, churned }) =>
  added
    .filter((code) => prop(code, "sys:flavour") === "affine:code")
    .flatMap((code) =>
      withText(removed).flatMap((gone) => {
        const taken = code.place && tookPlace(gone.id, code.place, gone.place, churned)
        if (!taken || prop(gone, "sys:flavour") !== "affine:paragraph") return []
        const opening = `\`\`\`${prop(code, "prop:language") ?? ""}`
        return withText(added).flatMap((came) => {
          const start = gone.run.text.slice(0, gone.run.text.length - came.run.text.length)
          if (start.replace(/\s$/, "") !== opening) return []
          return came.place && rightAfter(came.place, code.id, churned) ? fromEnd(gone.run, came.run) : []
        })
      }),
    )

const SHAPES: Shape[] = [split, splitOfCollapsed, pasteAtCursor, join, turned, fenced]

/** How often each value of `key` is found. */
function tally<T, K>(list: T[], key: (one: T) => K): Map<K, number> {
  const counts = new Map<K, number>()
  for (const one of list) counts.set(key(one), (counts.get(key(one)) ?? 0) + 1)
  return counts
}

/** The copies of one transaction. Where two could be made of the same text, or from it, neither is. */
export function linksIn(facts: Facts): Link[] {
  const found: Link[] = []
  for (const link of SHAPES.flatMap((shape) => shape(facts))) {
    // Two shapes can name the same copy.
    if (!found.some((one) => one.from === link.from && one.to === link.to && one.fromAt === link.fromAt)) {
      found.push(link)
    }
  }
  const sources = tally(found, (link) => link.from)
  const targets = tally(found, (link) => link.to)
  return found.filter((link) => sources.get(link.from) === 1 && targets.get(link.to) === 1)
}
