/**
 * The history of one open note, on the gateway's side (specs/025-notes-canvas: FR-008, 017, plan.md P5): listing what
 * changed, taking a change back, restoring a version, and what happens before somebody is given access. Everything here
 * that touches the document is done in the note's turn. WHO MAY DO ANY OF IT IS NOT DECIDED HERE: `may` asks `access.ts`.
 */
import { logger } from "../../shared/logger.js"
import {
  dismissUnplaced, documentNumber, lastStart, listChanges, listedChange, listVersions, newId, replaceStored, undoRows,
  unplacedFor, versionBefore, versionState, type HistoryWrite, type Kind, type VersionState,
} from "./history-store.js"
import { allowed, nameOf, Note } from "./live-note.js"
import type { Kept } from "./helper-protocol.js"
import type { Author, ChangeEntry, Refusal, Returned, Undid, NotUndone, VersionEntry } from "./live-types.js"
import { isUnrecorded, UNRECORDED } from "./record-codec.js"

/** What an undo may bring the helper, unpacked. */
export const UNDO_MAX_BYTES = 64 * 1024 * 1024

type Refused = { refused: Refusal }
type Cut = { since: string } | Refused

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

  changes(may: () => boolean, since?: string): ChangeEntry[] | undefined {
    if (!allowed(may)) return undefined
    this.flush()
    return listChanges(this.shared.db, this.id, since)
  }

  versions(may: () => boolean, since?: string): VersionEntry[] | undefined {
    if (!allowed(may)) return undefined
    this.flush()
    return listVersions(this.shared.db, this.id, since)
  }

  unplaced(by: Author, may: () => boolean): Returned[] | undefined {
    if (!allowed(may)) return undefined
    this.flush()
    return unplacedFor(this.shared.db, this.id, by)
  }

  dismiss(id: string, by: Author, may: () => boolean): boolean {
    if (!allowed(may)) return false
    this.flush()
    return dismissUnplaced(this.shared.db, this.id, id, by)
  }

  /* ── Before access is given ─────────────────────────────────────────────── */

  async cut(by: Author, give: (since: string) => void): Promise<Cut> {
    const first = await this.tryCut(by, give)
    // The helper may only have been starting again.
    return "refused" in first && first.refused === "busy" ? this.tryCut(by, give) : first
  }

  private async tryCut(by: Author, give: (since: string) => void): Promise<Cut> {
    if (this.gone) return { refused: "gone" }
    const person = nameOf(by)
    const away = this.shared.guard.refusal(person, this.id)
    if (away === "spent") return { refused: "spent" }
    const closed = () => this.answering(() => this.cutClosed(person, give))
    let outcome = away === "closed" ? await closed() : await this.whenSettled(person, () => this.cutNow(person, give))
    if (away !== "closed" && "refused" in outcome && outcome.refused === "closed") outcome = await closed()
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
    if (!(await this.keepVersion(person, true, since))) return { refused: "busy" }
    // Last before access is given, so that a file just taken out is not one the list still names (files.ts).
    await this.recordFilesNow(person)
    return this.grant(give, since)
  }

  /**
   * A note nobody can open has nothing to tidy: its changes are ended in the database, and access is given. Unless its
   * list of files is behind, which only a restore can then put right: it is refused as `closed` until one has.
   */
  private async cutClosed(person: string, give: (since: string) => void): Promise<Cut | { thrown: unknown }> {
    this.abandon()
    if (!this.flush()) return { refused: "busy" }
    await this.recordFilesNow(person)
    return this.grant(give, this.afterEveryChange())
  }

  /** Later than the start of every change made so far. */
  private afterEveryChange(): Date {
    const last = lastStart(this.shared.db, this.id)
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

  async undo(changeId: string, by: Author, may: () => boolean, since?: string):
    Promise<Undid | Refused | NotUndone | undefined> {
    if (!listedChange(this.shared.db, this.id, changeId, since)) return undefined
    if (this.gone) return { refused: "gone" }
    const answer = await this.whenSettled(nameOf(by), async () => ({ undid: await this.undoNow(changeId, by, may, since) }))
    const result = "refused" in answer ? answer : answer.undid
    if (!result || !("refused" in result) || result.refused !== "large") return result
    // Too much to take back is not too much to restore: the version from before it is the way.
    return { refused: "large", version: versionBefore(this.shared.db, this.id, changeId, since) ?? null }
  }

  private async undoNow(changeId: string, by: Author, may: () => boolean, since?: string):
    Promise<Undid | Refused | NotUndone | undefined> {
    // A change still being typed is over once it is to be taken back.
    await this.endChanges(this.open.has(changeId) ? [changeId] : [])
    if (this.open.has(changeId) || !this.flush()) return { refused: "busy" }
    const rows = undoRows(this.shared.db, this.id, changeId, since)
    if (!rows) return undefined
    // Without every record since, what became of the change's words cannot be known, and is not guessed at.
    if ("missing" in rows) return { refused: "unrecorded", version: rows.missing }
    if (rows.size > UNDO_MAX_BYTES) return { refused: "large" }
    const person = nameOf(by)
    const result = await this.send<"undo">({ kind: "undo", by, ...rows.read(), words: this.askWords() }, person)
    // `unreadable`: a record of the change is of a shape this gateway does not know.
    if ("refused" in result) return result.refused === "unreadable" ? undefined : result
    if (!allowed(may)) this.deny(person)
    const { id, writes } = made(by, "undo", result.history, changeId)
    this.commit(result, result.made, person, writes)
    this.treeSeen()
    await this.applyDue()
    return { changeId: id, left: result.left, exact: result.exact }
  }

  /* ── Restoring a version ────────────────────────────────────────────────── */

  async restore(versionId: string, by: Author, may: () => boolean, since?: string): Promise<Undid | Refused | undefined> {
    this.flush()
    const version = versionState(this.shared.db, this.id, versionId, since)
    if (!version) return undefined
    if (this.gone) return { refused: "gone" }
    const person = nameOf(by)
    const closed = () => this.answering(() => this.restoreClosed(version, by, may))
    if (this.shared.guard.refusal(person, this.id) === "closed") return closed()
    const outcome = await this.whenSettled(person, () => this.restoreNow(version, by, may))
    return "refused" in outcome && outcome.refused === "closed" ? closed() : outcome
  }

  private async restoreNow(version: VersionState, by: Author, may: () => boolean): Promise<Undid | Refused> {
    const person = nameOf(by)
    const earlier = this.flush() ? await this.keepVersion(person, true) : undefined
    if (!earlier) return { refused: "busy" }
    const result = await this.send<"restore">({ kind: "restore", by, ...version, words: this.askWords() }, person)
    if ("refused" in result) return result
    if (!allowed(may)) this.deny(person)
    const { id, writes } = made(by, "restore", result.history ? [result.history] : [])
    for (const write of writes) if (write.lost) write.version = earlier
    this.commit(result, result.made, person, writes)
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
    // Nothing of what was there can be read, so nothing from before this can be taken back.
    const { id, writes } = made(by, "restore", [UNRECORDED])
    replaceStored(this.shared.db, this.id, version, writes[0])
    this.startAfresh()
    await this.listFiles(nameOf(by))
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
