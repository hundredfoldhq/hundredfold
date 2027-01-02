/**
 * The gateway's side of one open note: who listens, what waits, what is accepted and not yet written, and one queue of
 * what is asked of the helper, so that one thing is done to the note at a time.
 */
import type { Database } from "better-sqlite3"
import { isDeepStrictEqual } from "node:util"
import { logger } from "../../shared/logger.js"
import { HEAP_HIGH, HelperDied, type Ended, type HelperHost } from "./helper-host.js"
import type { AppliedUpdate, Kept, Results, Seen, ToHelper } from "./helper-protocol.js"
import type { DrawnVersion, NamedRead, NamedWrite } from "./helper-works.js"
import { MAX_NEW_WRITERS, MAX_UPDATE_BYTES } from "./live-bounds.js"
import { fileKey } from "./file-sources.js"
import { filesNow } from "./files.js"
import { addVersion, dropVersion, endChange, endStale, newId, reportsOf, storedVersion, traces, versionsAt, type HistoryWrite, type Kind } from "./history-store.js"
import { GUARD, type Guard } from "./live-guard.js"
import { foldParts, storedParts } from "./live-store.js"
import type { Applied, Arrival, Author, Listener, Refusal, Unplaced, WriteKind } from "./live-types.js"
import { Reported, type Retracted } from "./live-reported.js"
import { Unwritten, type Rows } from "./live-unwritten.js"
import { Waiting, type Held } from "./live-waiting.js"
import { OpenChanges } from "./open-changes.js"
import { isUnrecorded } from "./record-codec.js"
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
/** A note that took this long to load is as large as one may grow: nothing more is taken that adds to it. */
const NEAR_LOAD_MS = 4_000
/** A large note that has changed is loaded afresh once it has been quiet this long, to see how long that takes. */
const MEASURE_AFTER_MS = 30_000
const MEASURE_FROM_BYTES = 1024 * 1024
/** How often what another helper took away with it is sent again. */
const ATTEMPTS = 5
/** Versions that ended the helper as they were drawn, until the gateway is started again. */
const UNDRAWABLE = new Set<string>()
type NotDrawn = { problem: "unreadable" | "busy" | "spent" }
/** How many repairs may end the helper before the tree is left broken. */
const REPAIRS = 2
/** After a repair that failed otherwise. Each try loads the note again, which a large note has not the time for often. */
const REPAIR_AGAIN_MS = 30_000
/** While a note is changing, the newest version of it is never much older than this. */
const VERSION_MS = 10 * 60_000

export const nameOf = (by: Author): string => ("person" in by ? by.person : (by.agent ?? "unrecorded"))

/** Whom what is asked of the helper is held against: a person, or for an agent its chat and never whom it works for. */
export const countedAs = (by: Author): string => ("person" in by ? by.person : by.sessionId)

/** A change of one write by code, or one the history does not list: over as soon as it is written. */
export function whole(by: Author | undefined, kind: Kind, kept: Kept): HistoryWrite {
  const at = new Date().toISOString()
  return { change: { id: newId(), by, kind, startedAt: at }, ...kept, endedAt: at, lost: isUnrecorded(kept) }
}

/** What is refused, thrown from wherever that is found. */
export class Refused extends Error {
  constructor(readonly why: Refusal) {
    super(`Refused: ${why}`)
  }
}

type Message<K> = Omit<Extract<ToHelper, { kind: K }>, "note">
type Sent = Exclude<ToHelper["kind"], "load" | "drop" | "clean" | "draw">
/** A message, or what makes it once the note is loaded. */
type Sending<K> = Message<K> | (() => Message<K>)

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
export function allowed(may: (() => boolean) | undefined): boolean {
  if (!may) return true
  try {
    return may()
  } catch (error) {
    logger.warn(`Asking about access to a note failed: ${String(error)}`)
    return false
  }
}

