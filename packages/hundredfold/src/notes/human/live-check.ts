/**
 * What may be in a note's document. Block and canvas element ids are letters, digits, `-` and `_`, and the places that
 * hold them have the types the editor gives them. So do a block's kind and size, which are read as words. What refers to
 * an id from elsewhere is held to the same (`live-refs.ts`). The only shared types are the three the editor makes: maps,
 * lists and texts, none of them inside a text, and neither they nor the plain values in them go deep or hold bytes or
 * big integers (`live-bounds.ts`).
 *
 * A block that holds a custom app is asked one thing more of a page's update, and of nothing else (`appsAreSound`).
 *
 * The check reads what Yjs made of an update, not the update itself: every item a transaction added, where it went and
 * what it is linked to. So no way of writing an update can make it read as one thing and integrate as another. The same
 * check reads a whole stored note as it is loaded.
 */
import * as Y from "yjs"
import { APP_BLOCK, isAppId, isAppPart, isAppPath, isAppSize } from "../../shared/gateway-events.js"
import { holdsOddValues, MAX_DEPTH, type Decoded } from "./live-bounds.js"
import { isPlainId, linkIsSound, refersSoundly, REFERENCES, type Reference } from "./live-refs.js"

/**
 * What a shared type is, by where it stands. `blocks` is the one root; a `block` is an entry of it; `children` is its
 * list; `box` is the surface's `prop:elements`, whose `elements` map holds each `element`. Nothing is asked of `other`.
 */
type Role = "blocks" | "block" | "children" | "box" | "elements" | "element" | "other" | "foreign"

interface Rule {
  role: Role
  /** The shared type that must stand here. */
  type?: typeof Y.Map | typeof Y.Array
}

const OTHER: Rule = { role: "other" }

/** What stands at `key` of a type of this role. */
function ruleAt(role: Role, key: string | null): Rule {
  if (role === "blocks") return { role: "block", type: Y.Map }
  if (role === "block" && key === "sys:children") return { role: "children", type: Y.Array }
  if (role === "block" && key === "prop:elements") return { role: "box", type: Y.Map }
  if (role === "box" && key === "value") return { role: "elements", type: Y.Map }
  if (role === "elements") return { role: "element", type: Y.Map }
  return OTHER
}

/** What a type is by where it stands, and how many types it is inside. */
interface Spot {
  role: Role
  depth: number
}

type Spots = Map<Y.AbstractType<unknown>, Spot>

const above = (type: Y.AbstractType<unknown>): Y.AbstractType<unknown> => type._item!.parent as Y.AbstractType<unknown>

/** Climbs without recursion to something known, or the root, and names each type on the way down. */
function spotOf(doc: Y.Doc, type: Y.AbstractType<unknown>, known: Spots): Spot {
  const passed: Y.AbstractType<unknown>[] = []
  let at = type
  for (; !known.has(at) && at._item; at = above(at)) passed.push(at)
  let spot = known.get(at) ?? { role: at === (doc.share.get("blocks") as unknown) ? "blocks" : "foreign", depth: 0 }
  known.set(at, spot)
  for (const next of passed.reverse()) {
    spot = { role: ruleAt(spot.role, next._item!.parentSub).role, depth: spot.depth + 1 }
    known.set(next, spot)
  }
  return spot
}

/** The values an item holds, unless they have been deleted and dropped. */
const valuesOf = (item: Y.Item): unknown[] | null =>
  item.content instanceof Y.ContentDeleted ? null : item.content.getContent()

/** Keys of a block that are turned into text by whatever reads them, and so hold nothing else. */
const WORDS = new Set(["sys:flavour", "prop:xywh"])

const saysWords = (item: Y.Item): boolean =>
  !!valuesOf(item)?.every((value) => value === null || value === undefined || typeof value === "string") ||
  item.content instanceof Y.ContentDeleted

/** A `sys:id` or an element's `id` says what the map it is in is listed under. */
const saysItsKey = (item: Y.Item, parent: Y.AbstractType<unknown>): boolean => {
  const values = valuesOf(item)
  return !values || (values.length === 1 && values[0] === parent._item?.parentSub)
}

/** A list of children holds plain ids and nothing else. */
function mayList(item: Y.Item): boolean {
  if (item.parentSub !== null) return false
  const values = valuesOf(item)
  return !values || (item.content instanceof Y.ContentAny && values.every(isPlainId))
}

/** Where a shared type is asked for, nothing else may stand. */
function mayStandAt(rule: Rule, item: Y.Item): boolean {
  if (!rule.type || item.content instanceof Y.ContentDeleted) return true
  return item.content instanceof Y.ContentType && item.content.type.constructor === rule.type
}

/** Whether the key is one a block or element is found under, or says which one it is. */
const isIdKey = (role: Role, key: string): boolean =>
  (role === "block" && key === "sys:id") || (role === "element" && key === "id")

