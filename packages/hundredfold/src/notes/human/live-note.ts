/**
 * The gateway's side of one open note: who listens, what waits, what is accepted and not yet written, and one queue of
 * what is asked of the helper, so that one thing is done to the note at a time.
 */
import type { Database } from "better-sqlite3"
import { isDeepStrictEqual } from "node:util"
import { logger } from "../../shared/logger.js"
import { HEAP_HIGH, HelperDied, type HelperHost } from "./helper-host.js"
import { CPU_ALLOWANCE_MS, type AppliedUpdate, type Results, type Seen, type ToHelper } from "./helper-protocol.js"
import type { NamedRead, NamedWrite } from "./helper-works.js"
import { MAX_NEW_WRITERS, MAX_UPDATE_BYTES } from "./live-bounds.js"
import { GUARD, type Guard } from "./live-guard.js"
import { foldParts, storedParts } from "./live-store.js"
import type { Applied, Arrival, Author, Listener, Refusal, Unplaced } from "./live-types.js"
import { Unwritten } from "./live-unwritten.js"
import { Waiting, type Held } from "./live-waiting.js"
import type { Break } from "./repair.js"

/** After the first change that is not on the disk. The write itself has the rest of the quarter second. */
const WRITE_AFTER_MS = 200
const WRITE_AGAIN_MS = 1_000
/** How long a broken tree has to mend itself, and how long anything waits for that. */
const SOUND_WITHIN_MS = 2_000
/** How long a note stays loaded with nobody holding it. */
const KEEP_MS = 60_000
/** A log this long is folded into the state while the note is still open. */
const FOLD_AT_ROWS = 500
/** Words for search are asked for this often at most, and once a note has been quiet this long. */
const WORDS_EVERY_MS = 1_000
/** A note that took this long to load is near what can be: nothing more is taken that adds to it. */
const NEAR_LOAD_MS = CPU_ALLOWANCE_MS / 2
/** A large note that has changed is loaded afresh once it has been quiet this long, to see how long that takes. */
const MEASURE_AFTER_MS = 30_000
const MEASURE_FROM_BYTES = 1024 * 1024
/** How often what another helper took away with it is sent again. */
const ATTEMPTS = 5
/** How many repairs may end the helper before the tree is left broken. */
const REPAIRS = 2
/** After a repair that failed otherwise. Each try loads the note again, which a large note has not the time for often. */
const REPAIR_AGAIN_MS = 30_000

export const nameOf = (by: Author): string => ("person" in by ? by.person : (by.agent ?? "unrecorded"))

/** What is refused, thrown from wherever that is found. */
export class Refused extends Error {
  constructor(readonly why: Refusal) {
    super(`Refused: ${why}`)
  }
}

type Message<K> = Omit<Extract<ToHelper, { kind: K }>, "note">
type Sent = Exclude<ToHelper["kind"], "load" | "drop">

/** What all open notes share. */
export interface Shared {
  db: Database
  host: HelperHost
  guard: Guard
  /** Turns a person's connections away from every note. */
  stopPerson(person: string): void
  /** The helper's heap is high: the quietest notes are dropped from it. */
  relieve(): void
  /** Whether this person may be given this note, with what their connections hold open already. */
  roomToOpen(person: string, note: Note): boolean
  forget(noteId: string): void
  /** What is read off this note's document has been stored anew. */
  changed(noteId: string): void
}

/** Whether `may` allows it: one that throws does not. */
function allowed(may: (() => boolean) | undefined): boolean {
  if (!may) return true
  try {
    return may()
  } catch (error) {
    logger.warn(`Asking about access to a note failed: ${String(error)}`)
    return false
  }
}

