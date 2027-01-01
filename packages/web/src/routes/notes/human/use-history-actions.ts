// What is asked from a note's history: one change taken back, a version restored, and that restore taken back. All of
// it goes through what the agents' notice uses, refusals and their words included.
import { useRef, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { raiseNotice } from "@/lib/notices"
import { HUMAN_NOTES_KEY } from "../people"
import { restoreVersion } from "./api"
import { takeBack, type Outcome } from "./undo-changes"

/** The key of the restore made from here. */
export const RESTORE = "restore"

export function useHistoryActions(id: string) {
  const client = useQueryClient()
  const [busy, setBusy] = useState(false)
  /** By the id of the row asked of, and under `RESTORE`. */
  const [outcomes, setOutcomes] = useState<Record<string, Outcome>>({})
  const held = useRef(false)
  // One at a time: each is done to the note the one before it left.
  const alone = async (work: () => Promise<void>) => {
    if (held.current) return
    held.current = true
    setBusy(true)
    await work()
    held.current = false
    setBusy(false)
    void client.invalidateQueries({ queryKey: HUMAN_NOTES_KEY })
  }
  const keep = (key: string, outcome: Outcome) => setOutcomes((was) => ({ ...was, [key]: outcome }))
  /** `changes` of one row, oldest first. */
  const undo = (row: string, changes: ReadonlyArray<{ id: string }>) => alone(async () => keep(row, await takeBack(id, changes, () => {})))
  /** True once the note is as the version was. */
  const restore = async (version: string, at: string): Promise<boolean> => {
    let done = false
    await alone(async () => {
      try {
        const { changeId } = await restoreVersion(id, version)
        keep(RESTORE, { taken: [], total: 0, notes: [], restored: { changeId, at } })
        done = true
      } catch {
        raiseNotice({ key: "note-restore", level: "error", title: "The version was not restored. Try again." })
      }
    })
    return done
  }
  const unrestore = () => alone(async () => {
    const restored = outcomes[RESTORE]?.restored
    if (!restored?.changeId) return
    const outcome = await takeBack(id, [{ id: restored.changeId }], () => {})
    // A failure that may pass leaves the button there to be pressed again.
    keep(RESTORE, { ...outcome, ofRestore: true, restored: outcome.stopped && !outcome.stopped.version ? restored : undefined })
  })
  return { busy, outcomes, undo, restore, unrestore, clear: () => setOutcomes({}) }
}

export type HistoryActions = ReturnType<typeof useHistoryActions>
