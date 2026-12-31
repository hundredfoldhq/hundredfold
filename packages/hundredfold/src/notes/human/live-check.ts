/**
 * What may be in a note's document. Block and canvas element ids are letters, digits, `-` and `_`, and the places that
 * hold them have the types the editor gives them. So do a block's kind and size, which are read as words. What refers to
 * an id from elsewhere is held to the same (`live-refs.ts`). The only shared types are the three the editor makes: maps,
 * lists and texts.
 *
 * The check reads what Yjs made of an update, not the update itself: every item a transaction added, where it went and
 * what it is linked to. So no way of writing an update can make it read as one thing and integrate as another. The same
 * check reads a whole stored note as it is loaded.
 */
import * as Y from "yjs"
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

function roleOf(doc: Y.Doc, type: Y.AbstractType<unknown>, known: Map<Y.AbstractType<unknown>, Role>): Role {
  let role = known.get(type)
  if (role) return role
  const item = type._item
  if (!item) role = type === (doc.share.get("blocks") as unknown) ? "blocks" : "foreign"
  else role = ruleAt(roleOf(doc, item.parent as Y.AbstractType<unknown>, known), item.parentSub).role
  known.set(type, role)
  return role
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
  roles: Map<Y.AbstractType<unknown>, Role>
  /** For a type that nothing is asked of: the reference it is part of, if any. */
  inside: Map<Y.AbstractType<unknown>, Touched | null>
}

/** The reference an item is, or is part of. Climbs without recursion, as far as something is asked of a type. */
function referenceAbove(doc: Y.Doc, item: Y.Item, known: Known): Touched | null {
  const passed: Y.AbstractType<unknown>[] = []
  let found: Touched | null = null
  for (let at: Y.Item | null = item; at; ) {
    const parent = at.parent as Y.AbstractType<unknown>
    const role = roleOf(doc, parent, known.roles)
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

/** A note has no documents inside it, and no shared type the editor does not make. */
function isForeign({ content }: Y.Item): boolean {
  if (content instanceof Y.ContentType) return !SHARED.has(content.type.constructor)
  return content instanceof Y.ContentDoc
}

function itemIsSound(doc: Y.Doc, item: Y.Item, known: Map<Y.AbstractType<unknown>, Role>): boolean {
  if (isForeign(item)) return false
  if (!sameList(item, item.left) || !sameList(item, item.right)) return false
  const parent = item.parent as Y.AbstractType<unknown>
  return mayHold(roleOf(doc, parent, known), parent, item)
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
  const known: Known = { roles: new Map(), inside: new Map() }
  const touched = new Set<Touched>()
  for (const item of itemsBetween(doc, from, to)) {
    if (!itemIsSound(doc, item, known.roles) || !linksSoundly(item)) return false
    const reference = referenceAbove(doc, item, known)
    if (reference) touched.add(reference)
  }
  return [...touched].every(({ holder, key, kind }) => refersSoundly(kind, holder.get(key)))
}

/** Whether the whole document may be what it is: what a stored note is asked as it is loaded. */
export const documentIsSound = (doc: Y.Doc): boolean =>
  [...doc.share.keys()].every((name) => name === "blocks") &&
  addedIsSound(doc, new Map(), Y.decodeStateVector(Y.encodeStateVector(doc)))

/** By client, the clock up to which the document will have everything once the update is in. */
function reach(doc: Y.Doc, structs: ReturnType<typeof Y.decodeUpdate>["structs"]): (client: number) => number {
  const ends = new Map<number, number>()
  const end = (client: number): number => ends.get(client) ?? Y.getState(doc.store, client)
  for (const struct of structs) {
    const { client, clock } = struct.id
    // A skip is a hole, and what follows a hole has nothing to follow.
    if (struct instanceof Y.Skip || clock > end(client)) continue
    ends.set(client, Math.max(end(client), clock + struct.length))
  }
  return end
}

/**
 * How an update fits the document. `waits`: it needs something that neither holds, so that Yjs would keep it,
 * uncollected, and apply it inside a later transaction. `new`: all it adds is new. `partly`: the document has some of it
 * already. Throws for what is not an update.
 */
export function fitOf(doc: Y.Doc, update: Uint8Array): "waits" | "new" | "partly" {
  const { structs, ds } = Y.decodeUpdate(update)
  const end = reach(doc, structs)
  const has = (id: unknown): boolean => !(id instanceof Y.ID) || id.clock < end(id.client)
  let fit: "new" | "partly" = "new"
  // Whether all that a struct is linked to will be there.
  const follows = (struct: Y.Item | Y.GC): boolean =>
    struct.id.clock < end(struct.id.client) &&
    (!(struct instanceof Y.Item) || (has(struct.origin) && has(struct.rightOrigin) && has(struct.parent)))
  for (const struct of structs) {
    if (struct instanceof Y.Skip) continue
    if (!follows(struct)) return "waits"
    if (struct.id.clock < Y.getState(doc.store, struct.id.client)) fit = "partly"
  }
  for (const [client, ranges] of ds.clients) {
    if (ranges.some(({ clock, len }) => clock + len > end(client))) return "waits"
  }
  return fit
}