/** An entry of a map or a list whose role asks something of it. */
function mayHold(role: Role, parent: Y.AbstractType<unknown>, item: Y.Item): boolean {
  if (role === "other") return true
  if (role === "children") return mayList(item)
  const key = item.parentSub
  if (role === "foreign" || key === null) return false
  if ((role === "blocks" || role === "elements") && !isPlainId(key)) return false
  return entryMayHold(role, key, parent, item)
}

function entryMayHold(role: Role, key: string, parent: Y.AbstractType<unknown>, item: Y.Item): boolean {
  if (isIdKey(role, key)) return saysItsKey(item, parent)
  if (role === "block" && WORDS.has(key)) return saysWords(item)
  return mayStandAt(ruleAt(role, key), item)
}

/** Yjs links an item where its neighbours are, whatever its own parent says, so they have to agree. */
const sameList = (item: Y.Item, neighbour: Y.Item | null): boolean =>
  !neighbour || (neighbour.parent === item.parent && neighbour.parentSub === item.parentSub)

/** A reference that a transaction wrote to, at any depth: the block or element, the key, and what is asked of it. */
interface Touched {
  holder: Y.Map<unknown>
  key: string
  kind: Reference
}

/** What has been found out about the types of one document. */
interface Known {
  spots: Spots
  /** For a type that nothing is asked of: the reference it is part of, if any. */
  inside: Map<Y.AbstractType<unknown>, Touched | null>
}

/** The reference an item is, or is part of. Climbs without recursion, as far as something is asked of a type. */
function referenceAbove(doc: Y.Doc, item: Y.Item, known: Known): Touched | null {
  const passed: Y.AbstractType<unknown>[] = []
  let found: Touched | null = null
  for (let at: Y.Item | null = item; at; ) {
    const parent = at.parent as Y.AbstractType<unknown>
    const { role } = spotOf(doc, parent, known.spots)
    if (role !== "other") {
      const kind = (role === "block" || role === "element") && REFERENCES[role].get(at.parentSub ?? "")
      if (kind) found = { holder: parent as Y.Map<unknown>, key: at.parentSub!, kind }
      break
    }
    const before = known.inside.get(parent)
    if (before !== undefined) {
      found = before
      break
    }
    passed.push(parent)
    at = parent._item
  }
  for (const type of passed) known.inside.set(type, found)
  return found
}

/** A link is formatting on a text, with what it points at. */
const linksSoundly = ({ content }: Y.Item): boolean =>
  !(content instanceof Y.ContentFormat) || content.key !== "reference" || linkIsSound(content.value)

/** By constructor: a text of XML is a `Y.Text` too, and reading it turns what it holds into words, which can throw. */
const SHARED = new Set<unknown>([Y.Map, Y.Array, Y.Text])

/** What a map or a list is written with: plain values and shared types. */
const OF_A_MAP_OR_LIST = [Y.ContentAny, Y.ContentType]
/** What a text is written with: characters, embeds and formats. */
const OF_A_TEXT = [Y.ContentString, Y.ContentEmbed, Y.ContentFormat]

/**
 * Each type holds what its own methods write, and what is left of what has been deleted. A map holds it under keys, a
 * list and a text at places. Whatever is not named here is refused: it would be read by nothing, and changed, dropped or
 * thrown on by a copy.
 */
function isWritten({ content, parent, parentSub }: Y.Item): boolean {
  if ((parentSub !== null) !== parent instanceof Y.Map) return false
  if (content instanceof Y.ContentDeleted) return true
  const kinds = parent instanceof Y.Text ? OF_A_TEXT : OF_A_MAP_OR_LIST
  return kinds.some((kind) => content instanceof kind)
}

/** A shared type the editor does not make, or a value that later work could not keep. */
function isForeign(item: Y.Item): boolean {
  if (item.content instanceof Y.ContentType) return !SHARED.has(item.content.type.constructor)
  return holdsOddValues(item)
}

function itemIsSound(doc: Y.Doc, item: Y.Item, known: Spots): boolean {
  if (!isWritten(item) || isForeign(item)) return false
  if (!sameList(item, item.left) || !sameList(item, item.right)) return false
  const parent = item.parent as Y.AbstractType<unknown>
  const { role, depth } = spotOf(doc, parent, known)
  if (item.content instanceof Y.ContentType && depth >= MAX_DEPTH) return false
  return mayHold(role, parent, item)
}

/** Every item the document holds from the clocks of `from` up to those of `to`. */
export function* itemsBetween(
  doc: Y.Doc,
  from: ReadonlyMap<number, number>,
  to: ReadonlyMap<number, number>,
): Generator<Y.Item> {
  for (const [client, end] of to) {
    const start = from.get(client) ?? 0
    if (end <= start) continue
    const structs = doc.store.clients.get(client) as Y.Item[]
    for (let i = Y.findIndexSS(structs, start); i < structs.length && structs[i].id.clock < end; i++) {
      if (structs[i] instanceof Y.Item) yield structs[i]
    }
  }
}

