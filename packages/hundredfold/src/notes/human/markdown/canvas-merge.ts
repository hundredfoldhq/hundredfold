/**
 * The canvas block's change: cards reworded, added and taken out, canvas text reworded, arrows drawn, relabelled and
 * removed. It is checked whole before anything is touched, so a line that names nothing refuses the save.
 */
import * as Y from "yjs"
import { addNote, ensurePageNote, ensureSurface, makeBlock, newId, object, randomSeed } from "./build.js"
import { type ArrowLine, type CanvasBlock, CanvasLineError, type CardLine, nameOf, PAGE } from "./canvas.js"
import { type MergeContext, settle } from "./change.js"
import { claim, type Container, drop, mergeBlocks, needed, retitled, touched } from "./merge.js"
import { blocksOf, cardNotes, childrenOf, idOf, pageNotes, surfaceOf, type YBlock } from "./note.js"
import { parse, type ParseOptions } from "./parse.js"
import { boxes, freeBox, heightFor, xywh } from "./place-card.js"
import { namedArrows, type ReadArrow, wordsOf } from "./read.js"
import { arrows, canvasWords, elementsOf, type Words } from "./surface.js"
import { addWords, mergeString, mergeText, target, writtenSince } from "./text-merge.js"

export interface CanvasMerge {
  context: MergeContext
  /** The canvas block that was read, or null when there was none. */
  before: CanvasBlock | null
  after: CanvasBlock
  /** How each card's Markdown is read. */
  parsing: ParseOptions
  /** Appended lines only add. */
  addOnly: boolean
}

const EMPTY: CanvasBlock = { cards: [], texts: [], arrows: [] }

const sameArrow = (a: { from: string; to: string; label: string }, b: typeof a): boolean =>
  a.from === b.from && a.to === b.to && a.label === b.label

interface ArrowChanges {
  relabel: { read: ReadArrow; line: ArrowLine }[]
  remove: ReadArrow[]
  add: ArrowLine[]
}

/** Arrows have no names: the same ends and label are the same arrow, and the same ends one that was relabelled. */
function arrowChanges(read: ReadArrow[], lines: ArrowLine[], addOnly: boolean): ArrowChanges {
  const left = [...read]
  const take = (match: (arrow: ReadArrow) => boolean): ReadArrow | undefined => {
    const at = left.findIndex(match)
    return at < 0 ? undefined : left.splice(at, 1)[0]
  }
  const fresh = lines.filter((line) => !take((arrow) => sameArrow(arrow, line)))
  if (addOnly) return { relabel: [], remove: [], add: fresh }
  const add: ArrowLine[] = []
  const relabel = fresh.flatMap((line) => {
    const found = take((arrow) => arrow.from === line.from && arrow.to === line.to)
    if (!found) add.push(line)
    return found ? [{ read: found, line }] : []
  })
  return { relabel, remove: left, add }
}

const cardNamed = (doc: Y.Doc, name: string): YBlock | undefined =>
  cardNotes(doc).find((note) => nameOf(idOf(note)) === name)

/** The id each name on the canvas stands for, as the note is now. */
function namesNow(doc: Y.Doc): Map<string, string> {
  const surface = surfaceOf(doc)
  const ids = [
    ...cardNotes(doc).map(idOf),
    ...(surface ? childrenOf(doc, surface).map(idOf) : []),
    ...(elementsOf(doc)?.keys() ?? []),
  ]
  return new Map(ids.map((id) => [nameOf(id), id]))
}

/**
 * The arrows the writer's lines are compared with: those read, or, for lines only added, those there are. Labels are
 * as their lines say them, which is what is sent back: a space at the end of one is lost on the way.
 */
const arrowsRead = ({ addOnly, before, context }: CanvasMerge): ReadArrow[] =>
  addOnly
    ? namedArrows(context.tree.doc).map((arrow) => ({ ...arrow, label: arrow.label.trimEnd() }))
    : (before?.arrows ?? []).map(({ label }, i) => ({ ...context.read.arrows[i], label }))

function checkArrows(merge: CanvasMerge): void {
  const { after, addOnly, context } = merge
  const names = new Set([PAGE, ...after.cards.map((card) => card.name), ...namesNow(context.tree.doc).keys()])
  for (const arrow of arrowChanges(arrowsRead(merge), after.arrows, addOnly).add) {
    for (const end of [arrow.from, arrow.to]) {
      if (!names.has(end)) throw new CanvasLineError(arrow.line, `there is no card "${end}"`)
    }
  }
}

export function checkCanvas(merge: CanvasMerge): void {
  const { after, addOnly, context } = merge
  checkArrows(merge)
  const texts = new Set((merge.before ?? EMPTY).texts.map((text) => text.name))
  for (const text of after.texts) {
    if (addOnly) throw new CanvasLineError(text.line, "a text cannot be added: send the whole note to reword one")
    if (!texts.has(text.name)) throw new CanvasLineError(text.line, `there is no text "${text.name}"`)
  }
  if (!addOnly) return
  const taken = new Set(cardNotes(context.tree.doc).map((note) => nameOf(idOf(note))))
  for (const card of after.cards) {
    if (taken.has(card.name)) throw new CanvasLineError(card.line, `there is already a card "${card.name}"`)
  }
}