export class Note {
  /** The number of the helper that holds the document, or 0. */
  private loadedIn = 0
  private tail: Promise<unknown> = Promise.resolve()
  private readonly unwritten: Unwritten
  private readonly waiting = new Waiting()
  private stateVector: Uint8Array = Uint8Array.of(0)
  private breaks: Break[] = []
  private size = 0
  private loadMs = 0
  private seq = 0
  private rows = 0
  /** A page was answered with a number for what is written already, and waits to hear that it is saved. */
  private owed = false
  private wordsAt = -Infinity
  private repairsFailed = 0
  /** It has been loaded, so that loading it again is charged to whoever made that needed, and to no reader after. */
  private everLoaded = false
  private reloadBy?: string
  /** The state vector at hand is not the document's: a load is owed, and then word of what is saved. */
  private outOfStep = false
  /** Those who have been given the document. */
  private readonly given = new Set<string>()
  /** Connections that have stopped listening: nothing more is held for them. */
  private readonly left = new WeakSet<Listener>()
  private readonly listeners = new Map<Listener, Author | undefined>()
  /** How many writers each connection has added to the note. */
  private readonly brought = new WeakMap<Listener, number>()
  /** Connections that have had an update refused, and why. */
  private readonly turnedAway = new WeakMap<Listener, Refusal>()
  private readonly whenSound = new Set<() => void>()
  private writeTimer?: NodeJS.Timeout
  private repairTimer?: NodeJS.Timeout
  private letGoTimer?: NodeJS.Timeout
  private wordsTimer?: NodeJS.Timeout
  private measureTimer?: NodeJS.Timeout
  private holds = 0
  /** When something was last asked of the note. */
  used = Date.now()
  gone = false

  constructor(private readonly shared: Shared, readonly id: string) {
    this.unwritten = new Unwritten(shared.db, id, () => shared.changed(id))
  }

  /** The bytes of the document the helper holds for this note, or 0 if it holds none. */
  get heldSize(): number {
    return this.shared.host.runs(this.loadedIn) ? this.size : 0
  }

  /** Its bytes as the helper last said, whether or not it holds them just now. */
  get bytes(): number {
    return this.size
  }

  /** What it takes of what this person's connections may hold open: all of it, if they listen and have been given it. */
  openFor(person: string): number {
    return this.given.has(person) && this.listensFor(person) ? this.size : 0
  }

  listensFor(person: string): boolean {
    return [...this.listeners.values()].some((by) => by !== undefined && nameOf(by) === person)
  }

  /* ── The queue ──────────────────────────────────────────────────────────── */

  /** Runs `task` when everything asked before it is done. */
  private run<T>(task: () => T | Promise<T>): Promise<T> {
    const done = this.tail.then(task)
    this.tail = done.catch(() => {})
    return done
  }

  /** For what nobody waits for. */
  private quietly(what: string, task: () => unknown): void {
    this.run(async () => {
      if (!this.gone) await task()
    }).catch((error: unknown) => logger.warn(`${what} of note ${this.id} failed: ${String(error)}`))
  }

  private check(person: string | undefined): void {
    if (this.gone) throw new Refused("gone")
    const away = this.shared.guard.refusal(person, this.id)
    if (away) throw new Refused(away)
    this.used = Date.now()
  }

  /* ── The helper ─────────────────────────────────────────────────────────── */

  /** Gives the helper the note, if the one running does not hold it. */
  private async load(person: string | undefined): Promise<void> {
    for (let attempt = 1; !this.shared.host.runs(this.loadedIn); attempt++) {
      this.check(person)
      const payer = this.everLoaded ? this.reloadBy : person
      const stored = storedParts(this.shared.db, this.id)
      if (!stored) {
        this.discard()
        throw new Refused("gone")
      }
      const generation = this.shared.host.current()
      const parts = [...stored.state, ...stored.log, ...this.unwritten.parts()]
      try {
        const answer = await this.shared.host.ask(
          { kind: "load", note: this.id, parts, words: this.unwritten.behind }, generation)
        this.loaded(generation, stored.log.length, answer, payer)
      } catch (error) {
        this.lost(error, "load", payer, attempt, person)
      }
    }
  }

