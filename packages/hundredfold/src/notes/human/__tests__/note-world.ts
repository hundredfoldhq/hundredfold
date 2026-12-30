/**
 * A gateway's copy of a note and three people editing theirs with the real BlockSuite store. What they type
 * reaches the gateway one transaction at a time, which records it.
 */
import * as Y from "yjs"
import { ChangeRecorder, type ChangeRecord } from "../changes.js"
import type { BlockSuite, Model, Store } from "./blocksuite.js"
import { applyOp, type Block, type Note, type Op } from "./note-model.js"
import { random } from "./note-random.js"

export interface Person {
  name: string
  store: Store
  /** Updates made but not yet sent. */
  held: Uint8Array[]
  offline: boolean
  /** It has a block that was removed and added again in one update, which BlockSuite does not notice. */
  stale: boolean
}

export interface World {
  library: BlockSuite
  /** The gateway's copy, with `gc` on and no undo history of its own. */
  server: Y.Doc
  people: Person[]
  /**
   * Yjs picks a document's client id at random, and it decides who wins between edits made at once. These come
   * from the round's seed, so that a round replays.
   */
  client: () => number
  /** The updates that hold one thing a person did, which the page marks. */
  actions: WeakSet<Uint8Array>
  /** Whether the update the gateway is applying is marked. */
  marked: boolean
}

const model = (store: Store, id: string): Model => (store.getBlock(id) as { model: Model }).model
const parent = (store: Store, id: string): Model => store.getParent(model(store, id)) as Model

function send(world: World, person: Person): void {
  for (const update of person.held.splice(0)) {
    world.marked = world.actions.has(update)
    Y.applyUpdate(world.server, update, person.name)
    world.marked = false
  }
}

/** Opens a page on the note as the gateway has it. */
function open(world: World, person: Person): void {
  const store = world.library.createStore()
  store.spaceDoc.clientID = world.client()
  // The editor's undo follows the client id it was made with.
  store.history.undoManager.trackedOrigins.add(store.spaceDoc.clientID)
  person.store = store
  person.stale = false
  store.spaceDoc.on("update", (update: Uint8Array, origin: unknown) => {
    if (origin === "sync") return
    person.held.push(update)
    if (!person.offline) send(world, person)
  })
  store.spaceDoc.getMap("blocks").observe((event) => {
    if (event.transaction.origin !== "sync") return
    for (const { action } of event.changes.keys.values()) if (action === "update") person.stale = true
  })
  Y.applyUpdate(store.spaceDoc, Y.encodeStateAsUpdate(world.server), "sync")
}

/**
 * Brings a person's copy up to date with the gateway's. BlockSuite keeps its old model of a block that was
 * removed and added again in the same update, so a page that gets one has to load the note afresh.
 */
export function receive(world: World, person: Person): void {
  const since = Y.encodeStateVector(person.store.spaceDoc)
  Y.applyUpdate(person.store.spaceDoc, Y.encodeStateAsUpdate(world.server, since), "sync")
  if (!person.stale) return
  person.store.close()
  open(world, person)
}

function join(world: World, name: string): void {
  const person = { name, held: [], offline: false } as unknown as Person
  open(world, person)
  world.people.push(person)
}

function addTo(world: World, store: Store, op: Extract<Op, { kind: "add" }>): void {
  const text = op.flavour === "affine:divider" ? {} : { text: world.library.text(op.text) }
  store.addBlock(op.flavour, { id: op.id, ...text }, op.parent, op.index)
}

/** Split, as the editor's paragraph command does it: three transactions. */
function split(store: Store, { id, at, newId }: Extract<Op, { kind: "split" }>): void {
  const block = model(store, id)
  const above = parent(store, id)
  const index = above.children.indexOf(block)
  const right = block.text?.split(at)
  store.addBlock(block.flavour, { id: newId, text: right, type: block.props.type }, above, index + 1)
  store.moveBlocks([...block.children], model(store, newId))
}

