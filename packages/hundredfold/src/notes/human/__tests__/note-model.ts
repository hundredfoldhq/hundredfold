/**
 * A plain model of a note, its edits, and what `changes.ts` says an undo leaves. It shares no code with the
 * module under test. A character is known by the number it was given when it was typed, never by what it is,
 * wherever split, join or a change of kind has taken it.
 */

export interface Char {
  c: string
  bold: boolean
  /** Which character this is. One read off a document has none. */
  id?: number
}

export interface Block {
  flavour: string
  type?: string
  checked?: boolean
  text?: Char[]
  children: string[]
  /** Changes every time somebody moves the block. */
  stamp: number
}

export interface Note {
  blocks: Map<string, Block>
}

export type Op =
  | { kind: "add"; id: string; parent: string; index: number; flavour: string; text: string }
  | { kind: "delete"; id: string }
  /** Removed, then taken back with the editor's own undo, which leaves the note as it was. */
  | { kind: "regret"; id: string }
  | { kind: "move"; id: string; parent: string; index: number }
  | { kind: "nest"; id: string }
  | { kind: "unnest"; id: string }
  | { kind: "split"; id: string; at: number; newId: string }
  | { kind: "join"; id: string }
  | { kind: "turn"; id: string; newId: string }
  | { kind: "prop"; id: string; key: "type" | "checked"; value: string | boolean }
  | { kind: "type"; id: string; at: number; text: string }
  | { kind: "erase"; id: string; at: number; length: number }
  | { kind: "bold"; id: string; at: number; length: number; on: boolean }
  /** The three below are writes from code, which no page makes. A block's text is replaced by a new one. */
  | { kind: "replace"; id: string; text: string }
  /** A block's words are written into a new paragraph after it, and its own text is replaced by an empty one. */
  | { kind: "extract"; id: string; newId: string }
  /** Words are taken out of one block and written into another. */
  | { kind: "drag"; id: string; at: number; length: number; to: string; index: number }

let stamps = 0
let typedSoFar = 0

const plainChars = (text: string): Char[] => [...text].map((c) => ({ c, bold: false, id: ++typedSoFar }))

export const clone = (note: Note): Note => ({ blocks: structuredClone(note.blocks) })

export function parentOf(note: Note, id: string): string | undefined {
  for (const [parent, block] of note.blocks) if (block.children.includes(id)) return parent
  return undefined
}

export function within(note: Note, id: string, ancestor: string): boolean {
  if (id === ancestor) return true
  return note.blocks.get(ancestor)?.children.some((child) => within(note, id, child)) ?? false
}

function take(note: Note, id: string): void {
  const parent = parentOf(note, id)
  if (parent) {
    const { children } = note.blocks.get(parent) as Block
    children.splice(children.indexOf(id), 1)
  }
}

function place(note: Note, id: string, parent: string, index: number): void {
  take(note, id)
  ;(note.blocks.get(parent) as Block).children.splice(index, 0, id)
  ;(note.blocks.get(id) as Block).stamp = ++stamps
}

function drop(note: Note, id: string): void {
  for (const child of [...(note.blocks.get(id) as Block).children]) drop(note, child)
  take(note, id)
  note.blocks.delete(id)
}

export function fresh(flavour: string, text: string): Block {
  const block: Block = { flavour, children: [], stamp: ++stamps }
  if (flavour !== "affine:divider") block.text = plainChars(text)
  if (flavour === "affine:paragraph") block.type = "text"
  if (flavour === "affine:list") Object.assign(block, { type: "bulleted", checked: false })
  return block
}

type Apply<K extends Op["kind"]> = (note: Note, op: Extract<Op, { kind: K }>) => void