  private loaded(
    generation: number, rows: number, answer: { ms: number; heap: number } & ({ result: Results["load"] } | { failed: string }),
    person: string | undefined,
  ): void {
    this.spent(person, answer)
    const result = "failed" in answer ? { unsound: answer.failed } : answer.result
    if ("unsound" in result) {
      logger.warn(`Note ${this.id} could not be loaded: ${result.unsound}`)
      this.shut()
      throw new Refused("closed")
    }
    this.loadedIn = generation
    this.everLoaded = true
    this.reloadBy = undefined
    // Discarded while it was being loaded.
    if (this.gone) {
      this.drop()
      throw new Refused("gone")
    }
    this.loadMs = answer.ms
    this.rows = rows
    this.seen(result, this.seq)
    this.treeSeen()
    if (this.outOfStep) {
      this.outOfStep = false
      this.owed = true
    }
    if (result.words || this.owed) this.scheduleWrite()
  }

  /** Sends one message about the note, loading it first, and again for as long as that can help. */
  private async send<K extends Sent>(message: Message<K>, person: string | undefined): Promise<Results[K]> {
    for (let attempt = 1; ; attempt++) {
      await this.load(person)
      try {
        const answer = await this.shared.host.ask<K>(
          { ...message, note: this.id } as ToHelper & { kind: K }, this.loadedIn)
        this.spent(person, answer)
        if ("failed" in answer) {
          logger.warn(`The notes helper failed at note ${this.id}: ${answer.failed}`)
          this.loadedIn = 0
          throw new Refused("busy")
        }
        return answer.result
      } catch (error) {
        this.lost(error, message.kind as Sent, person, attempt)
      }
    }
  }

  /**
   * What follows a helper that ended: nothing, for the message to be sent again, or why it is refused. `person` is whom
   * it is held against, and `asker` who is waiting for it.
   */
  private lost(error: unknown, kind: Sent | "load", person: string | undefined, attempt: number, asker = person): void {
    if (!(error instanceof HelperDied)) throw error
    this.loadedIn = 0
    // Another's doing, or the heap was full before this: the new helper starts empty.
    if (!error.culprit || (error.how === "memory" && error.heapWasHigh)) {
      if (attempt < ATTEMPTS) return
      throw new Refused("busy")
    }
    this.blame(kind, error.how === "slow" ? undefined : person, attempt, asker)
  }

  private blame(kind: Sent | "load", person: string | undefined, attempt: number, asker: string | undefined): void {
    this.reloadBy = person
    const verdict = this.shared.guard.died(person, this.id, kind === "load")
    this.spent(person, { ms: GUARD.restartMs, heap: 0 })
    if (kind === "repair") this.repairsFailed++
    if (verdict === "closed") {
      this.shut()
      throw new Refused("closed")
    }
    if (verdict === "all") this.turnOut(person!, asker)
    if (kind === "apply") throw new Refused(verdict === "again" ? "unreadable" : "busy")
    const once = kind === "load" || kind === "sync" || kind === "read"
    if (!once || attempt > 1) throw new Refused("busy")
  }

  /** Turns a person away from every note. Whoever waits for another's reload is not turned away with them. */
  private turnOut(person: string, asker: string | undefined): void {
    this.shared.stopPerson(person)
    if (person === asker) throw new Refused("spent")
  }

  private spent(person: string | undefined, { ms, heap }: { ms: number; heap: number }): void {
    const past = this.shared.guard.time(person, this.id, ms)
    if (past.person) this.shared.stopPerson(person!)
    if (past.note) this.stop(() => true, "spent")
    if (heap > HEAP_HIGH) this.shared.relieve()
  }

  /** Tells the helper to let go of the document: it is loaded again when next needed, at the cost of `payer`, if any. */
  drop(payer?: string): void {
    this.reloadBy = payer ?? this.reloadBy
    const held = this.loadedIn
    this.loadedIn = 0
    if (!this.shared.host.runs(held)) return
    this.shared.host.ask({ kind: "drop", note: this.id }, held).catch(() => {})
  }

  /** As `drop`, in the note's turn, so that it does not overtake what is being asked of it. */
  shed(): void {
    this.quietly("Dropping", () => this.drop())
  }

  private shut(): void {
    this.shared.guard.close(this.id)
    this.drop()
    this.stop(() => true, "closed")
  }

  /** Turns away the connections that are picked: nothing more is taken from them. */
  stop(picked: (by: Author | undefined) => boolean, why: "spent" | "closed"): void {
    for (const [listener, by] of this.listeners) {
      if (!picked(by) || this.turnedAway.has(listener)) continue
      this.turnAway(listener, why)
      this.safely("A listener", () => listener.stopped?.(why))
    }
  }

