/**
 * The history of one open note, on the gateway's side (specs/025-notes-canvas: FR-008, 017, plan.md P5): listing what
 * changed, taking a change back, restoring a version, and what happens before somebody is given access. Everything here
 * that touches the document is done in the note's turn. WHO MAY DO ANY OF IT IS NOT DECIDED HERE: `may` asks `access.ts`.
 */
import { logger } from "../../shared/logger.js"
import {
  dismissUnplaced, documentNumber, lastMade, listChanges, listedChange, listVersions, newId, replaceStored, undoRows,
  undoneBy, unplacedFor, inParts, versionBefore, versionState, type HistoryWrite, type Kind, type VersionState,
} from "./history-store.js"
import { allowed, countedAs, nameOf, Note } from "./live-note.js"
import { storeWords } from "./live-store.js"
import type { Span } from "./change-types.js"
import type { Kept, Results } from "./helper-protocol.js"
import type { Author, ChangeEntry, Refusal, Returned, SeenVersion, Undid, NotUndone, VersionEntry } from "./live-types.js"
import { isUnrecorded, UNRECORDED } from "./record-codec.js"

/** What an undo may bring the helper, unpacked. */
export const UNDO_MAX_BYTES = 64 * 1024 * 1024

type Refused = { refused: Refusal }
type Cut = { since: string } | Refused
type UndoRead = Extract<NonNullable<ReturnType<typeof undoRows>>, { size: number }>
type Taking = Extract<Results["undo"], { made: Uint8Array[] }>

/** What a change made by code writes of itself: a row for each of its records, or one for none. */
function made(by: Author, kind: Kind, records: Kept[], undoes?: string): { id: string; writes: HistoryWrite[] } {
  const id = newId()
  const at = new Date().toISOString()
  const about = { change: { id, by, kind, startedAt: at }, endedAt: at, undoes }
  const writes = records.map((kept): HistoryWrite => ({ ...about, ...kept, shown: true, lost: isUnrecorded(kept) }))
  return { id, writes: writes.length ? writes : [{ ...about, blocks: [], shown: true }] }
}

export class HistoryNote extends Note {
  get document(): number {
    return documentNumber(this.shared.db, this.id)
  }

  changes(may: () => boolean, since: string): ChangeEntry[] | undefined {
    if (!allowed(may)) return undefined
    this.flush()
    return listChanges(this.shared.db, this.id, since)
  }

  versions(may: () => boolean, since: string): VersionEntry[] | undefined {
    if (!allowed(may)) return undefined
    this.flush()
    return listVersions(this.shared.db, this.id, since)
  }

  async look(versionId: string, by: Author, may: () => boolean, since: string): Promise<SeenVersion | undefined> {
    const listed = this.versions(may, since)?.find((one) => one.id === versionId)
    const stored = listed && versionState(this.shared.db, this.id, versionId, since)
    if (!stored) return undefined
    const drawn = await this.drawn({ id: versionId, ...stored }, countedAs(by))
    // Access may have gone, or the note, while it was drawn.
    if (this.gone || !allowed(may)) return undefined
    return "problem" in drawn ? { ...listed, markdown: null, problem: drawn.problem } : { ...drawn, ...listed }
  }

  unplaced(by: Author, may: () => boolean, since: string): Returned[] | undefined {
    if (!allowed(may)) return undefined
    this.flush()
    return unplacedFor(this.shared.db, this.id, by, since)
  }

  dismiss(id: string, by: Author, may: () => boolean, since: string): boolean {
    if (!allowed(may)) return false
    this.flush()
    return dismissUnplaced(this.shared.db, this.id, id, by, since)
  }

  /* ── Before access is given ─────────────────────────────────────────────── */

  async cut(by: Author, give: (since: string) => void): Promise<Cut> {
    const first = await this.tryCut(by, give)
    // The helper may only have been starting again.
    return "refused" in first && first.refused === "busy" ? this.tryCut(by, give) : first
  }

  /**
   * A note that cannot be opened is refused: nothing can take out of it what a new reader must not get, and it opens again
   * by itself, or a version restored over it does.
   */
  private async tryCut(by: Author, give: (since: string) => void): Promise<Cut> {
    if (this.gone) return { refused: "gone" }
    const person = countedAs(by)
    const outcome = await this.whenSettled(person, () => this.cutNow(person, give))
    if ("thrown" in outcome) throw outcome.thrown
    return outcome
  }