const edits: { [K in Op["kind"]]: Apply<K> } = {
  add(note, { id, parent, index, flavour, text }) {
    note.blocks.set(id, fresh(flavour, text))
    ;(note.blocks.get(parent) as Block).children.splice(index, 0, id)
  },
  delete: (note, { id }) => drop(note, id),
  move: (note, { id, parent, index }) => place(note, id, parent, index),
  nest(note, { id }) {
    const { children } = note.blocks.get(parentOf(note, id) as string) as Block
    const above = children[children.indexOf(id) - 1]
    place(note, id, above, (note.blocks.get(above) as Block).children.length)
  },
  unnest(note, { id }) {
    const parent = parentOf(note, id) as string
    const grand = parentOf(note, parent) as string
    const { children } = note.blocks.get(parent) as Block
    for (const later of children.slice(children.indexOf(id) + 1)) {
      place(note, later, id, (note.blocks.get(id) as Block).children.length)
    }
    take(note, id)
    place(note, id, grand, (note.blocks.get(grand) as Block).children.indexOf(parent) + 1)
  },
  regret() {},
  split(note, { id, at, newId }) {
    const block = note.blocks.get(id) as Block
    const parent = parentOf(note, id) as string
    const right = (block.text as Char[]).splice(at)
    const made: Block = { ...fresh(block.flavour, ""), text: right, type: block.type }
    note.blocks.set(newId, made)
    const siblings = (note.blocks.get(parent) as Block).children
    siblings.splice(siblings.indexOf(id) + 1, 0, newId)
    for (const child of [...block.children]) place(note, child, newId, made.children.length)
  },
  join(note, { id }) {
    const block = note.blocks.get(id) as Block
    const parent = parentOf(note, id) as string
    const siblings = (note.blocks.get(parent) as Block).children
    const index = siblings.indexOf(id)
    ;(note.blocks.get(siblings[index - 1]) as Block).text?.push(...(block.text as Char[]))
    for (const [offset, child] of [...block.children].entries()) place(note, child, parent, index + 1 + offset)
    take(note, id)
    note.blocks.delete(id)
  },
  turn(note, { id, newId }) {
    const block = note.blocks.get(id) as Block
    const flavour = block.flavour === "affine:list" ? "affine:paragraph" : "affine:list"
    const made: Block = { ...fresh(flavour, ""), text: block.text, children: block.children, stamp: block.stamp }
    note.blocks.set(newId, made)
    const { children } = note.blocks.get(parentOf(note, id) as string) as Block
    children[children.indexOf(id)] = newId
    note.blocks.delete(id)
  },
  prop(note, { id, key, value }) {
    Object.assign(note.blocks.get(id) as Block, { [key]: value })
  },
  type(note, { id, at, text }) {
    ;(note.blocks.get(id) as Block).text?.splice(at, 0, ...plainChars(text))
  },
  erase(note, { id, at, length }) {
    ;(note.blocks.get(id) as Block).text?.splice(at, length)
  },
  bold(note, { id, at, length, on }) {
    for (const char of (note.blocks.get(id) as Block).text?.slice(at, at + length) ?? []) char.bold = on
  },
  replace(note, { id, text }) {
    ;(note.blocks.get(id) as Block).text = plainChars(text)
  },
  extract(note, { id, newId }) {
    const block = note.blocks.get(id) as Block
    const siblings = (note.blocks.get(parentOf(note, id) as string) as Block).children
    note.blocks.set(newId, fresh("affine:paragraph", block.text!.map((char) => char.c).join("")))
    siblings.splice(siblings.indexOf(id) + 1, 0, newId)
    block.text = []
  },
  drag(note, { id, at, length, to, index }) {
    const taken = (note.blocks.get(id) as Block).text!.splice(at, length)
    const words = taken.map((char) => char.c).join("")
    ;(note.blocks.get(to) as Block).text!.splice(index, 0, ...plainChars(words))
  },
}

export function applyOp(note: Note, op: Op): void {
  ;(edits[op.kind] as Apply<Op["kind"]>)(note, op)
}

export interface Spot {
  block: string
  char: Char
}

export function charsOf(note: Note): Map<number, Spot> {
  const all = new Map<number, Spot>()
  for (const [block, { text }] of note.blocks) for (const char of text ?? []) all.set(char.id!, { block, char })
  return all
}

/** Kind changes others made, old id to new. */
export type Renamed = Map<string, string>

interface Undo {
  before: Note
  changed: Note
  now: Note
  renamed: Renamed
  result: Note
  /** Some text the change took out has nowhere to go back to. */
  stranded: boolean
}

function follow({ result, renamed }: Undo, id: string): string {
  let current = id
  while (!result.blocks.has(current) && renamed.has(current)) current = renamed.get(current) as string
  return current
}

const settings = (block: Block): unknown => [block.flavour, block.type, block.checked]
const sameSettings = (a: Block, b: Block): boolean => JSON.stringify(settings(a)) === JSON.stringify(settings(b))

/** The change of kind goes back, unless somebody has changed the new block's settings or kind. */
function undoTurn({ before, changed, result }: Undo, op: Extract<Op, { kind: "turn" }>): void {
  const now = result.blocks.get(op.newId)
  if (!now || !sameSettings(now, changed.blocks.get(op.newId) as Block)) return
  const old = before.blocks.get(op.id) as Block
  result.blocks.set(op.id, { ...old, text: now.text, children: now.children, stamp: now.stamp })
  const { children } = result.blocks.get(parentOf(result, op.newId) as string) as Block
  children[children.indexOf(op.newId)] = op.id
  result.blocks.delete(op.newId)
}