  private seen({ stateVector, breaks, size, words }: Seen, through: number): void {
    this.stateVector = stateVector
    this.breaks = breaks
    this.size = size
    if (words) this.unwritten.read(words, through)
  }

  /** Whether words are to be asked for with what is being sent. */
  private askWords(): boolean {
    if (Date.now() - this.wordsAt < WORDS_EVERY_MS) return false
    this.wordsAt = Date.now()
    return true
  }

  /* ── Accepting, writing and letting go ──────────────────────────────────── */

  private scheduleWrite(after = WRITE_AFTER_MS): void {
    this.writeTimer ??= setTimeout(() => this.flush(), after)
  }

  /** False if it could not be written, in which case it is tried again. */
  private flush(): boolean {
    clearTimeout(this.writeTimer)
    this.writeTimer = undefined
    if (!this.unwritten.dirty()) {
      if (this.owed) this.tellSaved()
      return true
    }
    try {
      const rows = this.unwritten.write(this.seq)
      if (rows === undefined) {
        this.discard()
        return true
      }
      this.rows += rows
    } catch (error) {
      logger.warn(`Note ${this.id} could not be written: ${String(error)}`)
      this.scheduleWrite(WRITE_AGAIN_MS)
      return false
    }
    this.tellSaved()
    this.afterWrite()
    return true
  }

  private afterWrite(): void {
    if (this.rows >= FOLD_AT_ROWS) this.quietly("Folding", () => this.fold())
    clearTimeout(this.wordsTimer)
    if (!this.unwritten.behind) return
    this.wordsTimer = setTimeout(() => this.quietly("Reading the words", () => this.catchUp()), WORDS_EVERY_MS)
    this.wordsTimer.unref()
  }

  /** Reads the words of a note that has gone quiet, and gives them to search. */
  private async catchUp(): Promise<void> {
    if (!this.unwritten.behind) return
    if (!this.unwritten.dirty()) this.seen(await this.send<"words">({ kind: "words" }, undefined), this.seq)
    this.flush()
  }

  private tellSaved(): void {
    this.owed = false
    this.tell((listener) => listener.saved?.(this.seq, this.stateVector))
  }

  /** Puts the whole document in place of its rows, if its tree is sound and nothing waits to be written. */
  private async fold(): Promise<void> {
    if (!this.rows || this.unwritten.length) return
    const { state } = await this.send<"version">({ kind: "version" }, undefined)
    if (!state || this.unwritten.length || this.gone) return
    foldParts(this.shared.db, this.id, state)
    this.rows = 0
  }

  private tell(what: (listener: Listener) => void): void {
    for (const listener of this.listeners.keys()) this.safely("A listener", () => what(listener))
  }

  /** Runs what a caller gave, whose failure is not the note's. */
  private safely(what: string, work: () => void): void {
    try {
      work()
    } catch (error) {
      logger.warn(`${what} of note ${this.id} failed: ${String(error)}`)
    }
  }

  /** Holds what was accepted until it is written. */
  private accept(made: Uint8Array[], by: string | undefined, committed?: () => void): void {
    const seq = ++this.seq
    this.unwritten.add({ made, by, seq, committed })
  }

  private tellChanged(made: Uint8Array[], from: Listener | undefined): void {
    for (const part of made) this.tell((listener) => listener.changed?.(part, from, this.seq))
  }

  private changedSinceLoad(): void {
    clearTimeout(this.measureTimer)
    if (this.size < MEASURE_FROM_BYTES) return
    this.measureTimer = setTimeout(() => this.quietly("Measuring", () => {
      this.loadedIn = 0
      return this.load(undefined)
    }), MEASURE_AFTER_MS)
    this.measureTimer.unref()
  }

  hold(): void {
    clearTimeout(this.letGoTimer)
    this.holds++
  }

  unhold(): void {
    if (--this.holds > 0 || this.gone) return
    this.letGoTimer = setTimeout(() => this.quietly("Letting go", () => this.letGo()), KEEP_MS)
    this.letGoTimer.unref()
  }

