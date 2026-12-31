/**
 * The history of one open note, on the gateway's side (specs/025-notes-canvas: FR-008, 017, plan.md P5): listing what
 * changed, taking a change back, restoring a version, and what happens before somebody is given access. Everything here
 * that touches the document is done in the note's turn. WHO MAY DO ANY OF IT IS NOT DECIDED HERE: `may` asks `access.ts`.
 */
import {
  dismissUnplaced, documentNumber, lastStart, listChanges, listedChange, listVersions, newId, replaceStored, undoRows,
  unplacedFor, versionState, type HistoryWrite, type Kind,
} from "./history-store.js"
import { allowed, nameOf, Note } from "./live-note.js"
import type { Kept } from "./helper-protocol.js"
import type { Author, ChangeEntry, Refusal, Returned, Undid, VersionEntry } from "./live-types.js"

/** What an undo may bring the helper, unpacked. */
export const UNDO_MAX_BYTES = 64 * 1024 * 1024

type Refused = { refused: Refusal }
type Cut = { since: string } | Refused

/** What a change made by code writes of itself: a row for each of its records, or one for none. */
function made(by: Author, kind: Kind, records: Kept[], undoes?: string): { id: string; writes: HistoryWrite[] } {
  const id = newId()
  const at = new Date().toISOString()
  const about = { change: { id, by, kind, startedAt: at }, endedAt: at, undoes }
  const writes = records.map((kept): HistoryWrite => ({ ...about, ...kept, shown: true }))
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
    return allowed(may) ? listVersions(this.shared.db, this.id, since) : undefined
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
    if (away === "closed") return this.run(() => this.cutClosed(give))
    const outcome = await this.whenSettled(person, () => this.cutNow(person, give))
    if ("thrown" in outcome) throw outcome.thrown
    return "refused" in outcome && outcome.refused === "closed" ? this.run(() => this.cutClosed(give)) : outcome
  }

  /** The changes end, the marks that mark nothing go, what is left is kept as a version, and only then `give`. */
  private async cutNow(person: string, give: (since: string) => void): Promise<Cut | { thrown: unknown }> {
    await this.endChanges()
    if (this.open.ids().length || !this.flush()) return { refused: "busy" }
    const tidied = await this.send<"tidy">({ kind: "tidy" }, person)
    if (tidied.made.length) this.commit(tidied, tidied.made, undefined)
    const since = this.afterEveryChange()
    if (!(await this.keepVersion(person, true, since))) return { refused: "busy" }
    // To connect once a note records its files: bring that list up to date here, after the tidying and right before
    // access is given. If that fails it is `busy`, which `cut` tries once more.
    return this.grant(give, since)
  }

  /** A note nobody can open has nothing to tidy: its changes are ended in the database, and access is given. */
  private cutClosed(give: (since: string) => void): Cut {
    this.abandon()
    if (!this.flush()) return { refused: "busy" }
    const outcome = this.grant(give, this.afterEveryChange())
    if ("thrown" in outcome) throw outcome.thrown
    return outcome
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

  async undo(changeId: string, by: Author, may: () => boolean, since?: string): Promise<Undid | Refused | undefined> {
    if (!listedChange(this.shared.db, this.id, changeId, since)) return undefined
    if (this.gone) return { refused: "gone" }
    const answer = await this.whenSettled(nameOf(by), async () => ({ undid: await this.undoNow(changeId, by, may) }))
    return "refused" in answer ? answer : answer.undid
  }

  private async undoNow(changeId: string, by: Author, may: () => boolean): Promise<Undid | Refused | undefined> {
    // A change still being typed is over once it is to be taken back.
    await this.endChanges(this.open.has(changeId) ? [changeId] : [])
    if (this.open.has(changeId) || !this.flush()) return { refused: "busy" }
    const rows = undoRows(this.shared.db, this.id, changeId)
    if (!rows) return undefined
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
    const state = versionState(this.shared.db, this.id, versionId, since)
    if (!state) return undefined
    if (this.gone) return { refused: "gone" }
    const person = nameOf(by)
    const closed = () => this.run(() => this.restoreClosed(state, by, may))
    if (this.shared.guard.refusal(person, this.id) === "closed") return closed()
    const outcome = await this.whenSettled(person, () => this.restoreNow(state, by, may))
    return "refused" in outcome && outcome.refused === "closed" ? closed() : outcome
  }

  private async restoreNow(state: Uint8Array, by: Author, may: () => boolean): Promise<Undid | Refused> {
    const person = nameOf(by)
    if (!this.flush() || !(await this.keepVersion(person, true))) return { refused: "busy" }
    const result = await this.send<"restore">({ kind: "restore", by, state, words: this.askWords() }, person)
    if ("refused" in result) return result
    if (!allowed(may)) this.deny(person)
    const { id, writes } = made(by, "restore", result.history ? [result.history] : [])
    this.commit(result, result.made, person, writes)
    this.treeSeen()
    await this.applyDue()
    return { changeId: id, left: [], exact: true }
  }

  /** A note that cannot be opened has the version put in place of what is stored, which is kept aside. */
  private restoreClosed(state: Uint8Array, by: Author, may: () => boolean): Undid | Refused {
    // It may have been opened again while this waited its turn. What was accepted is written first, to be kept with the rest.
    if (this.shared.guard.refusal(undefined, this.id) !== "closed" || !this.flush()) return { refused: "busy" }
    if (!allowed(may)) return { refused: "denied" }
    const { id, writes } = made(by, "restore", [])
    replaceStored(this.shared.db, this.id, state, writes[0])
    this.startAfresh()
    return { changeId: id, left: [], exact: true }
  }
}