/** A change of kind: a new block takes the old one's place, as the editor's own transforms do. */
function turn(store: Store, { id, newId }: Extract<Op, { kind: "turn" }>): void {
  const block = model(store, id)
  const above = parent(store, id)
  const index = above.children.indexOf(block)
  const toList = block.flavour !== "affine:list"
  const props = { id: newId, text: block.text?.clone(), children: [...block.children] }
  if (toList) {
    // `transformModel`: the new block first, then the old one goes.
    store.addBlock("affine:list", props, above, index)
    store.deleteBlock(block, { deleteChildren: false })
  } else {
    // The list-to-paragraph command: the other way round.
    store.deleteBlock(block, { deleteChildren: false })
    store.addBlock("affine:paragraph", props, above, index)
  }
}

/** `between` marks where one thing a person does ends and the next begins. */
type Run<K extends Op["kind"]> = (
  store: Store,
  op: Extract<Op, { kind: K }>,
  world: World,
  between: () => void,
) => void

const runs: { [K in Op["kind"]]: Run<K> } = {
  add: (store, op, world) => addTo(world, store, op),
  delete: (store, { id }) => store.deleteBlock(model(store, id)),
  regret(store, { id }, _world, between) {
    store.captureSync()
    store.deleteBlock(model(store, id))
    store.captureSync()
    between()
    store.undo()
  },
  move(store, { id, parent: to, index }) {
    const block = model(store, id)
    const siblings = model(store, to).children.filter((child) => child.id !== id)
    const sibling = siblings[index] ?? null
    store.moveBlocks([block], model(store, to), sibling, true)
  },
  nest(store, { id }) {
    const siblings = parent(store, id).children
    const above = siblings[siblings.indexOf(model(store, id)) - 1]
    store.moveBlocks([model(store, id)], above)
  },
  unnest(store, { id }) {
    const block = model(store, id)
    const above = parent(store, id)
    const grand = parent(store, above.id)
    const later = above.children.slice(above.children.indexOf(block) + 1)
    if (later.length) store.moveBlocks(later, block)
    store.moveBlocks([block], grand, above, false)
  },
  split: (store, op) => split(store, op),
  join(store, { id }) {
    const block = model(store, id)
    const above = parent(store, id)
    const previous = above.children[above.children.indexOf(block) - 1]
    previous.text?.join(block.text as never)
    store.deleteBlock(block, { bringChildrenTo: above })
  },
  turn: (store, op) => turn(store, op),
  prop: (store, { id, key, value }) => store.updateBlock(model(store, id), { [key]: value }),
  type: (store, { id, at, text }) => model(store, id).text?.insert(text, at, {}),
  erase: (store, { id, at, length }) => model(store, id).text?.delete(at, length),
  bold: (store, { id, at, length, on }) => model(store, id).text?.format(at, length, { bold: on || null }),
  replace: (store, { id, text }, world) => store.updateBlock(model(store, id), { text: world.library.text(text) }),
  extract(store, { id, newId }, world) {
    const block = model(store, id)
    const above = parent(store, id)
    const text = world.library.text(String(block.text))
    store.addBlock("affine:paragraph", { id: newId, text }, above, above.children.indexOf(block) + 1)
    store.updateBlock(block, { text: world.library.text("") })
  },
  drag(store, { id, at, length, to, index }) {
    const from = model(store, id).text!
    const words = String(from).slice(at, at + length)
    from.delete(at, length)
    model(store, to).text?.insert(words, index, {})
  },
}

/** Runs `work` so that all it does goes out as one update, as the page sends what a person does. */
export function asOne(world: World, person: Person, work: (between: () => void) => void): void {
  const { offline } = person
  let from = person.held.length
  const close = (): void => {
    const made = person.held.splice(from)
    if (made.length) {
      const update = made.length > 1 ? Y.mergeUpdates(made) : made[0]
      world.actions.add(update)
      person.held.push(update)
    }
    from = person.held.length
  }
  person.offline = true
  work(close)
  close()
  person.offline = offline
  if (!offline) send(world, person)
}

/**
 * One thing `person` does, sent as one update, or, `apart`, each of its transactions on its own, which no page
 * does and which only has to be safe.
 */