const cardContainer = (id: string): Container => ({ holders: () => [id], lastHolder: () => id })

function fillCard(merge: CanvasMerge, note: YBlock, { text }: CardLine): void {
  const { tree, sources } = merge.context
  mergeBlocks(merge.context, cardContainer(idOf(note)), [], parse(text, merge.parsing))
  // The editor needs a line to type on.
  if (childrenOf(tree.doc, note).length) return
  const line = { kind: "paragraph" as const, type: "text" as const, text: [], children: [] }
  tree.push(idOf(makeBlock(tree.doc, line, sources)), idOf(note))
}

/** A new card, placed beside what its first arrow joins it to. Gives its id. */
function addCard(merge: CanvasMerge, card: CardLine, names: Map<string, string>): string {
  const { doc } = merge.context.tree
  const joined = merge.after.arrows.find((arrow) => arrow.from === card.name || arrow.to === card.name)
  const other = joined && (joined.from === card.name ? joined.to : joined.from)
  const beside = other === PAGE ? pageNotes(doc).map(idOf)[0] : other && (names.get(other) ?? namesNow(doc).get(other))
  ensureSurface(doc)
  const note = addNote(doc, "edgeless", xywh(freeBox(doc, beside, heightFor(card.text))))
  merge.context.tree.adopt(idOf(note))
  names.set(card.name, idOf(note))
  fillCard(merge, note, card)
  return idOf(note)
}

const broughtBack = (merge: CanvasMerge, was: string, now: string): void => {
  merge.context.broughtBack.push({ was, now })
}

/** A card's words changed: merged like the page's. One that is gone comes back with what was written. */
function changeCard(merge: CanvasMerge, card: CardLine, was: CardLine, names: Map<string, string>): void {
  if (was.text === card.text) return
  const note = cardNamed(merge.context.tree.doc, card.name)
  if (!note) {
    if (card.text) broughtBack(merge, card.name, addCard(merge, card, names))
    return
  }
  const before = claim(parse(was.text, merge.parsing), merge.context.read.cards[card.name] ?? {})
  mergeBlocks(merge.context, cardContainer(idOf(note)), before, parse(card.text, merge.parsing))
}

/** Takes out everything a card holds, and the card. */
function empty(merge: CanvasMerge, note: YBlock): void {
  for (const child of childrenOf(merge.context.tree.doc, note)) empty(merge, child)
  drop(merge.context, note)
}

/** The arrows that joined a card taken out, but for those somebody has written on since. */
function dropArrows(merge: CanvasMerge, id: string): void {
  const elements = elementsOf(merge.context.tree.doc)
  for (const arrow of arrows(merge.context.tree.doc)) {
    const label = arrow.element.get("text")
    const typed = writtenSince(label instanceof Y.Text ? label : null, merge.context.read.texts[arrow.id])
    if ((arrow.from === id || arrow.to === id) && !typed) elements?.delete(arrow.id)
  }
}

/** Whether the card holds the only block that will be left of a file that what was sent still names. */
function holdsLast(context: MergeContext, note: YBlock): boolean {
  const within = (block: YBlock): YBlock[] => [block, ...childrenOf(context.tree.doc, block).flatMap(within)]
  const inside = within(note)
  const going = new Set(inside.map(idOf))
  return inside.some((block) => needed(context, block, going))
}

/** Takes out a card nobody has written in since, and that holds no last block of a file still named. */
function removeCard(merge: CanvasMerge, card: CardLine): void {
  const { tree, read } = merge.context
  const note = cardNamed(tree.doc, card.name)
  if (!note) return
  const captioned = Object.values(read.cards[card.name] ?? {}).some((id) => {
    const now = tree.block(id)
    return now !== undefined && retitled(now, read)
  })
  if (captioned || holdsLast(merge.context, note) || touched(merge.context, note, true)) return broughtBack(merge, idOf(note), idOf(note))
  const id = idOf(note)
  empty(merge, note)
  dropArrows(merge, id)
}

function cards(merge: CanvasMerge, names: Map<string, string>): void {
  const before = new Map((merge.before ?? EMPTY).cards.map((card) => [card.name, card]))
  for (const card of merge.after.cards) {
    const was = merge.addOnly ? undefined : before.get(card.name)
    if (was) changeCard(merge, card, was, names)
    else addCard(merge, card, names)
    before.delete(card.name)
  }
  if (merge.addOnly) return
  for (const card of before.values()) merge.context.leaving.push(() => removeCard(merge, card))
}

/** The label of an arrow that was read as a text, and whose loose end somebody has joined since. */
function joinedSince(doc: Y.Doc, name: string): Words | undefined {
  const arrow = arrows(doc).find((one) => nameOf(one.id) === name)
  const text = arrow?.element.get("text")
  return arrow && text instanceof Y.Text ? { name: arrow.id, text } : undefined
}

