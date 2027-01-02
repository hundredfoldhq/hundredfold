// What is asked from a note's history: one change taken back, a version restored, and that restore taken back. All of
// it goes through what the agents' notice uses, refusals and their words included.
import { useCallback, useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { ApiError } from "@/lib/api"
import { raiseNotice } from "@/lib/notices"
import { HUMAN_NOTES_KEY } from "../people"
import { restoreVersion, type NoteChange } from "./api"
import { takeBack, type Outcome } from "./undo-changes"

/** The key of the restore made from here. */
export const RESTORE = "restore"

/** An outcome, and whether the history as read since has said the same. */
type Said = Outcome & { confirmed?: true }

/** Whether the history says what an outcome says: `row` is the id of the row it was asked of. */
function borneOut(row: string, { restored, taken }: Outcome, changes: readonly NoteChange[]): boolean {
  const undoneBy = (id: string) => changes.find((one) => one.id === id)?.undoneBy
  if (restored?.changeId) return undoneBy(restored.changeId) === null
  if (taken.length) return taken.every((id) => !!undoneBy(id))
  return !undoneBy(row)
}

/**
 * What was said of a row, or of the restore, goes once a later reading of the history says otherwise: it has been undone
 * since, say, from another row. One the history has not said yet stays. The same object where nothing changes.
 */
function reconciled(outcomes: Record<string, Said>, changes: readonly NoteChange[]): Record<string, Said> {
  let changed = false
  const next = Object.entries(outcomes).flatMap(([row, outcome]): Array<[string, Said]> => {
    const holds = borneOut(row, outcome, changes)
    if (holds === !!outcome.confirmed) return [[row, outcome]]
    changed = true
    return holds ? [[row, { ...outcome, confirmed: true }]] : []
  })
  return changed ? Object.fromEntries(next) : outcomes
}

/**
 * A refusal with a code says itself what became of the version, and asking again would get the same. Anything else may
 * pass. `readable`: the version's words are on screen.
 */
function notRestored(error: unknown, readable: boolean): string {
  if (!(error instanceof ApiError) || !error.code) return "The version was not restored. Try again."
  return error.code === "version_too_large" && readable ? `${error.message} You can still open it and copy its text.` : error.message
}

export function useHistoryActions(id: string) {
  const client = useQueryClient()
  const [busy, setBusy] = useState(false)
  /** By the id of the row asked of, and under `RESTORE`. */
  const [outcomes, setOutcomes] = useState<Record<string, Said>>({})
  /** The row last asked of, or `RESTORE`. */
  const [asked, setAsked] = useState<string>()
  const reconcile = useCallback((changes: readonly NoteChange[]) => setOutcomes((was) => reconciled(was, changes)), [])
  const held = useRef(false)
  // One at a time: each is done to the note the one before it left.
  const alone = async (row: string, work: () => Promise<void>) => {
    if (held.current) return
    held.current = true
    setAsked(row)
    setBusy(true)
    await work()
    held.current = false
    setBusy(false)
    void client.invalidateQueries({ queryKey: HUMAN_NOTES_KEY })
  }
  const keep = (key: string, outcome: Outcome) => setOutcomes((was) => ({ ...was, [key]: outcome }))
  /** `changes` of one row, oldest first. */
  const undo = (row: string, changes: ReadonlyArray<{ id: string }>) => alone(row, async () => keep(row, await takeBack(id, changes, () => {})))
  /** True once the note is as the version was. */
  const restore = async (version: string, at: string, readable: boolean): Promise<boolean> => {
    let done = false
    await alone(RESTORE, async () => {
      try {
        const { changeId } = await restoreVersion(id, version)
        keep(RESTORE, { taken: [], total: 0, notes: [], restored: { changeId, at } })
        done = true
      } catch (error) {
        raiseNotice({ key: "note-restore", level: "error", title: notRestored(error, readable) })
      }
    })
    return done
  }
  const unrestore = () => alone(RESTORE, async () => {
    const restored = outcomes[RESTORE]?.restored
    if (!restored?.changeId) return
    const outcome = await takeBack(id, [{ id: restored.changeId }], () => {})
    // A failure that may pass leaves the button there to be pressed again.
    keep(RESTORE, { ...outcome, ofRestore: true, restored: outcome.stopped && !outcome.stopped.version ? restored : undefined })
  })
  return { busy, outcomes, asked, reconcile, undo, restore, unrestore }
}

export type HistoryActions = ReturnType<typeof useHistoryActions>
