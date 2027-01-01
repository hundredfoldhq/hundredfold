/**
 * Two people on one note in this process: each types, splits, joins, turns blocks into another kind, removes them and
 * undoes, on a page that hears of the other late, loses its connection, sends again what was not confirmed, and is
 * answered by a gateway that restarts. Every key typed is a character nothing else holds, so that it can be counted
 * wherever it has gone.
 */
import type { Database } from "better-sqlite3"
import * as Y from "yjs"
import type { Author, Listener, LiveNote, LiveNotes } from "../live-types.js"
import { testNotes, writing, type Running } from "./in-process.js"
import { addNoteRow, diff, onDisk, PERSON, stateVector, writeStart, yes } from "./live-world.js"

/** `alone`: nobody else does anything. `turns`: the other removes and turns blocks. `types`: they type as well. */
export type Mode = "alone" | "turns" | "types"

export interface Copy {
  id: string
  block: string
  /** The gateway wrote it, not a page. */
  gateway: boolean
  /** In a block that can be reached from the page, as an editor draws it. */
  shown: boolean
}

/** One key of one action on a page. */
export interface Act {
  seq: number
  who: string
  label: string
  op: "+" | "-"
  key: string
  id: string
}

export interface Outcome {
  typed: string[]
  copies: Map<string, Copy[]>
  /** Keys still offered back as put nowhere. */
  listed: Set<string>
  acts: Act[]
  log: string[]
}

const FIRST_KEY = 0x4e00
const isKey = (char: string): boolean => char >= "\u4e00" && char <= "\u9fff"
const keysIn = (text: string): string[] => [...text].filter(isKey)

type Block = Y.Map<unknown>
const blocks = (doc: Y.Doc): Y.Map<Block> => doc.getMap("blocks")
const kids = (doc: Y.Doc, id: string): Y.Array<string> => blocks(doc).get(id)!.get("sys:children") as Y.Array<string>
const textOf = (doc: Y.Doc, id: string): Y.Text => blocks(doc).get(id)!.get("prop:text") as Y.Text
const texts = (doc: Y.Doc): string[] =>
  blocks(doc).has("note") ? kids(doc, "note").toArray().filter((id) => blocks(doc).get(id)?.get("prop:text") instanceof Y.Text) : []

/** A block with `words`, directly after `after`, as the editor places what a split or a change of kind makes. */
export function put(doc: Y.Doc, id: string, words: string, after?: string, kind?: [flavour: string, type: string]): void {
  const like = after === undefined ? undefined : blocks(doc).get(after)
  const [flavour, type] = kind ?? [String(like?.get("sys:flavour") ?? "affine:paragraph"), String(like?.get("prop:type") ?? "text")]
  const block: Block = new Y.Map<unknown>()
  block.set("sys:id", id)
  block.set("sys:flavour", flavour)
  block.set("prop:type", type)
  block.set("sys:children", new Y.Array<string>())
  block.set("prop:text", new Y.Text(words))
  blocks(doc).set(id, block)
  const list = kids(doc, "note")
  const at = after === undefined ? -1 : list.toArray().indexOf(after)
  list.insert(at < 0 ? list.length : at + 1, [id])
}

export function takeAway(doc: Y.Doc, id: string): void {
  const at = kids(doc, "note").toArray().indexOf(id)
  if (at >= 0) kids(doc, "note").delete(at, 1)
  blocks(doc).delete(id)
}

/** Every key a document holds, each where it is. */
export function copiesIn(doc: Y.Doc, writers: ReadonlySet<number>): Map<string, Copy[]> {
  const shown = new Set<string>()
  const show = (id: unknown): void => {
    if (typeof id !== "string" || shown.has(id) || !blocks(doc).has(id)) return
    shown.add(id)
    kids(doc, id).toArray().forEach(show)
  }
  show("page")
  const found = new Map<string, Copy[]>()
  for (const [block, held] of blocks(doc)) {
    const text = held.get("prop:text")
    if (!(text instanceof Y.Text)) continue
    for (let item = text._start; item; item = item.right) {
      if (item.deleted || !(item.content instanceof Y.ContentString)) continue
      const { client, clock } = item.id
      ;[...item.content.str].forEach((key, i) => {
        if (!isKey(key)) return
        const copy = { id: `${client}:${clock + i}`, block, gateway: !writers.has(client), shown: shown.has(block) }
        found.set(key, [...(found.get(key) ?? []), copy])
      })
    }
  }
  return found
}