  private async letGo(): Promise<void> {
    if (this.holds > 0) return
    // Not on the disk: it is kept until it is.
    if (!this.flush()) return this.retryLetGo()
    await this.settleDown().catch((error: unknown) => this.notFolded(error))
    // Somebody may have opened it meanwhile.
    if (this.holds === 0 && !this.gone) this.end()
  }

  private retryLetGo(): void {
    this.letGoTimer = setTimeout(() => this.quietly("Letting go", () => this.letGo()), KEEP_MS)
    this.letGoTimer.unref()
  }

  /** Words caught up and the log folded. */
  private async settleDown(): Promise<void> {
    await this.catchUp()
    await this.fold()
  }

  /** At shutdown: what waits is written at once, then the note is folded, if it can be, and let go. */
  async close(): Promise<void> {
    if (this.gone) return
    this.flush()
    this.releaseWaiters()
    await this.run(async () => {
      if (this.gone) return
      if (this.flush()) await this.settleDown().catch((error: unknown) => this.notFolded(error))
      // In this turn, so that nothing asked after it is accepted and then dropped.
      this.end()
    })
  }

  private notFolded(error: unknown): void {
    logger.warn(`Note ${this.id} was not folded: ${String(error)}`)
  }

  /** The note is no longer to be served: its listeners are told, and nothing of it is written again. */
  discard(): void {
    if (this.gone) return
    this.tell((listener) => listener.gone?.())
    this.unwritten.clear()
    this.end()
  }

  /** Lets go without writing anything. */
  private end(): void {
    if (this.gone) return
    this.gone = true
    for (const timer of [this.writeTimer, this.repairTimer, this.letGoTimer, this.wordsTimer, this.measureTimer]) {
      clearTimeout(timer)
    }
    this.waiting.clear()
    this.listeners.clear()
    this.releaseWaiters()
    this.drop()
    this.shared.forget(this.id)
  }

  /* ── Pages ──────────────────────────────────────────────────────────────── */

  listen(listener: Listener, by?: Author): () => void {
    this.listeners.set(listener, by)
    this.left.delete(listener)
    return () => {
      this.listeners.delete(listener)
      this.left.add(listener)
      this.waiting.forget(listener)
      const person = by && nameOf(by)
      if (person !== undefined && !this.listensFor(person)) this.given.delete(person)
    }
  }

  private turnAway(from: Listener | undefined, why: Refusal): void {
    if (from) this.turnedAway.set(from, why)
    this.waiting.forget(from)
  }

  /** Answers a refusal, and takes nothing more from the connection it came on. */
  private refuse(from: Listener | undefined, error: unknown): { refused: Refusal } {
    if (!(error instanceof Refused)) logger.warn(`Note ${this.id} could not be read or written: ${String(error)}`)
    const why = error instanceof Refused ? error.why : "busy"
    this.turnAway(from, why)
    return { refused: why }
  }

  /**
   * A later update of a refused page may only delete, and so fit: after `paste, cut` the cut alone would be applied. So a
   * connection that was turned away stays so, asked again when the update's turn comes.
   */
  apply(update: Uint8Array, by: Author, how: Arrival): Promise<Applied> {
    const early = how.from && this.turnedAway.get(how.from)
    if (early) return Promise.resolve({ refused: early })
    return this.run(async (): Promise<Applied> => {
      const refused = how.from && this.turnedAway.get(how.from)
      if (refused) return { refused }
      try {
        const answer = await this.admit(update, by, how)
        await this.applyDue()
        return answer
      } catch (error) {
        return this.refuse(how.from, error)
      }
    })
  }

  private room(person: string, from: Listener | undefined): number {
    const connection = MAX_NEW_WRITERS - ((from && this.brought.get(from)) ?? 0)
    return Math.min(connection, this.shared.guard.room(person, this.id))
  }