function removeChar(note: Note, id: number): void {
  for (const block of note.blocks.values()) {
    const index = block.text?.findIndex((char) => char.id === id) ?? -1
    if (index >= 0) block.text?.splice(index, 1)
  }
}

/** Blocks the change removed come back, holding their old text less what others have since deleted. */
function restoreBlocks(undo: Undo): string[] {
  const { before, changed, now, result } = undo
  const moved = charsOf(changed)
  const present = charsOf(now)
  const back: string[] = []
  for (const [id, old] of before.blocks) {
    if (changed.blocks.has(id) || result.blocks.has(id)) continue
    const text = old.text?.flatMap((char) => {
      if (!moved.has(char.id!)) return [{ ...char }]
      const spot = present.get(char.id!)
      if (!spot) return []
      removeChar(result, char.id!)
      return [spot.char]
    })
    result.blocks.set(id, { ...old, text, children: [] })
    back.push(id)
  }
  return back
}

/** Where a character that left `block` goes back to: after what stood before it, wherever that is now. */
function homeOf(undo: Undo, block: string, index: number, taken: Set<number>): Block | undefined {
  const { before, result } = undo
  const text = before.blocks.get(block)?.text as Char[]
  const present = charsOf(result)
  const left = text.slice(0, index).reverse().find((char) => !taken.has(char.id!))
  const right = text.slice(index + 1).find((char) => !taken.has(char.id!))
  const holder = (char?: Char) => char && present.get(char.id!)?.block
  const id = holder(left) ?? (result.blocks.has(follow(undo, block)) ? follow(undo, block) : holder(right))
  return id ? result.blocks.get(id) : undefined
}

/** Text the change took out of blocks that stayed: erased, or split off into another block. */
function restoreText(undo: Undo): void {
  const { before, changed, now, result } = undo
  const moved = charsOf(changed)
  const present = charsOf(now)
  for (const [id, old] of before.blocks) {
    if (!changed.blocks.has(id) || !old.text) continue
    const stayed = new Set((changed.blocks.get(id) as Block).text?.map((char) => char.id!))
    const taken = new Set(old.text.filter((char) => !stayed.has(char.id!)).map((char) => char.id!))
    old.text.forEach((char, index) => {
      if (!taken.has(char.id!)) return
      const spot = moved.has(char.id!) ? present.get(char.id!) : { char: { ...char } }
      const home = spot && homeOf(undo, id, index, taken)
      if (spot && !home) undo.stranded = true
      if (!spot || !home) return
      removeChar(result, char.id!)
      home.text?.push(spot.char)
    })
  }
}

function undoSettings(undo: Undo): void {
  const { before, changed, result } = undo
  for (const [id, old] of before.blocks) {
    const set = changed.blocks.get(id)
    const block = result.blocks.get(follow(undo, id))
    if (!set || !block) continue
    for (const key of ["type", "checked"] as const) {
      if (old[key] !== set[key] && block[key] === set[key]) Object.assign(block, { [key]: old[key] })
    }
  }
}

function undoBold({ before, changed, result }: Undo): void {
  const set = charsOf(changed)
  const present = charsOf(result)
  for (const [id, { char }] of charsOf(before)) {
    const made = set.get(id)?.char
    const now = present.get(id)?.char
    if (made && now && made.bold !== char.bold && now.bold === made.bold) now.bold = char.bold
  }
}

interface Placement {
  id: string
  index: number
}

/** What a block was called before anybody changed its kind. */
function was({ renamed }: Undo, id: string): string {
  let current = id
  for (const [old, made] of [...renamed].reverse()) if (made === current) current = old
  return current
}

/** The nearest block above `id` as it was that is there to take it back. */
function homeFor(undo: Undo, id: string): string {
  const chain: string[] = []
  for (let up = parentOf(undo.before, was(undo, id)); up; up = parentOf(undo.before, up)) chain.push(follow(undo, up))
  return chain.find((parent) => undo.result.blocks.has(parent)) ?? "note"
}

/** Moved blocks still where the change put them, whose old parent is there. */
function stillMoved(undo: Undo): string[] {
  const { before, changed, now, result } = undo
  return [...before.blocks].flatMap(([id, old]) => {
    const set = changed.blocks.get(id)
    const parent = parentOf(before, id)
    if (!set || !parent || set.stamp === old.stamp) return []
    // A block somebody has since changed the kind of is still that block.
    const called = follow(undo, id)
    const there = result.blocks.has(called) && now.blocks.get(called)?.stamp === set.stamp
    return there && result.blocks.has(follow(undo, parent)) ? [called] : []
  })
}