/** What changes nothing, and so is done for somebody who may change nothing. */
const READS = new Set<Sent>(["sync", "read", "words"])
/** What somebody sent to change a note. Ending the helper at one of these is what bars: not at a read, or a load. */
const CHANGES = new Set<Sent | "load">(["apply", "save", "undo", "restore", "tidy"])

/**
 * The ends that are the doing of the message at hand. Not a kill from outside, nor the gateway's patience running out,
 * which a busy machine alone can do.
 */
const ITS_OWN = new Set<Ended>(["cpu", "memory", "crash"])
/** What somebody asked for outright, which is refused for good where it ends the helper by itself. */
const FOR_GOOD = new Set<Sent | "load">(["apply", "save", "undo", "restore"])

/**
 * What a death at this kind of message refuses it with. Nothing where it is to be sent again. `theirs`: it counted
 * against whoever sent it, and what did so is refused for good, so that it is not sent, and counted, again.
 */
function refusalAfter(kind: Sent | "load", theirs: boolean, attempt: number): Refusal | undefined {
  if (theirs && FOR_GOOD.has(kind)) return "large"
  const once = kind === "load" || kind === "sync" || kind === "read"
  return !once || attempt > 1 ? "busy" : undefined
}

export class Note {
  /** The number of the helper that holds the document, or 0. */
  private loadedIn = 0
  private tail: Promise<unknown> = Promise.resolve()
  protected readonly unwritten: Unwritten
  /** Words reported as put nowhere, for their typist to take back. */
  protected readonly reported = new Reported()
  protected readonly waiting = new Waiting()
  protected readonly open: OpenChanges
  /** Changes that are over, by id, whose end is not written yet. */
  private readonly unended = new Map<string, { at: string; whole?: Kept }>()
  protected version: { at?: number; changed: boolean }
  protected stateVector: Uint8Array = Uint8Array.of(0)
  private breaks: Break[] = []
  private size = 0
  private loadMs = 0
  protected seq = 0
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

  constructor(protected readonly shared: Shared, readonly id: string) {
    this.unwritten = new Unwritten(shared.db, id, () => shared.changed(id))
    endStale(shared.db, id)
    this.version = versionsAt(shared.db, id)
    this.open = new OpenChanges((change) => this.due(change))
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
    return [...this.listeners.values()].some((by) => by !== undefined && countedAs(by) === person)
  }

  /* ── The queue ──────────────────────────────────────────────────────────── */

  /** Runs `task` when everything asked before it is done. */
  protected run<T>(task: () => T | Promise<T>): Promise<T> {
    const done = this.tail.then(task)
    this.tail = done.catch(() => {})
    return done
  }

  /** For what nobody waits for. */
  protected quietly(what: string, task: () => unknown): void {
    this.run(async () => {
      if (!this.gone) await task()
    }).catch((error: unknown) => logger.warn(`${what} of note ${this.id} failed: ${String(error)}`))
  }

  protected check(person: string | undefined, reading = false): void {
    if (this.gone) throw new Refused("gone")
    const away = this.shared.guard.refusal(person, this.id, reading)
    if (away) throw new Refused(away)
    this.used = Date.now()
  }

  /* ── The helper ─────────────────────────────────────────────────────────── */