  /** Puts one update to the helper, and takes what it made of it. */
  private async admit(update: Uint8Array, by: Author, how: Arrival): Promise<Applied> {
    const person = nameOf(by)
    this.check(person)
    if (update.length > MAX_UPDATE_BYTES) throw new Refused("large")
    await this.load(person)
    const result = await this.send<"apply">({
      kind: "apply", update, by, oneAction: how.oneAction ?? false, room: this.room(person, how.from),
      heavy: this.loadMs > NEAR_LOAD_MS, words: this.askWords(),
    }, person)
    if (this.gone) throw new Refused("gone")
    if ("waits" in result) return this.holdBack({ update, by, how, lacks: result.lacks })
    if ("refused" in result) this.turnedDown(result, person)
    if (!allowed(how.may)) this.deny(person)
    return this.take(result, by, how.from)
  }

  /** Keeps an update that waits, unless its connection closed, or was turned away, while the helper was asked. */
  private holdBack(held: Held): Applied {
    const { from } = held.how
    if (!from || !(this.left.has(from) || this.turnedAway.has(from))) this.waiting.add(held)
    return { waiting: true }
  }

  private turnedDown({ refused, dropped }: { refused: Refusal; dropped?: boolean }, person: string): never {
    if (dropped) {
      this.loadedIn = 0
      this.reloadBy = person
    }
    throw new Refused(refused)
  }

  /** The helper holds what is not to be kept. */
  private deny(person: string): never {
    this.drop(person)
    throw new Refused("denied")
  }

  private async take(result: AppliedUpdate, by: Author, from: Listener | undefined): Promise<Applied> {
    this.count(from, nameOf(by), result.writers)
    const late = result.late.flatMap((part) => part.made)
    let unplaced = result.unplaced
    const before = this.stateVector
    if (!result.made.length && !late.length) {
      this.owed = true
      this.seen(result, this.seq)
      this.scheduleWrite()
    } else if (!this.keep(result, late, by, from)) {
      await this.withdraw(late.length, nameOf(by), before)
      unplaced = [...unplaced, ...result.late.flatMap((part) => part.otherwise ?? [])]
    }
    this.tellUnplaced(unplaced)
    this.treeSeen()
    return { seq: this.seq }
  }

  /** False if what was written for late words could not be committed, along with the update it came with. */
  private keep(result: AppliedUpdate, late: Uint8Array[], by: Author, from: Listener | undefined): boolean {
    const writer = [...result.late].reverse().find((part) => part.by)?.by ?? by
    // What code wrote for late words is committed before anybody hears of it.
    const committed = late.length ? (): void => this.tellChanged(late, undefined) : undefined
    this.accept([...result.made, ...late], nameOf(writer), committed)
    this.seen(result, this.seq)
    this.changedSinceLoad()
    this.tellChanged(result.made, from)
    if (late.length) return this.flush()
    this.scheduleWrite()
    return true
  }

  /**
   * Takes out what was written for late words, which the database would not have. The update stays, to be written, and
   * the document is loaded again without the rest.
   */
  private async withdraw(parts: number, person: string, before: Uint8Array): Promise<void> {
    if (this.unwritten.trim(parts, person)) this.seq--
    this.drop()
    try {
      await this.load(person)
    } catch (error) {
      // What was taken out must not be told as saved: the vector from before the update claims too little, until a load.
      this.stateVector = before
      this.outOfStep = true
      logger.warn(`Note ${this.id} could not be loaded again: ${String(error)}`)
    }
  }

  private count(from: Listener | undefined, person: string, writers: number): void {
    if (from) this.brought.set(from, (this.brought.get(from) ?? 0) + writers)
    this.shared.guard.brought(person, this.id, writers)
  }

  /** Applies, each by itself, whatever now has what it needs. */
  private async applyDue(): Promise<void> {
    for (let held = this.waiting.take(this.stateVector); held; held = this.waiting.take(this.stateVector)) {
      const { update, by, how } = held
      let result: Applied
      try {
        if (!allowed(how.may)) throw new Refused("denied")
        result = await this.admit(update, by, how)
      } catch (error) {
        result = this.refuse(how.from, error)
      }
      if (!("waiting" in result)) this.safely("A caller told of an update that waited", () => how.applied?.(result))
    }
  }

