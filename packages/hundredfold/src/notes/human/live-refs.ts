/**
 * What an id may be, and where the editor keeps one to refer to a block or element elsewhere: the members of a group, a
 * mind map and a frame, a database's rows and the order of its cards, a connector's ends, a framed view, and the blocks
 * and elements a link points at. Each is plain. An unset reference is absent or empty. Which other note a link leads to
 * is not a block or element id, and is not read.
 *
 * A reference is read one level deep, never walked: an editor decides how deep a value goes.
 */
import * as Y from "yjs"

const PLAIN_ID = /^[A-Za-z0-9_-]+$/

/** `__proto__` is plain, but a block under it is lost from any copy made into an ordinary object. */
export const isPlainId = (id: unknown): id is string => typeof id === "string" && PLAIN_ID.test(id) && id !== "__proto__"

export type Reference = "members" | "rows" | "cards" | "end" | "one" | "params"

/** By the key of a block, and of a canvas element. */
export const REFERENCES: Record<"block" | "element", ReadonlyMap<string, Reference>> = {
  block: new Map([
    ["prop:childElementIds", "members"],
    ["prop:cells", "rows"],
    ["prop:views", "cards"],
    ["prop:reference", "one"],
    ["prop:params", "params"],
  ]),
  element: new Map([
    ["children", "members"],
    ["source", "end"],
    ["target", "end"],
  ]),
}

const unset = (value: unknown): boolean => value === undefined || value === null
const isRef = (id: unknown): boolean => unset(id) || id === "" || isPlainId(id)

/** A field of a map, whether it is a shared one or plain data. */
const field = (value: unknown, key: string): unknown =>
  value instanceof Y.Map ? value.get(key) : (value as Record<string, unknown> | null | undefined)?.[key]

/** The entries of a map of either kind, or nothing for what is no map. */
function entries(value: unknown): [string, unknown][] | null {
  if (value instanceof Y.Map) return [...value]
  const plain = !!value && typeof value === "object" && !Array.isArray(value) && !(value instanceof Y.AbstractType)
  return plain ? Object.entries(value) : null
}

/** Whether a map is keyed by ids, and each of its values passes. */
const keyedById = (value: unknown, passes: (member: unknown) => boolean = () => true): boolean =>
  unset(value) || !!entries(value)?.every(([key, member]) => isPlainId(key) && passes(member))

const listed = (value: unknown): unknown[] => {
  if (value instanceof Y.Array) return value.toArray()
  return Array.isArray(value) ? value : [value]
}

const CHECKS: Record<Reference, (value: unknown) => boolean> = {
  // A mind map's members say which of them is above each.
  members: (value) => keyedById(value, (member) => isRef(field(member, "parent"))),
  rows: (value) => keyedById(value),
  // A database's views, each with the groups it shows and the rows of each group in the order they were put.
  cards: (value) =>
    listed(value)
      .flatMap((view) => listed(field(view, "groupProperties")))
      .every((group) => listed(field(group, "manuallyCardSort")).every(isRef)),
  end: (value) => isRef(field(value, "id")),
  one: isRef,
  params: (value) =>
    ["blockIds", "elementIds"].every((key) => listed(field(value, key)).every(isRef)) &&
    ["databaseId", "databaseRowId"].every((key) => isRef(field(value, key))),
}

export const refersSoundly = (kind: Reference, value: unknown): boolean => CHECKS[kind](value)

/** A link in a text, as the value of its `reference` formatting. */
export const linkIsSound = (value: unknown): boolean => refersSoundly("params", field(value, "params"))