function reword(merge: CanvasMerge, names: Map<string, string>): void {
  const before = new Map((merge.before ?? EMPTY).texts.map((text) => [text.name, text.text]))
  const now = new Map(canvasWords(merge.context.tree.doc).map((words) => [nameOf(words.name), words]))
  for (const { name, text, line } of merge.after.texts) {
    const was = before.get(name)
    if (was === undefined || was === text) continue
    const words = now.get(name) ?? joinedSince(merge.context.tree.doc, name)
    // What it labelled has been taken off the canvas since: the words are kept, as a card.
    if (!words) {
      if (text) broughtBack(merge, name, addCard(merge, { name, text, line }, names))
    }
    else if ("text" in words) {
      const read = merge.context.read.texts[name]
      const change = { before: [{ insert: was }], after: [{ insert: text }], read, into: target(words.text) }
      mergeText(change)
    } else words.block.set(words.prop, mergeString(was, wordsOf(words), text))
  }
}

/** Puts a label on an arrow, where the editor looks for one. */
function label(element: Y.Map<unknown>, text: string, at: [number, number]): void {
  element.set("text", new Y.Text(text))
  element.set("labelXYWH", [at[0] - 40, at[1] - 12, 80, 24])
}

/** As the editor draws one. It refuses a connector that does not say how it is routed. */
const CONNECTOR = {
  mode: 2,
  roughness: 1.4,
  stroke: { dark: "#d4d4d7", light: "#a6a6a6" },
  strokeStyle: "solid",
  strokeWidth: 4,
}

/** Draws it and gives its id, or nothing where something it was to join has gone. */
function drawArrow(merge: CanvasMerge, line: ArrowLine, names: Map<string, string>): string | null {
  const { doc } = merge.context.tree
  ensureSurface(doc)
  const now = namesNow(doc)
  const resolve = (name: string): string =>
    name === PAGE ? idOf(pageNotes(doc)[0] ?? ensurePageNote(doc)) : (names.get(name) ?? now.get(name) ?? name)
  const [from, to] = [resolve(line.from), resolve(line.to)]
  if ([from, to].some((end) => !blocksOf(doc).has(end) && !elementsOf(doc)?.has(end))) return null
  const id = newId()
  const element = object({ type: "connector", id, index: "a0", seed: randomSeed(), ...CONNECTOR })
  element.set("source", { id: from })
  element.set("target", { id: to })
  elementsOf(doc)!.set(id, element)
  if (!line.label) return id
  const [a, b] = [boxes(doc).get(from), boxes(doc).get(to)]
  const middle = (p: number, q: number): number => Math.round((p + q) / 2)
  const centre: [number, number] = a && b ? [middle(a.x + a.w / 2, b.x + b.w / 2), middle(a.y + a.h / 2, b.y + b.h / 2)] : [0, 0]
  label(element, line.label, centre)
  return id
}

/** An arrow, or, where it cannot be drawn, its label as a card: the words are kept. */
function arrowOrCard(merge: CanvasMerge, line: ArrowLine, was: string, names: Map<string, string>): string | null {
  const drawn = drawArrow(merge, line, names)
  if (drawn || !line.label) return drawn
  const card = addCard(merge, { name: was, text: line.label, line: line.line }, names)
  broughtBack(merge, was, card)
  return null
}

function relabel(merge: CanvasMerge, read: ReadArrow, line: ArrowLine, names: Map<string, string>): void {
  const element = elementsOf(merge.context.tree.doc)?.get(read.id)
  if (!element) {
    // Somebody has taken the arrow out. Words the writer put on it bring it back; a label they emptied does not.
    const drawn = line.label ? arrowOrCard(merge, line, read.id, names) : null
    if (drawn) broughtBack(merge, read.id, drawn)
    return
  }
  const text = element.get("text")
  const stored = merge.context.read.texts[read.id]
  const after = line.label ? [{ insert: line.label }] : []
  if (!(text instanceof Y.Text)) {
    if (line.label) label(element, line.label, [0, 0])
  } else if (stored) mergeText({ before: [{ insert: read.label }], after, read: stored, into: target(text) })
  // Somebody has labelled it since: both labels are kept.
  else addWords(text, after)
}

function removeArrow(merge: CanvasMerge, read: ReadArrow): void {
  const elements = elementsOf(merge.context.tree.doc)
  const text = elements?.get(read.id)?.get("text")
  if (!writtenSince(text instanceof Y.Text ? text : null, merge.context.read.texts[read.id])) elements?.delete(read.id)
  else broughtBack(merge, read.id, read.id)
}

/** Inside a transaction, after `checkCanvas`. */
export function mergeCanvas(merge: CanvasMerge): void {
  /** The id each new card was given, by the name the writer used. */
  const names = new Map<string, string>()
  const changes = arrowChanges(arrowsRead(merge), merge.after.arrows, merge.addOnly)
  cards(merge, names)
  reword(merge, names)
  // Before the arrows, which are not drawn to what has gone.
  settle(merge.context)
  for (const arrow of changes.remove) removeArrow(merge, arrow)
  for (const { read, line } of changes.relabel) relabel(merge, read, line, names)
  for (const line of changes.add) arrowOrCard(merge, line, `${line.from} -> ${line.to}`, names)
}