  /** Each to whoever typed it, and to nobody else. */
  private tellUnplaced(items: readonly Unplaced[]): void {
    for (const [listener, who] of this.listeners) {
      const theirs = items.filter(({ by }) => isDeepStrictEqual(by, who))
      if (theirs.length) this.safely("A listener", () => listener.unplaced?.(theirs))
    }
  }

  stateOf(by: Author): Promise<{ stateVector: Uint8Array } | { refused: Refusal }> {
    return this.answering(async () => {
      this.check(nameOf(by))
      await this.load(nameOf(by))
      return { stateVector: this.stateVector }
    })
  }

  diff(by: Author, may: () => boolean, stateVector: Uint8Array | undefined):
    Promise<{ update: Uint8Array; stateVector: Uint8Array } | { refused: Refusal }> {
    const person = nameOf(by)
    return this.answering(async () => {
      this.check(person)
      // Loaded first, which says how large it is.
      await this.load(person)
      if (!this.shared.roomToOpen(person, this)) return { refused: "spent" as const }
      // Counted from here, so that notes asked for side by side do not each find the same room.
      this.given.add(person)
      const { update } = await this.send<"sync">({ kind: "sync", stateVector }, person)
      if (allowed(may)) return { update, stateVector: this.stateVector }
      this.given.delete(person)
      return { refused: "denied" as const }
    })
  }

  /** In the note's turn, with a refusal as an answer. */
  private answering<T>(task: () => Promise<T>): Promise<T | { refused: Refusal }> {
    return this.run(async () => {
      try {
        return await task()
      } catch (error) {
        return this.refuse(undefined, error)
      }
    })
  }

  /* ── The tree ───────────────────────────────────────────────────────────── */

  /**
   * One person's action can arrive in two halves, so a break is mended only if it is still there, unchanged, a while
   * after it was first seen.
   */
  private treeSeen(after = SOUND_WITHIN_MS): void {
    if (!this.breaks.length) {
      clearTimeout(this.repairTimer)
      this.repairTimer = undefined
      this.repairsFailed = 0
      this.releaseWaiters()
      return
    }
    if (this.repairTimer || this.repairsFailed >= REPAIRS || this.gone) return
    const earlier = this.breaks
    this.repairTimer = setTimeout(() => {
      this.repairTimer = undefined
      this.quietly("Mending the tree", () => this.mend(earlier))
    }, after)
    this.repairTimer.unref()
  }

  private async mend(breaks: Break[]): Promise<void> {
    const deaths = this.repairsFailed
    // One more may have been arranged while the last try was still at work.
    if (deaths >= REPAIRS) return
    try {
      const result = await this.send<"repair">({ kind: "repair", breaks, words: this.askWords() }, undefined)
      if (this.gone) return
      if (result.made.length) this.commit(result, result.made, undefined)
      else this.seen(result, this.seq)
    } catch (error) {
      // Only a helper's death counts against the tries. Anything else, as a database that will not write, is waited out.
      // The load this try made may have arranged the next already, and sooner.
      clearTimeout(this.repairTimer)
      this.repairTimer = undefined
      this.treeSeen(this.repairsFailed === deaths ? REPAIR_AGAIN_MS : SOUND_WITHIN_MS)
      throw error
    }
    this.treeSeen()
    await this.applyDue()
  }

  /** What code wrote: on the disk before anybody hears of it, or not kept at all. */
  private commit(result: Seen, made: Uint8Array[], by: string | undefined): void {
    const before = { stateVector: this.stateVector, breaks: this.breaks, size: this.size }
    this.accept(made, by)
    this.seen(result, this.seq)
    this.changedSinceLoad()
    // Told of itself once it is on the disk, so that a page is not told it is saved first.
    if (!this.writeCommitted(made)) {
      this.unwritten.takeBack()
      this.seq--
      Object.assign(this, before)
      this.drop()
      throw new Refused("busy")
    }
  }