  /** Gives the helper the note, if the one running does not hold it. */
  private async load(person: string | undefined, reading = false): Promise<void> {
    for (let attempt = 1; !this.shared.host.runs(this.loadedIn); attempt++) {
      this.check(person, reading)
      // Whatever was open was recorded by a helper that is gone.
      this.abandon()
      const payer = this.everLoaded ? this.reloadBy : person
      const stored = storedParts(this.shared.db, this.id)
      if (!stored) {
        this.discard()
        throw new Refused("gone")
      }
      const generation = this.shared.host.current()
      const parts = [...stored.state, ...stored.log, ...this.unwritten.parts()]
      try {
        const past = [...traces(this.shared.db, this.id), ...this.unwritten.traces()]
        const answer = await this.shared.host.ask(
          { kind: "load", note: this.id, parts, traces: past, words: this.unwritten.behind }, generation)
        this.loaded(generation, stored.log.length, answer, payer)
      } catch (error) {
        this.lost(error, "load", payer, attempt)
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
    if (!this.everLoaded) this.reported.load(reportsOf(this.shared.db, this.id))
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
  protected async send<K extends Sent>(sending: Sending<K>, person: string | undefined): Promise<Results[K]> {
    const reading = typeof sending !== "function" && READS.has(sending.kind)
    for (let attempt = 1; ; attempt++) {
      await this.load(person, reading)
      const message = typeof sending === "function" ? sending() : sending
      try {
        const answer = await this.shared.host.ask<K>(
          { ...message, note: this.id } as ToHelper & { kind: K }, this.loadedIn)
        this.spent(person, answer)
        if ("failed" in answer) {
          logger.warn(`The notes helper failed at note ${this.id}: ${answer.failed}`)
          this.unload()
          throw new Refused("busy")
        }
        return answer.result
      } catch (error) {
        this.lost(error, message.kind as Sent, person, attempt)
      }
    }
  }

  /**
   * A kept version with nothing in it that a reader who came after it was kept must not get, ready to be stored in place
   * of a note that cannot be opened. Nothing if the helper cannot do that now.
   */
  protected async cleaned(version: { state: Uint8Array; parts?: number[] }, person: string): Promise<Results["clean"] | undefined> {
    const { host } = this.shared
    try {
      const answer = await host.ask<"clean">({ kind: "clean", note: this.id, ...version }, host.current())
      this.spent(person, answer)
      return "failed" in answer ? undefined : answer.result
    } catch (error) {
      if (!(error instanceof HelperDied)) throw error
      // Held against who asked, however it ended: a closed note can be asked this again and again.
      if (error.culprit && !(error.how === "memory" && error.heapWasHigh)) this.blameClosed(person)
      return undefined
    }
  }

  /**
   * A kept version as text, drawn in the note's turn, so that each is asked for once the time of the one before it is
   * counted. It is not loaded as the note is: nothing of the note changes, and a version that cannot be drawn closes
   * nothing. One that the helper ended itself at is not given to it again.
   */
  protected drawn(
    version: { id: string; state: Uint8Array; parts?: number[] }, person: string,
  ): Promise<DrawnVersion | NotDrawn> {
    return this.run(async (): Promise<DrawnVersion | NotDrawn> => {
      for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
        if (this.shared.guard.isTurnedAway(person, this.id, true)) return { problem: "spent" }
        if (UNDRAWABLE.has(version.id)) return { problem: "unreadable" }
        // Nothing came of it where the helper ended at another's doing: the new one starts empty, and is asked again.
        const drawing = await this.draw(version, person)
        if (drawing) return drawing
      }
      return { problem: "busy" }
    })
  }

  private async draw(
    { id, ...stored }: { id: string; state: Uint8Array; parts?: number[] }, person: string,
  ): Promise<DrawnVersion | NotDrawn | undefined> {
    const { host } = this.shared
    try {
      const answer = await host.ask<"draw">({ kind: "draw", note: this.id, ...stored }, host.current())
      this.spent(person, answer)
      return "failed" in answer || "unreadable" in answer.result ? { problem: "unreadable" } : answer.result
    } catch (error) {
      if (!(error instanceof HelperDied)) throw error
      if (!error.culprit || (error.how === "memory" && error.heapWasHigh)) return undefined
      // Held against who asked as time, and never in the note's tally of deaths: somebody who may only read, looking at an
      // old version, must not be able to close the note.
      logger.warn(`The notes helper ended as it drew a version of note ${this.id}: ${error.how}`)
      this.spent(person, { ms: GUARD.restartMs, heap: 0 })
      // A kill, or the gateway's patience running out, can come of a busy machine, and says nothing of the version.
      if (!ITS_OWN.has(error.how)) return { problem: "busy" }
      UNDRAWABLE.add(id)
      return { problem: "unreadable" }
    }
  }

  private blameClosed(person: string): void {
    const verdict = this.shared.guard.died(person, this.id, false, true)
    this.spent(person, { ms: GUARD.restartMs, heap: 0 })
    if (verdict !== "barred") return
    this.bar(person)
    throw new Refused("spent")
  }

  /**
   * What follows a helper that ended: nothing, for the message to be sent again, or why it is refused. `person` is whom
   * it is held against.
   */
  private lost(error: unknown, kind: Sent | "load", person: string | undefined, attempt: number): void {
    if (!(error instanceof HelperDied)) throw error
    this.unload()
    // Another's doing, or the heap was full before this: the new helper starts empty.
    if (!error.culprit || (error.how === "memory" && error.heapWasHigh)) {
      if (attempt < ATTEMPTS) return
      throw new Refused("busy")
    }
    this.blame(kind, ITS_OWN.has(error.how) ? person : undefined, attempt)
  }

  /** The helper no longer holds the note: what it was recording is over. */
  private unload(): void {
    this.loadedIn = 0
    this.abandon()
  }

  private blame(kind: Sent | "load", person: string | undefined, attempt: number): void {
    this.reloadBy = person
    // Asking for a version back is an ordinary thing to do: there is no strike for it, and it closes nothing.
    if (kind !== "restore") this.strike(kind, person)
    else if (this.shared.guard.unstruck(person, this.id)) this.bar(person!)
    const why = refusalAfter(kind, person !== undefined, attempt)
    if (why) throw new Refused(why)
  }

  /** What a helper that ended counts for, against whoever asked and against the note. */
  private strike(kind: Sent | "load", person: string | undefined): void {
    const verdict = this.shared.guard.died(person, this.id, kind === "load", false, CHANGES.has(kind))
    this.spent(person, { ms: GUARD.restartMs, heap: 0 })
    if (kind === "repair") this.repairsFailed++
    if (person !== undefined && this.shared.guard.isBarred(person)) this.bar(person)
    if (verdict !== "closed") return
    this.shut()
    throw new Refused("closed")
  }

  /**
   * Closes the connections of somebody now barred, once what is in hand has been answered: the connection that sent it
   * is to hear why that is refused, and not only that it is turned away. They come back to read.
   */
  private bar(person: string): void {
    this.quietly("Barring", () => this.shared.stopPerson(person))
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
    this.unload()
    if (!this.shared.host.runs(held)) return
    this.shared.host.ask({ kind: "drop", note: this.id }, held).catch(() => {})
  }

  /** What is stored has been replaced: nothing held of what was there counts, and the note may be opened again. */
  protected startAfresh(): void {
    this.drop()
    this.waiting.clear()
    this.shared.guard.reopen(this.id)
    clearTimeout(this.repairTimer)
    this.repairTimer = undefined
    this.repairsFailed = 0
    this.breaks = []
    this.stateVector = Uint8Array.of(0)
    this.size = this.loadMs = this.rows = 0
    this.everLoaded = false
    this.reloadBy = undefined
    this.unwritten.stale()
    this.version.changed = true
  }

  /** As `drop`, in the note's turn, so that it does not overtake what is being asked of it. */
  shed(): void {
    this.quietly("Dropping", async () => {
      await this.endChanges()
      this.drop()
    })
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

  protected seen({ stateVector, breaks, size, words }: Seen, through: number): void {
    this.stateVector = stateVector
    this.breaks = breaks
    this.size = size
    if (words) this.unwritten.read(words, through)
  }

  /** Whether words are to be asked for with what is being sent. */
  protected askWords(): boolean {
    if (Date.now() - this.wordsAt < WORDS_EVERY_MS) return false
    this.wordsAt = Date.now()
    return true
  }

  /* ── Accepting, writing and letting go ──────────────────────────────────── */

  private scheduleWrite(after = WRITE_AFTER_MS): void {
    this.writeTimer ??= setTimeout(() => this.flush(), after)
  }

  /** False if it could not be written, in which case it is tried again. */
  protected flush(): boolean {
    clearTimeout(this.writeTimer)
    this.writeTimer = undefined
    if (!this.unwritten.dirty()) {
      if (this.owed) this.tellSaved()
      this.writeEndings()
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
    this.writeEndings()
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
  protected accept(made: Uint8Array[], by: string | undefined, committed?: () => void, rows?: Rows): void {
    const seq = ++this.seq
    this.unwritten.add({ made, by, seq, committed, ...rows })
    this.version.changed ||= made.length > 0
  }

  private tellChanged(made: Uint8Array[], from: Listener | undefined): void {
    for (const part of made) this.tell((listener) => listener.changed?.(part, from, this.seq))
  }

  private changedSinceLoad(): void {
    clearTimeout(this.measureTimer)
    if (this.size < MEASURE_FROM_BYTES) return
    this.measureTimer = setTimeout(() => this.quietly("Measuring", async () => {
      await this.endChanges()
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
    await this.endChanges()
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
      if (this.flush()) {
        await this.endChanges()
        await this.settleDown().catch((error: unknown) => this.notFolded(error))
      }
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
    this.open.forget(this.open.ids())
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
      const person = by && countedAs(by)
      if (person === undefined || this.listensFor(person)) return
      this.given.delete(person)
      // Their change ends as they leave.
      for (const change of this.open.ids((author) => countedAs(author) === person)) this.due(change)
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
    const person = countedAs(by)
    this.check(person)
    if (update.length > MAX_UPDATE_BYTES) throw new Refused("large")
    await this.load(person)
    await this.versionIfDue(person)
    const words = this.askWords()
    let change = ""
    const result = await this.send<"apply">(() => ({
      kind: "apply", update, by, change: (change = this.open.idFor(by)), oneAction: how.oneAction ?? false,
      returning: how.returning ?? false,
      watch: this.reported.watched(nameOf(by)),
      room: this.room(person, how.from), heavy: this.loadMs > NEAR_LOAD_MS, words,
    }), person)
    if (this.gone) throw new Refused("gone")
    if ("waits" in result) return this.holdBack({ update, by, how, lacks: result.lacks })
    if ("refused" in result) this.turnedDown(result, person)
    if (!allowed(how.may)) this.deny(person)
    return this.take(result, by, how.from, change)
  }

  /** Keeps an update that waits, unless its connection closed, or was turned away, while the helper was asked. */
  private holdBack(held: Held): Applied {
    const { from } = held.how
    if (!from || !(this.left.has(from) || this.turnedAway.has(from))) this.waiting.add(held)
    return { waiting: true }
  }

  private turnedDown({ refused, dropped }: { refused: Refusal; dropped?: boolean }, person: string): never {
    if (dropped) {
      this.unload()
      this.reloadBy = person
    }
    throw new Refused(refused)
  }

  /** The helper holds what is not to be kept. */
  protected deny(person: string): never {
    this.drop(person)
    throw new Refused("denied")
  }

  private async take(result: AppliedUpdate, by: Author, from: Listener | undefined, change: string): Promise<Applied> {
    this.count(from, countedAs(by), result.writers)
    const late = result.late.flatMap((part) => part.made)
    const history = this.historyOf(result, by, change)
    let unplaced = result.unplaced.map((item) => ({ ...item, id: newId() }))
    const retracted = this.reported.retract(nameOf(by), result.removed, result.found)
    this.reported.add(unplaced, nameOf)
    // Of letters that go by a write that may yet not be committed.
    const onceWritten = result.late.flatMap((part) => part.then ?? []).map((item) => ({ ...item, id: newId() }))
    const before = this.stateVector
    const rows = { history, unplaced: [...unplaced, ...onceWritten], retracted }
    if (!result.made.length && !late.length && !history.length && !rows.unplaced.length && !retracted.length) {
      this.owed = true
      this.seen(result, this.seq)
      this.scheduleWrite()
    } else if (!this.keep(result, late, { by, from }, rows)) {
      await this.withdraw(late.length, by, before, result.plain, onceWritten.map(({ id }) => id))
      const lost = result.late.flatMap((part) => part.otherwise ?? []).map((item) => ({ ...item, id: newId() }))
      if (lost.length) this.accept([], undefined, undefined, { unplaced: lost })
      if (lost.length) this.scheduleWrite()
      unplaced = [...unplaced, ...lost]
    } else {
      this.reported.add(onceWritten, nameOf)
      unplaced = [...unplaced, ...onceWritten]
    }
    // Before the sender is answered, and so before they are told that the update is saved.
    this.tellPlaced(retracted)
    this.tellUnplaced(unplaced)
    this.treeSeen()
    return { seq: this.seq }
  }

  /** What an accepted update writes of the history: its part of its change, and the writes of late words kept apart. */
  private historyOf(result: AppliedUpdate, by: Author, change: string): HistoryWrite[] {
    const writes: HistoryWrite[] = []
    const { history } = result
    if (history) writes.push(this.open.took(by, change, history))
    for (const part of result.late) if (part.history) writes.push(whole(part.by, "late", part.history))
    this.pointBack(writes, change)
    return writes
  }

  /**
   * What could not be recorded has with it a version of the note as it was before: the stored bytes, so this is asked
   * before the write is accepted. One for an open change.
   */
  private pointBack(writes: HistoryWrite[], open?: string): void {
    const lost = writes.filter((write) => write.lost && !write.version)
    if (!lost.length) return
    let version = open === undefined ? undefined : this.open.versionOf(open)
    if (!version) {
      const stored = storedParts(this.shared.db, this.id)
      if (!stored) return
      // Nothing here can read the files off stored bytes: it has those the note is recorded as having now.
      const before = storedVersion([...stored.state, ...stored.log, ...this.unwritten.parts()], filesNow(this.shared.db, this.id))
      writes[0].before = before
      version = before.id
      if (open !== undefined) this.open.keptVersion(open, version)
      this.version = { at: Date.parse(before.at), changed: false }
    }
    for (const write of lost) write.version = version
  }

  /** False if what was written for late words could not be committed, along with the update it came with. */
  private keep(
    result: AppliedUpdate, late: Uint8Array[], { by, from }: { by: Author; from: Listener | undefined }, rows: Rows,
  ): boolean {
    const writer = [...result.late].reverse().find((part) => part.by)?.by ?? by
    // What code wrote for late words is committed before anybody hears of it.
    const committed = late.length ? (): void => this.tellChanged(late, undefined) : undefined
    this.accept([...result.made, ...late], nameOf(writer), committed, rows)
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
  private async withdraw(
    parts: number, by: Author, before: Uint8Array, plain: Kept | null | undefined, unsaid: string[],
  ): Promise<void> {
    this.unwritten.unsay(unsaid)
    if (this.unwritten.trim(parts, nameOf(by), plain)) this.seq--
    this.drop()
    try {
      await this.load(countedAs(by))
    } catch (error) {
      // What was taken out must not be told as saved: the vector from before the update claims too little, until a load.
      this.stateVector = before
      this.outOfStep = true
      logger.warn(`Note ${this.id} could not be loaded again: ${String(error)}`)
    }
  }

  /* ── When a change is over, and versions ────────────────────────────────── */

  /** A change's time has come. It waits for a sound tree, or for the repair to give up. */
  private due(change: string): void {
    if (this.breaks.length && this.repairTimer) this.open.again(change, SOUND_WITHIN_MS)
    else this.quietly("Ending a change", () => this.endChanges([change]))
  }

  /** Ends changes, putting the record of all of each in place of what its updates left. */
  protected async endChanges(ids: string[] = this.open.ids()): Promise<void> {
    const ending = ids.filter((id) => this.open.has(id))
    if (!ending.length) return this.writeEndings()
    // Its updates are written before the whole record takes their place.
    if (!this.flush()) return ending.forEach((id) => this.open.again(id, WRITE_AGAIN_MS))
    const records = new Map(this.shared.host.runs(this.loadedIn) ? await this.recordsOf(ending) : [])
    const at = new Date().toISOString()
    // One whose helper was lost meanwhile has ended already. A change part of which is missing keeps what its updates left.
    for (const id of ending) {
      if (this.open.has(id)) this.unended.set(id, { at, whole: this.open.isLost(id) ? undefined : records.get(id) })
    }
    // Over whatever the database says: what is typed next is another change, and never takes this one's place.
    this.open.forget(ending)
    this.writeEndings()
  }

  /** What is over and not yet marked so, which is tried again with the next write. */
  private writeEndings(): void {
    for (const [id, { at, whole }] of this.unended) {
      try {
        endChange(this.shared.db, id, at, whole)
      } catch (error) {
        logger.warn(`The end of a change of note ${this.id} could not be written: ${String(error)}`)
        return this.scheduleWrite(WRITE_AGAIN_MS)
      }
      this.unended.delete(id)
    }
  }

  private async recordsOf(changes: string[]): Promise<[string, Kept][]> {
    try {
      return (await this.send<"close">({ kind: "close", changes }, undefined)).records
    } catch (error) {
      logger.warn(`The records of note ${this.id} could not be made: ${String(error)}`)
      return []
    }
  }

  /** Ends the open changes with what is written of them, or will be: what their updates left. */
  protected abandon(): void {
    const ids = this.open.ids()
    if (!ids.length) return
    const at = new Date().toISOString()
    this.unwritten.end(ids, at)
    this.open.forget(ids)
    try {
      for (const id of ids) endChange(this.shared.db, id, at)
    } catch (error) {
      // Those left open are ended when the note is next opened.
      logger.warn(`Changes of note ${this.id} could not be ended: ${String(error)}`)
    }
  }

  /** Keeps the note as it is as a version. Nothing if it has none to give: its tree is broken, and was not to be mended. */
  protected async keepVersion(person: string | undefined, mend: boolean, at = new Date()): Promise<string | undefined> {
    const { state, files = [] } = await this.send<"version">({ kind: "version", keep: true, mend }, person)
    if (!state || this.gone) return undefined
    const keys = files.flatMap((source) => fileKey(source) ?? [])
    const id = addVersion(this.shared.db, this.id, { at: at.toISOString(), state, files: keys })
    if (id) this.version = { at: at.getTime(), changed: false }
    return id
  }

  /** Lets go of a version kept for something that did not come off: the note is as it was, and so are its versions. */
  protected unkeep(version: string, was: Note["version"]): void {
    dropVersion(this.shared.db, this.id, version)
    this.version = { at: was.at, changed: was.changed || this.version.changed }
  }

  /** Before a change: the end of the last sitting is kept, if that is not too soon after the version before it. */
  private async versionIfDue(person: string): Promise<void> {
    const { at, changed } = this.version
    if (!changed || (at !== undefined && Date.now() - at < VERSION_MS)) return
    try {
      await this.keepVersion(person, false)
    } catch (error) {
      logger.warn(`No version of note ${this.id} was kept: ${String(error)}`)
    }
  }

  private count(from: Listener | undefined, person: string, writers: number): void {
    if (from) this.brought.set(from, (this.brought.get(from) ?? 0) + writers)
    this.shared.guard.brought(person, this.id, writers)
  }

  /** Applies, each by itself, whatever now has what it needs. */
  protected async applyDue(): Promise<void> {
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

  /** Each to whoever the words were reported to, and to nobody else. */
  protected tellPlaced(items: readonly Retracted[]): void {
    for (const [listener, who] of this.listeners) {
      const names = listener.names?.() ?? (who ? [nameOf(who)] : [])
      const theirs = items.filter(({ person }) => names.includes(person)).map(({ id, text }) => ({ id, text }))
      if (theirs.length) this.safely("A listener", () => listener.placed?.(theirs))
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
      this.check(countedAs(by), true)
      await this.load(countedAs(by), true)
      return { stateVector: this.stateVector }
    })
  }

  diff(by: Author, may: () => boolean, stateVector: Uint8Array | undefined):
    Promise<{ update: Uint8Array; stateVector: Uint8Array } | { refused: Refusal }> {
    const person = countedAs(by)
    return this.answering(async () => {
      this.check(person, true)
      // Loaded first, which says how large it is.
      await this.load(person, true)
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
  protected answering<T>(task: () => Promise<T>): Promise<T | { refused: Refusal }> {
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
  protected treeSeen(after = SOUND_WITHIN_MS): void {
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
      const history = result.history ? [whole(undefined, "repair", result.history)] : []
      if (result.made.length) this.commit(result, result.made, undefined, history)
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
  protected commit(result: Seen, made: Uint8Array[], by: string | undefined, history?: HistoryWrite[]): void {
    const before = { stateVector: this.stateVector, breaks: this.breaks, size: this.size }
    if (history) this.pointBack(history)
    this.accept(made, by, undefined, { history })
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
    // Behind from the moment anything is taken that the words last read do not have, whether or not they are written.
    if (this.unwritten.behind) {
      this.check(person, true)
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
      await this.recordFilesNow(countedAs(by))
      return { recorded: true as const }
    })
  }

  /* ── Code ───────────────────────────────────────────────────────────────── */

  /** Holds the note while `task` waits for a sound tree and runs in its turn. */
  protected async whenSettled<T>(person: string, task: () => Promise<T>, reading = false):
    Promise<T | { refused: Refusal }> {
    this.hold()
    try {
      const loaded = await this.answering(async () => {
        this.check(person, reading)
        await this.load(person, reading)
        return undefined
      })
      if (loaded) return loaded
      await this.sound()
      return await this.answering(async () => {
        this.check(person, reading)
        return task()
      })
    } finally {
      this.unhold()
    }
  }

  async read<T>(by: Author, work: NamedRead<T>, may: () => boolean): Promise<{ result: T } | { refused: Refusal }> {
    const answer = await this.whenSettled(countedAs(by), async () => {
      const read = await this.send<"read">({ kind: "read", work }, countedAs(by))
      if (!allowed(may)) return { refused: "denied" as const }
      return "threw" in read ? { threw: read.threw } : { result: read.result as T }
    }, true)
    if ("threw" in answer) throw answer.threw
    return answer
  }

  async write<T>(by: Author, work: NamedWrite<T>, may: () => boolean, kind: WriteKind = "edit"):
    Promise<Applied & { result?: T }> {
    const person = countedAs(by)
    const answer = await this.whenSettled(person, async (): Promise<(Applied & { result?: T }) | { threw: unknown }> => {
      await this.versionIfDue(person)
      const heavy = this.loadMs > NEAR_LOAD_MS
      const saved = await this.send<"save">({ kind: "save", by, work, heavy, words: this.askWords() }, person)
      if ("refused" in saved) {
        // The helper put its document back, which the open changes are no longer watching.
        if (saved.refused === "large") this.drop()
        return saved
      }
      // What the work threw can quote the note, so that too waits for `may`.
      if (!allowed(may)) this.deny(person)
      if ("threw" in saved) return saved
      if (this.gone) return { refused: "gone" }
      if (saved.made.length) this.commit(saved, saved.made, nameOf(by), saved.history && [whole(by, kind, saved.history)])
      else this.seen(saved, this.seq)
      if (saved.made.length && "sessionId" in by) this.tell((listener) => listener.agentSaved?.(by.agent, saved.history?.blocks))
      this.treeSeen()
      const seq = this.seq
      await this.applyDue()
      return { seq, result: saved.result as T }
    })
    if ("threw" in answer) throw answer.threw
    return answer
  }
}
