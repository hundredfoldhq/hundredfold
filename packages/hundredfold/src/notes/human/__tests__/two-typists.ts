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

/**
 * `alone`: nobody else does anything. `turns`: the other removes and turns blocks. `types`: they type as well. `both`: each
 * does all there is to do, and a third page reads along and changes nothing.
 */
export type Mode = "alone" | "turns" | "types" | "both"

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
  /**
   * What the note said once every page had everything, after each of them had answered a sync again, and after somebody had
   * who wrote nothing and last heard of it at any moment of its past.
   */
  answered: [before: string, again: string, past: string]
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

export type Words = { insert: string; attributes?: Record<string, unknown> }[]

/** What a text says from `at` on, with its formatting, as the editor copies it. */
export function wordsFrom(text: Y.Text, at = 0): Words {
  let past = 0
  return (text.toDelta() as Words).flatMap(({ insert, attributes }) => {
    const words = insert.slice(Math.max(0, at - past))
    past += insert.length
    return words ? [{ insert: words, ...(attributes && { attributes }) }] : []
  })
}

function textWith(words: string | Words): Y.Text {
  if (typeof words === "string") return new Y.Text(words)
  const text = new Y.Text()
  text.applyDelta(words)
  return text
}

/** A block with `words`, directly after `after`, as the editor places what a split or a change of kind makes. */
export function put(doc: Y.Doc, id: string, words: string | Words, after?: string, kind?: [flavour: string, type: string]): void {
  const like = after === undefined ? undefined : blocks(doc).get(after)
  const [flavour, type] = kind ?? [String(like?.get("sys:flavour") ?? "affine:paragraph"), String(like?.get("prop:type") ?? "text")]
  const block: Block = new Y.Map<unknown>()
  block.set("sys:id", id)
  block.set("sys:flavour", flavour)
  block.set("prop:type", type)
  block.set("sys:children", new Y.Array<string>())
  block.set("prop:text", textWith(words))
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
  /** It has heard something since it made what is not confirmed. */
  private heard = false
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

  /**
   * Connects: what was not confirmed goes again one by one, and then whatever either side still lacks. `loaded`: the page
   * was closed meanwhile and has its document but not its updates, so that all it did goes in the answer to the sync. Not
   * where it has heard something since: words typed into what that took away are then in the updates alone.
   */
  async connect(note: LiveNote, loaded = false): Promise<void> {
    this.cut()
    this.inbox = []
    if (loaded && !this.heard) this.held = []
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
    if (!update) return
    Y.applyUpdate(this.doc, update, "gateway")
    this.heard ||= this.held.length > 0
  }

  /** The gateway says that what it was sent is safe. */
  confirmed(): void {
    this.held = this.held.slice(this.sent)
    this.sent = 0
    this.heard &&= this.held.length > 0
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
  private reader!: Editor
  private made = 0
  private seq = 0
  /** The note as it was after each change of it. */
  private readonly past: Uint8Array[] = []
  private readonly following = new Y.Doc()

  constructor(
    private readonly db: Database, private readonly mode: Mode, seed: number,
    private readonly spy?: Spy, private readonly rich = false,
  ) {
    this.rng = random(seed)
    this.noteId = addNoteRow(db)
    const next = (): number => ++this.seq
    this.typist = new Editor("typist", { person: "user:ann" }, this.acts, next)
    this.other = new Editor("other", { person: "user:ben" }, this.acts, next)
    // Which of two writers' words come first where both wrote goes by their numbers, so these are the seed's too.
    for (const page of [this.typist, this.other]) page.doc.clientID = 1 + this.rng.below(2 ** 31 - 2)
    this.reader = new Editor("reader", { person: "user:cam" }, this.acts, next)
    this.reader.doc.clientID = 1 + random(seed + 2_000_003).below(2 ** 31 - 2)
    const writers = random(seed + 1_000_003)
    this.writer = () => 1 + writers.below(2 ** 31 - 2)
  }

  private readonly writer: () => number

  private open(): void {
    this.live = testNotes(this.db, { writer: this.writer }, this.helpers)
    this.note = this.live.open(this.noteId)
    const changed = (update: Uint8Array): void => {
      Y.applyUpdate(this.following, update)
      this.past.push(Y.encodeStateAsUpdate(this.following))
    }
    this.note.listen({ changed }, this.reader.by)
  }

  private newId = (): string => `b${++this.made}`

  private type(page: Editor): void {
    if (!texts(page.doc).length) page.act("add", () => put(page.doc, this.newId(), ""))
    const text = textOf(page.doc, this.rng.one(texts(page.doc)))
    let at = this.rng.below(text.length + 1)
    const marks = this.rich && this.rng.below(3) === 0 ? { bold: true } : undefined
    for (let n = this.rng.below(4); n >= 0; n--) {
      const key = String.fromCharCode(FIRST_KEY + this.typed.length)
      this.typed.push(key)
      page.act("type", () => text.insert(at++, key, marks))
      this.log.push(`${page.name} types ${key}`)
    }
  }

  private erase(page: Editor): void {
    const ids = texts(page.doc).filter((id) => textOf(page.doc, id).length)
    if (!ids.length) return
    const text = textOf(page.doc, this.rng.one(ids))
    const at = this.rng.below(text.length)
    const gone = text.toString().slice(at, at + 1 + this.rng.below(2))
    page.act("erase", () => text.delete(at, gone.length))
    this.log.push(`${page.name} erases ${gone}`)
  }

  private split(page: Editor): void {
    const ids = texts(page.doc)
    if (!ids.length) return
    const id = this.rng.one(ids)
    const words = textOf(page.doc, id).toString()
    const at = this.rng.below(words.length + 1)
    const fresh = this.newId()
    page.act("split", () => {
      put(page.doc, fresh, wordsFrom(textOf(page.doc, id), at), id)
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
      const text = textOf(page.doc, first)
      text.applyDelta([{ retain: text.length }, ...wordsFrom(textOf(page.doc, second))])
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
      put(page.doc, fresh, wordsFrom(textOf(page.doc, id)), id, list ? ["affine:paragraph", "text"] : ["affine:list", "bulleted"])
      takeAway(page.doc, id)
    })
    this.log.push(`${page.name} turns ${id} into ${fresh}`)
  }

  /** Takes some letters out of one place and puts them into another, in the same text or not. */
  private drag(page: Editor): void {
    const ids = texts(page.doc).filter((id) => textOf(page.doc, id).length)
    if (!ids.length) return
    const from = this.rng.one(ids)
    const into = this.rng.one(texts(page.doc))
    const at = this.rng.below(textOf(page.doc, from).length)
    const length = Math.min(1 + this.rng.below(5), textOf(page.doc, from).length - at)
    let past = 0
    const words = wordsFrom(textOf(page.doc, from), at).flatMap((one) => {
      const insert = one.insert.slice(0, Math.max(0, length - past))
      past += one.insert.length
      return insert ? [{ ...one, insert }] : []
    })
    page.act("drag", () => {
      textOf(page.doc, from).delete(at, length)
      const to = this.rng.below(textOf(page.doc, into).length + 1)
      textOf(page.doc, into).applyDelta([...(to ? [{ retain: to }] : []), ...words])
      this.log.push(`${page.name} drags ${words.map(({ insert }) => insert).join("")} from ${from} into ${into} at ${to}`)
    })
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
    if (!page.connected) return page.connect(this.note, this.rich && this.rng.below(2) === 0)
    page.cut()
    this.log.push(`${page.name} is cut off`)
  }

  private async restart(): Promise<void> {
    for (const page of this.pages) page.cut()
    await this.live.close()
    this.open()
    this.log.push("the gateway restarts")
  }

  private killHelper(): void {
    this.helpers.at(-1)?.end("killed")
    this.log.push("the helper is killed")
  }

  private steps(): Step[] {
    const { typist, other, mode, rich } = this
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
      [rich ? 3 : 0, () => this.erase(typist)],
      [rich && shared ? 1.5 : 0, () => this.erase(other)],
      [0.2, () => this.killHelper()],
      [0.3, () => this.restart()],
      ...(mode === "both" ? this.stepsOfBoth() : []),
    ]
  }

  private stepsOfBoth(): Step[] {
    const { typist, other, reader, rich } = this
    return [
      [2, () => this.drag(typist)],
      [2, () => this.drag(other)],
      [2, () => this.split(other)],
      [1.5, () => this.join(other)],
      [1.5, () => this.turn(typist)],
      [0.5, () => this.remove(typist)],
      [2, () => this.back(other)],
      [3, () => this.type(other)],
      [rich ? 1.5 : 0, () => this.erase(other)],
      [5, () => reader.hear()],
      [1.5, () => this.cut(reader)],
    ]
  }

  private get pages(): Editor[] {
    return this.mode === "both" ? [this.typist, this.other, this.reader] : [this.typist, this.other]
  }

  private async connectAll(): Promise<void> {
    for (const page of this.pages) {
      await page.connect(this.note)
      for (const one of this.pages) await this.catchUp(one)
    }
  }

  private async says(): Promise<string> {
    const doc = new Y.Doc()
    Y.applyUpdate(doc, await diff(this.note))
    return texts(doc).map((id) => `${id}: ${textOf(doc, id).toString()}`).join("\n")
  }

  /** Once everybody has told and heard everything, whoever connects again changes nothing. */
  private async settle(): Promise<Outcome["answered"]> {
    await this.connectAll()
    const before = await this.says()
    await this.connectAll()
    const again = await this.says()
    for (const had of this.past.splice(0)) {
      await this.note.apply(Y.diffUpdate(had, await stateVector(this.note)), this.reader.by, { oneAction: false })
    }
    return [before, again, await this.says()]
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
    if (this.mode === "both") await this.reader.connect(this.note)
    const { spy } = this
    if (spy) for (const page of this.pages) {
      page.sentAgain = () => spy([...this.log.splice(0), `${page.name} sends again`], this.note, this.acts)
    }
    const steps = this.steps()
    const total = steps.reduce((sum, [weight]) => sum + weight, 0)
    for (let step = 0; step < length; step++) {
      let roll = (this.rng.below(100_000) / 100_000) * total
      await steps.find(([weight]) => (roll -= weight) < 0)![1]()
      if (this.spy) await this.spy(this.log.splice(0), this.note, this.acts)
    }
    const answered = await this.settle()
    for (const page of this.pages) page.cut()
    await this.live.close()
    const rows = this.db.prepare("SELECT text FROM human_note_unplaced WHERE note_id = ?").pluck().all(this.noteId) as string[]
    const writers = new Set([this.typist.doc.clientID, this.other.doc.clientID])
    return {
      typed: this.typed,
      copies: copiesIn(onDisk(this.db, this.noteId), writers),
      listed: new Set(keysIn(rows.join(""))),
      acts: this.acts,
      log: this.log,
      answered,
    }
  }
}