  /** The changes end, the marks that mark nothing go, what is left is kept as a version, and only then `give`. */
  private async cutNow(person: string, give: (since: string) => void): Promise<Cut | { thrown: unknown }> {
    await this.endChanges()
    if (this.open.ids().length || !this.flush()) return { refused: "busy" }
    const tidied = await this.send<"tidy">({ kind: "tidy" }, person)
    if (tidied.made.length) this.commit(tidied, tidied.made, undefined)
    const since = this.afterEveryChange()
    if (!(await this.keepVersion(person, true, since))) return { refused: this.gone ? "gone" : "busy" }
    // Last before access is given, so that a file just taken out is not one the list still names (files.ts).
    await this.recordFilesNow(person)
    return this.grant(give, since)
  }

  /** Later than every change made so far began, and than every version kept, whatever the clock says. */
  private afterEveryChange(): Date {
    const last = lastMade(this.shared.db, this.id)
    return new Date(Math.max(Date.now(), last ? Date.parse(last) + 1 : 0))
  }

  /** What `give` throws is the caller's, and goes back to them as it is. */
  private grant(give: (since: string) => void, since: Date): { since: string } | { thrown: unknown } {
    try {
      give(since.toISOString())
    } catch (thrown) {
      return { thrown }
    }
    return { since: since.toISOString() }
  }

  /* ── Taking a change back ───────────────────────────────────────────────── */

  async undo(changeId: string, by: Author, may: () => boolean, since: string):
    Promise<Undid | Refused | NotUndone | undefined> {
    if (!listedChange(this.shared.db, this.id, changeId, since)) return undefined
    if (this.gone) return { refused: "gone" }
    const answer = await this.whenSettled(countedAs(by), async () => ({ undid: await this.undoNow(changeId, by, may, since) }))
    const result = "refused" in answer ? answer : answer.undid
    if (!result || !("refused" in result) || result.refused !== "large") return result
    // Too much to take back is not too much to restore: the version from before it is the way.
    return { refused: "large", version: versionBefore(this.shared.db, this.id, changeId, since) ?? null }
  }

  private async undoNow(changeId: string, by: Author, may: () => boolean, since: string):
    Promise<Undid | Refused | NotUndone | undefined> {
    const unready = await this.readyToUndo(changeId, by, since)
    if (unready) return unready
    // Taken back already, and that still stands: asked twice, by two people say, it is done once.
    const already = undoneBy(this.shared.db, changeId)
    if (already) return { changeId: already, left: [], exact: true }
    const rows = this.toUndo(changeId, since)
    if (!rows || "refused" in rows) return rows
    const person = countedAs(by)
    // With the words, whenever they were last read: the title and search are stored with what is taken back.
    const result = await this.send<"undo">({ kind: "undo", by, ...rows.read(), watch: this.reported.watched(), words: true }, person)
    if ("gap" in result) return this.unrecorded(versionBefore(this.shared.db, this.id, changeId, since))
    // `unreadable`: a record of the change is of a shape this gateway does not know.
    if ("refused" in result) return result.refused === "unreadable" ? undefined : result
    if (!allowed(may)) this.deny(person)
    return this.takenBack(changeId, by, result)
  }

  /** Why a change cannot be taken back just now, if it cannot. What is to be done first is done. */
  private async readyToUndo(changeId: string, by: Author, since: string): Promise<Refused | undefined> {
    if (!(await this.over(changeId))) return { refused: "busy" }
    if (!inParts(this.shared.db, changeId) || undoneBy(this.shared.db, changeId) || this.isKept(since)) return
    // Taking this back may leave more than can be taken back in turn: the way back from that is to the note as it is.
    if (!(await this.keepVersion(countedAs(by), true))) return { refused: this.gone ? "gone" : "busy" }
    if (!(await this.over(changeId))) return { refused: "busy" }
  }

  /** Whether the note as it is now is a version already, and one this reader may see. */
  private isKept(since: string): boolean {
    const { at, changed } = this.version
    return !changed && at !== undefined && new Date(at).toISOString() >= since
  }

  /** A change still being typed is over once it is to be taken back. False where that cannot be written now. */
  private async over(changeId: string): Promise<boolean> {
    await this.endChanges(this.open.has(changeId) ? [changeId] : [])
    return !this.open.has(changeId) && this.flush()
  }

  /** What the helper is to be given for an undo, or why it is not asked. */
  private toUndo(changeId: string, since: string): UndoRead | Refused | NotUndone | undefined {
    const rows = undoRows(this.shared.db, this.id, changeId, since)
    if (!rows) return undefined
    // Without every record since, what became of the change's words cannot be known, and is not guessed at.
    if ("missing" in rows) return this.unrecorded(rows.missing)
    return rows.size > UNDO_MAX_BYTES ? { refused: "large" } : rows
  }