/** Whether `id` would be under itself once `going` are all back where they were. */
function loops({ result }: Undo, going: Map<string, string>, id: string): boolean {
  const seen = new Set<string>()
  let up = going.get(id)
  while (up && !seen.has(up)) {
    if (up === id) return true
    seen.add(up)
    up = going.get(up) ?? parentOf(result, up)
  }
  return false
}

/** Takes out the moved blocks that can go back: not one that the others' return would still leave under itself. */
function liftMoved(undo: Undo, restored: string[]): Placement[] {
  const { before, result } = undo
  const moved = stillMoved(undo)
  const going = new Map([...restored, ...moved].map((id) => [id, homeFor(undo, id)]))
  for (;;) {
    const stuck = moved.find((id) => going.has(id) && loops(undo, going, id))
    if (stuck === undefined) break
    going.delete(stuck)
  }
  return moved.filter((id) => going.has(id)).map((id) => {
    take(result, id)
    const parent = parentOf(before, was(undo, id)) as string
    return { id, index: (before.blocks.get(parent) as Block).children.indexOf(was(undo, id)) }
  })
}

function putBack(undo: Undo, id: string): void {
  const { before, result } = undo
  const home = homeFor(undo, id)
  if (within(result, home, id)) return
  const { children } = result.blocks.get(home) as Block
  const parent = parentOf(before, was(undo, id)) as string
  const siblings = (before.blocks.get(parent) as Block).children
  const at = siblings.indexOf(was(undo, id))
  const earlier = siblings.slice(0, at).reverse().find((sibling) => children.includes(sibling))
  const later = siblings.slice(at + 1).find((sibling) => children.includes(sibling))
  let index = children.length
  if (home === follow(undo, parent)) {
    if (earlier) index = children.indexOf(earlier) + 1
    else if (later) index = children.indexOf(later)
    else if (at === 0) index = 0
  }
  children.splice(index, 0, id)
}

function removeAdded({ before, changed, result }: Undo): void {
  const added = [...changed.blocks.keys()].filter((id) => !before.blocks.has(id))
  let waiting = added.filter((id) => result.blocks.has(id))
  for (let count = -1; count !== waiting.length; ) {
    count = waiting.length
    waiting = waiting.filter((id) => {
      const block = result.blocks.get(id) as Block
      const made = changed.blocks.get(id) as Block
      if (block.text?.length || block.children.length || !sameSettings(block, made)) return true
      take(result, id)
      result.blocks.delete(id)
      return false
    })
  }
}

/** Removes the characters the change typed, wherever they are now. */
function removeTyped({ before, changed, result }: Undo): void {
  const old = charsOf(before)
  for (const id of charsOf(changed).keys()) if (!old.has(id)) removeChar(result, id)
}

/**
 * What the note should be after undoing `ops`, which took it from `before` to `changed`; it is `now`. Where
 * text has nowhere to go back to, the module may keep some of the change's own, which this does not say.
 */
export function undoModel(before: Note, ops: Op[], changed: Note, now: Note, renamed: Renamed) {
  const undo: Undo = { before, changed, now, renamed, result: clone(now), stranded: false }
  if (ops[0].kind === "turn") {
    undoTurn(undo, ops[0])
    return undo
  }
  const back = restoreBlocks(undo)
  const lifted = liftMoved(undo, back)
  const restored = back.map((id) => {
    const parent = parentOf(before, id) as string
    return { id, index: (before.blocks.get(parent) as Block).children.indexOf(id) }
  })
  // Those going back to their own parent first, in the order they stood in, then those that have lost it, the
  // children of one old parent together.
  const parentWas = ({ id }: Placement) => parentOf(before, was(undo, id)) as string
  const away = (one: Placement) => Number(homeFor(undo, one.id) !== follow(undo, parentWas(one)))
  const family = (a: Placement, b: Placement) => (away(a) ? parentWas(a).localeCompare(parentWas(b)) : 0)
  const going = [...restored, ...lifted].sort((a, b) => away(a) - away(b) || family(a, b) || a.index - b.index)
  for (const { id } of going) putBack(undo, id)
  undoSettings(undo)
  restoreText(undo)
  removeTyped(undo)
  undoBold(undo)
  removeAdded(undo)
  return undo
}