export function random(seed: number) {
  // Mixed first: neighbouring seeds would otherwise start alike.
  let state = (Math.imul(seed, 2654435761) >>> 0) % 2147483646 + 1
  const below = (most: number): number => (state = (state * 48271) % 2147483647) % most
  return { below, one: <T>(from: readonly T[]): T => from[below(from.length)]! }
}
type Random = ReturnType<typeof random>

class Editor {
  readonly doc = new Y.Doc()
  readonly history: Y.UndoManager
  /** What it has made that the gateway has not said is safe, and how many of those it has sent on this connection. */
  private held: Uint8Array[] = []
  private sent = 0
  private inbox: Uint8Array[] = []
  private connection?: Listener
  private unlisten = (): void => {}
  connected = false
  /** For a spy: after each thing sent again. */
  sentAgain?: () => Promise<void>

  constructor(readonly name: string, readonly by: Author, private readonly acts: Act[], private readonly seq: () => number) {
    blocks(this.doc)
    this.doc.on("update", (update: Uint8Array, origin: unknown) => void (origin !== "gateway" && this.held.push(update)))
    this.history = new Y.UndoManager(blocks(this.doc), { captureTimeout: 0, trackedOrigins: new Set([null]) })
    this.doc.on("afterTransaction", (tr: Y.Transaction) => void (tr.local && tr.origin !== "gateway" && this.watch(tr)))
  }

  private label = ""
  private watch(tr: Y.Transaction): void {
    const seq = this.seq()
    const note = (op: Act["op"], struct: unknown): void => {
      if (!(struct instanceof Y.Item) || !(struct.content instanceof Y.ContentString)) return
      const { client, clock } = struct.id
      ;[...struct.content.str].forEach((key, i) => {
        if (isKey(key)) this.acts.push({ seq, who: this.name, label: this.label, op, key, id: `${client}:${clock + i}` })
      })
    }
    const from = tr.beforeState.get(this.doc.clientID) ?? 0
    for (const struct of this.doc.store.clients.get(this.doc.clientID) ?? []) if (struct.id.clock >= from) note("+", struct)
    Y.iterateDeletedStructs(tr, tr.deleteSet, (struct) => note("-", struct))
  }

  act(label: string, work: () => void): void {
    this.label = label
    this.doc.transact(work)
  }

  back(redo: boolean): void {
    this.label = redo ? "redo" : "undo"
    if (redo) this.history.redo()
    else this.history.undo()
  }

  /** Connects: what was not confirmed goes again one by one, and then whatever either side still lacks. */
  async connect(note: LiveNote): Promise<void> {
    this.cut()
    this.inbox = []
    this.connection = { changed: (update, from) => void (from !== this.connection && this.inbox.push(update)) }
    this.unlisten = note.listen(this.connection, this.by)
    this.connected = true
    while (this.sent < this.held.length) {
      await this.send(note)
      await this.sentAgain?.()
    }
    await note.apply(Y.encodeStateAsUpdate(this.doc, await stateVector(note)), this.by, { oneAction: false, from: this.connection })
    Y.applyUpdate(this.doc, await diff(note, Y.encodeStateVector(this.doc)), "gateway")
  }

  cut(): void {
    this.unlisten()
    this.connected = false
    this.sent = 0
  }

  async send(note: LiveNote): Promise<void> {
    if (!this.connected || this.sent >= this.held.length) return
    const answer = await note.apply(this.held[this.sent++]!, this.by, { oneAction: true, from: this.connection })
    if ("refused" in answer) throw new Error(`Refused: ${answer.refused}`)
  }

  hear(): void {
    const update = this.inbox.shift()
    if (update) Y.applyUpdate(this.doc, update, "gateway")
  }

  /** The gateway says that what it was sent is safe. */
  confirmed(): void {
    this.held = this.held.slice(this.sent)
    this.sent = 0
  }

  get waiting(): boolean {
    return this.sent < this.held.length || this.inbox.length > 0
  }
}

/** What one step of a round does, and how often it is picked. */
type Step = [weight: number, work: () => void | Promise<void>]