  private writeCommitted(made: Uint8Array[]): boolean {
    clearTimeout(this.writeTimer)
    this.writeTimer = undefined
    try {
      const rows = this.unwritten.write(this.seq)
      if (rows === undefined) {
        this.discard()
        throw new Refused("gone")
      }
      this.rows += rows
    } catch (error) {
      if (error instanceof Refused) throw error
      logger.warn(`Note ${this.id} could not be written: ${String(error)}`)
      this.scheduleWrite(WRITE_AGAIN_MS)
      return false
    }
    this.tellChanged(made, undefined)
    this.tellSaved()
    this.afterWrite()
    return true
  }

  private releaseWaiters(): void {
    for (const release of this.whenSound) release()
    this.whenSound.clear()
  }

  /** Resolves once the tree is sound, or after 2 seconds. */
  private sound(): Promise<void> {
    if (!this.breaks.length || this.gone) return Promise.resolve()
    return new Promise((resolve) => {
      const done = (): void => {
        clearTimeout(timer)
        this.whenSound.delete(done)
        resolve()
      }
      const timer = setTimeout(done, SOUND_WITHIN_MS)
      this.whenSound.add(done)
    })
  }

  /* ── Its files ──────────────────────────────────────────────────────────── */

  /**
   * For a task already in the note's turn, such as one about to give somebody access: stores the words of everything
   * accepted, and with them which files the note has. Refused if that cannot be done now, and then the list may still
   * name a file that has been taken out. A list that is up to date asks nothing of the helper.
   */
  protected async recordFilesNow(person: string): Promise<void> {
    if (this.gone) throw new Refused("gone")
    if (this.unwritten.behind) {
      this.check(person)
      this.seen(await this.send<"words">({ kind: "words" }, person), this.seq)
    }
    const written = this.flush()
    // Writing finds out that a note has been purged.
    if (this.gone) throw new Refused("gone")
    if (!written || this.unwritten.behind) throw new Refused("busy")
  }

  settled(): Promise<void> {
    return this.run(() => {
      if (!this.gone) this.flush()
    })
  }

  recordFiles(by: Author): Promise<{ recorded: true } | { refused: Refusal }> {
    return this.answering(async () => {
      await this.recordFilesNow(nameOf(by))
      return { recorded: true as const }
    })
  }

  /* ── Code ───────────────────────────────────────────────────────────────── */

  /** Holds the note while `task` waits for a sound tree and runs in its turn. */
  private async whenSettled<T>(person: string, task: () => Promise<T>): Promise<T | { refused: Refusal }> {
    this.hold()
    try {
      const loaded = await this.answering(async () => {
        this.check(person)
        await this.load(person)
        return undefined
      })
      if (loaded) return loaded
      await this.sound()
      return await this.answering(async () => {
        this.check(person)
        return task()
      })
    } finally {
      this.unhold()
    }
  }

  async read<T>(by: Author, work: NamedRead<T>, may: () => boolean): Promise<{ result: T } | { refused: Refusal }> {
    const answer = await this.whenSettled(nameOf(by), async () => {
      const read = await this.send<"read">({ kind: "read", work }, nameOf(by))
      if (!allowed(may)) return { refused: "denied" as const }
      return "threw" in read ? { threw: read.threw } : { result: read.result as T }
    })
    if ("threw" in answer) throw answer.threw
    return answer
  }

  async write<T>(by: Author, work: NamedWrite<T>, may: () => boolean): Promise<Applied & { result?: T }> {
    const person = nameOf(by)
    const answer = await this.whenSettled(person, async (): Promise<(Applied & { result?: T }) | { threw: unknown }> => {
      const heavy = this.loadMs > NEAR_LOAD_MS
      const saved = await this.send<"save">({ kind: "save", by, work, heavy, words: this.askWords() }, person)
      if ("refused" in saved) return saved
      // What the work threw can quote the note, so that too waits for `may`.
      if (!allowed(may)) this.deny(person)
      if ("threw" in saved) return saved
      if (this.gone) return { refused: "gone" }
      if (saved.made.length) this.commit(saved, saved.made, person)
      else this.seen(saved, this.seq)
      if (saved.made.length && "sessionId" in by) this.tell((listener) => listener.agentSaved?.(by.agent))
      this.treeSeen()
      const seq = this.seq
      await this.applyDue()
      return { seq, result: saved.result as T }
    })
    if ("threw" in answer) throw answer.threw
    return answer
  }
}