/** Whether every item a transaction added may be there. Ask before it is cleaned up, in `afterTransaction`. */
export function addedIsSound(doc: Y.Doc, from: ReadonlyMap<number, number>, to: ReadonlyMap<number, number>): boolean {
  const known: Known = { spots: new Map(), inside: new Map() }
  // Each reference is read once, however many items of the transaction are part of it.
  const touched = new Map<Y.Map<unknown>, Map<string, Reference>>()
  for (const item of itemsBetween(doc, from, to)) {
    if (!itemIsSound(doc, item, known.spots) || !linksSoundly(item)) return false
    const reference = referenceAbove(doc, item, known)
    if (!reference) continue
    const keys = touched.get(reference.holder) ?? new Map<string, Reference>()
    touched.set(reference.holder, keys.set(reference.key, reference.kind))
  }
  return [...touched].every(([holder, keys]) => [...keys].every(([key, kind]) => refersSoundly(kind, holder.get(key))))
}

/** Writing one of these has the whole block judged, not only what was written. */
const OF_AN_APP = new Set(["sys:flavour", "prop:app", "prop:path", "prop:part", "prop:width", "prop:height"])

/** Which app, where in it and which view are plain wherever they stand, and an app block's size is in bounds. */
function appIsPlain(block: Y.Map<unknown>): boolean {
  const holds = (key: string, plain: (value: unknown) => boolean): boolean => !block.has(key) || plain(block.get(key))
  if (!holds("prop:app", isAppId) || !holds("prop:path", isAppPath) || !holds("prop:part", isAppPart)) return false
  return block.get("sys:flavour") !== APP_BLOCK || (holds("prop:width", isAppSize) && holds("prop:height", isAppSize))
}

/**
 * Whether each block a transaction wrote any of an app's keys of, or a kind, is plain as a whole (FR-047). Asked of a page's
 * update alone, beside `addedIsSound`. Loading a note never asks, so one bad block does not keep it shut, and neither does
 * what code writes, which puts back what a note already held. Code that makes a new app block asks `readAppLine` or these.
 */
export function appsAreSound(doc: Y.Doc, from: ReadonlyMap<number, number>, to: ReadonlyMap<number, number>): boolean {
  const known: Spots = new Map()
  const judged = new Set<Y.Map<unknown>>()
  for (const item of itemsBetween(doc, from, to)) {
    if (!OF_AN_APP.has(item.parentSub ?? "")) continue
    const parent = item.parent as Y.AbstractType<unknown>
    if (spotOf(doc, parent, known).role === "block") judged.add(parent as Y.Map<unknown>)
  }
  return [...judged].every(appIsPlain)
}

/** Whether the whole document may be what it is: what a stored note is asked as it is loaded. */
export const documentIsSound = (doc: Y.Doc): boolean =>
  [...doc.share.keys()].every((name) => name === "blocks") &&
  addedIsSound(doc, new Map(), Y.decodeStateVector(Y.encodeStateVector(doc)))

/** By client, how much of what that writer wrote the document must have before an update can go in. */
export type Needs = Map<number, number>

function raise(to: Needs, client: number, state: number): void {
  if (state > (to.get(client) ?? 0)) to.set(client, state)
}

/** What the update's own structs follow on from, and up to where each writer's reach. A skip is a hole. */
function runsOf(structs: Decoded["structs"], needs: Needs): Needs {
  const ends: Needs = new Map()
  for (const struct of structs) {
    if (struct instanceof Y.Skip) continue
    const { client, clock } = struct.id
    if (clock > (ends.get(client) ?? 0)) raise(needs, client, clock)
    raise(ends, client, clock + struct.length)
  }
  return ends
}

/**
 * What an update needs that it does not bring itself: what its structs follow on from and are linked to, and what it
 * deletes. It says nothing of any document, so it is worked out once for an update that waits.
 */
export function needsOf({ structs, ds }: Decoded): Needs {
  const needs: Needs = new Map()
  const ends = runsOf(structs, needs)
  const need = (client: number, upTo: number): void => {
    if (upTo > (ends.get(client) ?? 0)) raise(needs, client, upTo)
  }
  for (const struct of structs) {
    if (!(struct instanceof Y.Item)) continue
    for (const id of [struct.origin, struct.rightOrigin, struct.parent as unknown]) {
      if (id instanceof Y.ID) need(id.client, id.clock + 1)
    }
  }
  for (const [client, ranges] of ds.clients) for (const { clock, len } of ranges) need(client, clock + len)
  return needs
}

/** The needs the document does not meet yet. */
export const unmet = (doc: Y.Doc, needs: Needs): [number, number][] =>
  [...needs].filter(([client, state]) => Y.getState(doc.store, client) < state)

/**
 * How an update fits the document. `waits`: it needs something that neither holds, so that Yjs would keep it,
 * uncollected, and apply it inside a later transaction. `new`: all it adds is new. `partly`: the document has some of it
 * already.
 */
export function fitOf(doc: Y.Doc, decoded: Decoded): "waits" | "new" | "partly" {
  if (unmet(doc, needsOf(decoded)).length) return "waits"
  const had = decoded.structs.some((struct) =>
    !(struct instanceof Y.Skip) && struct.id.clock < Y.getState(doc.store, struct.id.client))
  return had ? "partly" : "new"
}