class Round {
  private readonly rng: Random
  private readonly acts: Act[] = []
  private readonly typed: string[] = []
  private readonly log: string[] = []
  private readonly noteId: string
  private live!: LiveNotes
  private note!: LiveNote
  private readonly helpers: Running[] = []
  private typist!: Editor
  private other!: Editor
  private made = 0
  private seq = 0

  constructor(private readonly db: Database, private readonly mode: Mode, seed: number, private readonly spy?: Spy) {
    this.rng = random(seed)
    this.noteId = addNoteRow(db)
    const next = (): number => ++this.seq
    this.typist = new Editor("typist", { person: "user:ann" }, this.acts, next)
    this.other = new Editor("other", { person: "user:ben" }, this.acts, next)
    // Which of two writers' words come first where both wrote goes by their numbers, so these are the seed's too.
    for (const page of [this.typist, this.other]) page.doc.clientID = 1 + this.rng.below(2 ** 31 - 2)
  }

  private open(): void {
    this.live = testNotes(this.db, {}, this.helpers)
    this.note = this.live.open(this.noteId)
  }

  private newId = (): string => `b${++this.made}`

  private type(page: Editor): void {
    if (!texts(page.doc).length) page.act("add", () => put(page.doc, this.newId(), ""))
    const text = textOf(page.doc, this.rng.one(texts(page.doc)))
    let at = this.rng.below(text.length + 1)
    for (let n = this.rng.below(4); n >= 0; n--) {
      const key = String.fromCharCode(FIRST_KEY + this.typed.length)
      this.typed.push(key)
      page.act("type", () => text.insert(at++, key))
      this.log.push(`${page.name} types ${key}`)
    }
  }

  private split(page: Editor): void {
    const ids = texts(page.doc)
    if (!ids.length) return
    const id = this.rng.one(ids)
    const words = textOf(page.doc, id).toString()
    const at = this.rng.below(words.length + 1)
    const fresh = this.newId()
    page.act("split", () => {
      put(page.doc, fresh, words.slice(at), id)
      textOf(page.doc, id).delete(at, words.length - at)
    })
    this.log.push(`${page.name} splits ${id} at ${at} of ${words} into ${fresh}`)
  }

  private join(page: Editor): void {
    const ids = texts(page.doc)
    if (ids.length < 2) return
    const at = 1 + this.rng.below(ids.length - 1)
    const [first, second] = [ids[at - 1]!, ids[at]!]
    page.act("join", () => {
      textOf(page.doc, first).insert(textOf(page.doc, first).length, textOf(page.doc, second).toString())
      takeAway(page.doc, second)
    })
    this.log.push(`${page.name} joins ${second} into ${first}`)
  }

  private turn(page: Editor): void {
    const ids = texts(page.doc)
    if (!ids.length) return
    const id = this.rng.one(ids)
    const fresh = this.newId()
    const list = blocks(page.doc).get(id)!.get("sys:flavour") === "affine:list"
    page.act("turn", () => {
      put(page.doc, fresh, textOf(page.doc, id).toString(), id, list ? ["affine:paragraph", "text"] : ["affine:list", "bulleted"])
      takeAway(page.doc, id)
    })
    this.log.push(`${page.name} turns ${id} into ${fresh}`)
  }

  private remove(page: Editor): void {
    const ids = texts(page.doc)
    if (ids.length < 2) return
    const id = this.rng.one(ids)
    page.act("remove", () => takeAway(page.doc, id))
    this.log.push(`${page.name} removes ${id}`)
  }

  private back(page: Editor): void {
    const redo = this.rng.below(3) === 0
    page.back(redo)
    this.log.push(`${page.name} ${redo ? "redoes" : "undoes"}`)
  }

  private async cut(page: Editor): Promise<void> {
    if (!page.connected) return page.connect(this.note)
    page.cut()
    this.log.push(`${page.name} is cut off`)
  }

  private async restart(): Promise<void> {
    this.typist.cut()
    this.other.cut()
    await this.live.close()
    this.open()
    this.log.push("the gateway restarts")
  }

  private killHelper(): void {
    this.helpers.at(-1)?.end("killed")
    this.log.push("the helper is killed")
  }