export function run(world: World, person: Person, op: Op, apart = false): void {
  const go = (between: () => void) => (runs[op.kind] as Run<Op["kind"]>)(person.store, op, world, between)
  if (apart) go(() => {})
  else asOne(world, person, go)
}

/** Runs `work` and records what reaches the gateway from `person` as one change. */
export function recording(world: World, person: Person, work: () => void): ChangeRecord {
  const recorder = new ChangeRecorder()
  const listen = (tr: Y.Transaction) => {
    if (tr.origin === person.name) recorder.add(tr, { oneAction: world.marked })
  }
  world.server.on("afterTransaction", listen)
  try {
    work()
  } finally {
    world.server.off("afterTransaction", listen)
  }
  // As it would be read back from the database.
  return JSON.parse(JSON.stringify(recorder.record())) as ChangeRecord
}

/**
 * Sends what a person has held back: each update on its own, or all merged into one. `claim` says whether what
 * is sent is marked as one action, whatever it holds; left out, each keeps the mark it has, and a merged update
 * has none.
 */
export function flush(world: World, person: Person, merged = false, claim?: boolean): void {
  person.offline = false
  if (merged && person.held.length > 1) person.held = [Y.mergeUpdates(person.held)]
  for (const update of person.held) {
    if (claim === true) world.actions.add(update)
    if (claim === false) world.actions.delete(update)
  }
  send(world, person)
}

interface Delta {
  insert: string
  attributes?: { bold?: boolean }
}

/** The note as the model describes it, read straight from the document. */
export function read(doc: Y.Doc): Note {
  const blocks = new Map<string, Block>()
  for (const [id, raw] of doc.getMap<Y.Map<unknown>>("blocks")) {
    const block: Block = {
      flavour: raw.get("sys:flavour") as string,
      children: (raw.get("sys:children") as Y.Array<string>).toArray(),
      stamp: 0,
    }
    const text = raw.get("prop:text")
    if (text instanceof Y.Text) {
      block.text = (text.toDelta() as Delta[]).flatMap((part) =>
        part.insert.split("").map((c) => ({ c, bold: part.attributes?.bold === true })),
      )
    }
    if (raw.has("prop:type")) block.type = raw.get("prop:type") as string
    if (raw.has("prop:checked")) block.checked = raw.get("prop:checked") as boolean
    blocks.set(id, block)
  }
  return { blocks }
}

/** A gateway and three people, on a note with a page, a note block and whatever `seed` adds under it. */
export function openWorld(library: BlockSuite, seed: Op[], salt = 0): World {
  const ids = random(salt ^ 0x5eed)
  const client = (): number => 1 + ids.below(0x7fffffff)
  const world: World = { library, server: new Y.Doc(), people: [], client, actions: new WeakSet(), marked: false }
  world.server.clientID = client()
  const author = library.createStore()
  author.spaceDoc.clientID = client()
  author.addBlock("affine:page", { id: "page" })
  author.addBlock("affine:note", { id: "note" }, "page")
  for (const op of seed) (runs[op.kind] as Run<Op["kind"]>)(author, op, world, () => {})
  Y.applyUpdate(world.server, Y.encodeStateAsUpdate(author.spaceDoc), "seed")
  author.close()
  for (const name of ["agent", "ben", "cam"]) join(world, name)
  return world
}

export function seeded(ops: Op[]): Note {
  const note: Note = {
    blocks: new Map([
      ["page", { flavour: "affine:page", children: ["note"], stamp: 0 }],
      ["note", { flavour: "affine:note", children: [], stamp: 0 }],
    ]),
  }
  for (const op of ops) applyOp(note, op)
  return note
}

/** The gateway lets the note go and loads it again, as it does between edits. */
export function reload(world: World): void {
  const loaded = new Y.Doc()
  loaded.clientID = world.client()
  Y.applyUpdate(loaded, Y.encodeStateAsUpdate(world.server))
  world.server.destroy()
  world.server = loaded
}

export function closeWorld(world: World): void {
  for (const person of world.people) person.store.close()
  world.server.destroy()
}