/** Told after each step what was done, for following one key. */
export type Spy = (done: string[], note: LiveNote, acts: readonly Act[]) => Promise<void>

/** `rich`: some of the words are bold, both erase letters, and a page may have been closed while it was away. */
export const playRound = (
  db: Database, mode: Mode, seed: number, length = 120, { spy, rich }: { spy?: Spy; rich?: boolean } = {},
): Promise<Outcome> => new Round(db, mode, seed, spy, rich).play(length)

export interface Faults {
  /** Keys the note holds more than once, where the gateway wrote one of the copies. */
  twice: string[]
  /** The same, where two pages wrote them and the gateway had no part in it. */
  byPages: string[]
  /** Keys offered back as put nowhere that the note holds. */
  listed: string[]
  /** Keys in no place at all that nobody took out. */
  lost: string[]
  /** Keys somebody erased, and nothing put back, that are there all the same. Some are: see `forward.ts`. */
  standing: string[]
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

/** Whether `key` was erased by somebody as one letter, and no undo or redo has touched it. */
const erased = (acts: readonly Act[], key: string): boolean => {
  const about = acts.filter((act) => act.key === key)
  return about.some(({ label }) => label === "erase") && !about.some(({ label }) => label === "undo" || label === "redo")
}

export function faultsOf({ typed, copies, listed, acts }: Outcome): Faults {
  const shown = (key: string): Copy[] => (copies.get(key) ?? []).filter((copy) => copy.shown)
  const doubled = typed.filter((key) => shown(key).length > 1)
  return {
    twice: doubled.filter((key) => shown(key).some((copy) => copy.gateway)),
    byPages: doubled.filter((key) => shown(key).every((copy) => !copy.gateway)),
    listed: typed.filter((key) => listed.has(key) && shown(key).length > 0),
    standing: typed.filter((key) => shown(key).length > 0 && erased(acts, key)),
    offered: typed.filter((key) => listed.has(key) && !copies.has(key)),
    lost: typed.filter((key) => !copies.has(key) && !listed.has(key) && !takenOutBy(acts, key)),
  }
}