  private steps(): Step[] {
    const { typist, other, mode } = this
    const shared = mode !== "alone"
    return [
      [10, () => this.type(typist)],
      [3, () => this.split(typist)],
      [2, () => this.join(typist)],
      [2, () => this.back(typist)],
      [shared ? 1 : 0, () => this.remove(other)],
      [shared ? 2 : 0, () => this.turn(other)],
      [mode === "types" ? 3 : 0, () => this.type(other)],
      [8, () => typist.send(this.note)],
      [8, () => other.send(this.note)],
      [8, () => typist.hear()],
      [8, () => other.hear()],
      [2, () => typist.confirmed()],
      [2, () => other.confirmed()],
      [1, () => this.cut(typist)],
      [1, () => this.cut(other)],
      [0.2, () => this.killHelper()],
      [0.3, () => this.restart()],
    ]
  }

  private async settle(): Promise<void> {
    for (const page of [this.typist, this.other, this.typist, this.other]) {
      await page.connect(this.note)
      for (const one of [this.typist, this.other]) await this.catchUp(one)
    }
  }

  private async catchUp(page: Editor): Promise<void> {
    while (page.connected && page.waiting) {
      await page.send(this.note)
      page.hear()
      if (this.spy) await this.spy(["settling"], this.note, this.acts)
    }
  }

  async play(length: number): Promise<Outcome> {
    this.open()
    await this.note.write(PERSON, writing((doc) => ({ result: writeStart(doc) })), yes, "made")
    await this.typist.connect(this.note)
    await this.other.connect(this.note)
    const { spy } = this
    if (spy) for (const page of [this.typist, this.other]) {
      page.sentAgain = () => spy([...this.log.splice(0), `${page.name} sends again`], this.note, this.acts)
    }
    const steps = this.steps()
    const total = steps.reduce((sum, [weight]) => sum + weight, 0)
    for (let step = 0; step < length; step++) {
      let roll = (this.rng.below(100_000) / 100_000) * total
      await steps.find(([weight]) => (roll -= weight) < 0)![1]()
      if (this.spy) await this.spy(this.log.splice(0), this.note, this.acts)
    }
    await this.settle()
    this.typist.cut()
    this.other.cut()
    await this.live.close()
    const rows = this.db.prepare("SELECT text FROM human_note_unplaced WHERE note_id = ?").pluck().all(this.noteId) as string[]
    const writers = new Set([this.typist.doc.clientID, this.other.doc.clientID])
    return {
      typed: this.typed,
      copies: copiesIn(onDisk(this.db, this.noteId), writers),
      listed: new Set(keysIn(rows.join(""))),
      acts: this.acts,
      log: this.log,
    }
  }
}

/** Told after each step what was done, for following one key. */
export type Spy = (done: string[], note: LiveNote, acts: readonly Act[]) => Promise<void>

export const playRound = (db: Database, mode: Mode, seed: number, length = 120, spy?: Spy): Promise<Outcome> =>
  new Round(db, mode, seed, spy).play(length)

export interface Faults {
  /** Keys the note holds more than once, where the gateway wrote one of the copies. */
  twice: string[]
  /** The same, where two pages wrote them and the gateway had no part in it. */
  byPages: string[]
  /** Keys offered back as put nowhere that the note holds. */
  listed: string[]
  /** Keys in no place at all that nobody took out. */
  lost: string[]
  /** Keys rightly offered back: the note holds them nowhere. Not a fault, but there should be few. */
  offered: string[]
}

/** Actions that took a key out and did not write it again. */
function takenOutBy(acts: readonly Act[], key: string): boolean {
  const last = new Map<number, { plus: number; minus: number }>()
  for (const act of acts) {
    if (act.key !== key) continue
    const one = last.get(act.seq) ?? { plus: 0, minus: 0 }
    one[act.op === "+" ? "plus" : "minus"]++
    last.set(act.seq, one)
  }
  return [...last.values()].some(({ plus, minus }) => minus > plus)
}

export function faultsOf({ typed, copies, listed, acts }: Outcome): Faults {
  const shown = (key: string): Copy[] => (copies.get(key) ?? []).filter((copy) => copy.shown)
  const doubled = typed.filter((key) => shown(key).length > 1)
  return {
    twice: doubled.filter((key) => shown(key).some((copy) => copy.gateway)),
    byPages: doubled.filter((key) => shown(key).every((copy) => !copy.gateway)),
    listed: typed.filter((key) => listed.has(key) && shown(key).length > 0),
    offered: typed.filter((key) => listed.has(key) && !copies.has(key)),
    lost: typed.filter((key) => !copies.has(key) && !listed.has(key) && !takenOutBy(acts, key)),
  }
}