  private unrecorded(version: string | null | undefined): NotUndone {
    return { refused: "unrecorded", version: version ?? null }
  }

  private async takenBack(changeId: string, by: Author, result: Taking): Promise<Undid> {
    const { made: parts, history, left, exact } = result
    // Nothing of it was left to take back: there is no change to list, and none to take back in turn.
    if (!parts.length) return { changeId: null, left, exact }
    const { id, writes } = made(by, "undo", history, changeId)
    this.commit(result, parts, nameOf(by), writes)
    this.takeBackReports(result.found)
    this.treeSeen()
    await this.applyDue()
    return { changeId: id, left, exact }
  }

  /** Words reported as put nowhere that the note has again are no longer offered. */
  private takeBackReports(found: readonly Span[] | undefined): void {
    const retracted = this.reported.retract("", [], found)
    if (!retracted.length) return
    this.accept([], undefined, undefined, { retracted })
    this.flush()
    this.tellPlaced(retracted)
  }

  /* ── Restoring a version ────────────────────────────────────────────────── */

  async restore(versionId: string, by: Author, may: () => boolean, since: string): Promise<Undid | Refused | undefined> {
    this.flush()
    const version = versionState(this.shared.db, this.id, versionId, since)
    if (!version) return undefined
    if (this.gone) return { refused: "gone" }
    const person = countedAs(by)
    const closed = () => this.answering(() => this.restoreClosed(version, by, may))
    if (this.shared.guard.refusal(person, this.id) === "closed") return closed()
    const outcome = await this.whenSettled(person, () => this.restoreNow(version, by, may))
    return "refused" in outcome && outcome.refused === "closed" ? closed() : outcome
  }

  private async restoreNow(version: VersionState, by: Author, may: () => boolean): Promise<Undid | Refused> {
    const person = countedAs(by)
    const was = { ...this.version }
    const earlier = this.flush() ? await this.keepVersion(person, true) : undefined
    if (!earlier) return { refused: "busy" }
    const message = { kind: "restore" as const, by, ...version, watch: this.reported.watched(), words: true }
    const result = await this.send<"restore">(message, person).catch((error: unknown) => {
      this.unkeep(earlier, was)
      throw error
    })
    if ("refused" in result) {
      this.unkeep(earlier, was)
      return result
    }
    if (!allowed(may)) this.deny(person)
    const { id, writes } = made(by, "restore", result.history ? [result.history] : [])
    for (const write of writes) if (write.lost) write.version = earlier
    this.commit(result, result.made, nameOf(by), writes)
    this.takeBackReports(result.found)
    this.treeSeen()
    await this.applyDue()
    await this.listFiles(person)
    return { changeId: id, left: [], exact: true }
  }

  /** A note that cannot be opened has the version put in place of what is stored, which is kept aside. */
  private async restoreClosed(version: VersionState, by: Author, may: () => boolean): Promise<Undid | Refused> {
    // It may have been opened again while this waited its turn. What was accepted is written first, to be kept with the rest.
    if (this.shared.guard.refusal(undefined, this.id) !== "closed" || !this.flush()) return { refused: "busy" }
    if (!allowed(may)) return { refused: "denied" }
    if (this.shared.guard.isTurnedAway(countedAs(by), this.id)) return { refused: "spent" }
    // It becomes what is stored, so what marks nothing goes first, as it would have from a note that could be opened.
    const clean = await this.cleaned(version, countedAs(by))
    if (!clean) return { refused: "busy" }
    if (this.gone) return { refused: "gone" }
    if (!allowed(may)) return { refused: "denied" }
    // Nothing of what was there can be read, so nothing from before this can be taken back.
    const { id, writes } = made(by, "restore", [UNRECORDED])
    const { state, words } = clean
    replaceStored(this.shared.db, this.id, { state: Buffer.from(state) }, writes[0],
      () => words && storeWords(this.shared.db, this.id, words))
    this.startAfresh()
    await this.listFiles(countedAs(by))
    this.shared.changed(this.id)
    return { changeId: id, left: [], exact: true }
  }

  /** A restore brings the list of the note's files up to date before it answers, where that can be done now. */
  private async listFiles(person: string): Promise<void> {
    try {
      await this.recordFilesNow(person)
    } catch (error) {
      // The note is restored all the same, and the list follows its words as ever.
      logger.warn(`The files of note ${this.id} are not listed yet: ${String(error)}`)
    }
  }
}
