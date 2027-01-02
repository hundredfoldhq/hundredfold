import { useEffect, useRef } from "react"
import { ApiError } from "@/lib/api"
import { closedTabs } from "@/routes/chat/layout"
import { groupsOf } from "@/routes/chat/layout/split-layout"
import type { useSplitWorkingSet } from "@/routes/chat/layout/use-split-working-set"
import { openNote } from "@/routes/notes/human/api"
import { forgetSeen } from "@/routes/notes/human/marks"
import { parseNoteTabId } from "@/routes/notes/note-address"
import { useHumanNotes } from "@/routes/notes/people"

type Workspace = ReturnType<typeof useSplitWorkingSet>

const noteIdOf = (tabId: string): string | null => {
  const ref = parseNoteTabId(tabId)
  return ref?.kind === "human" ? ref.id : null
}

const isGone = async (id: string): Promise<boolean> =>
  openNote(id).then(() => false, (error: unknown) => error instanceof ApiError && error.status === 404)

/**
 * A note the reader has lost leaves their tabs, and nothing of it stays in the browser (FR-032), whether it was taken back
 * while they looked or while they were away. Lost is one they had, in a tab kept from before or in their list, that the
 * list no longer holds and the gateway no longer answers for. An address they never had stays open and says so.
 */
export function useForgetLostNotes({ split, vanish, hydrated }: Workspace) {
  const { data: notes } = useHumanNotes()
  const had = useRef(new Set<string>())
  const restored = useRef(false)
  const asking = useRef(new Set<string>())
  const { layout } = split
  // The latest, for an answer that comes back after the layout has moved on.
  const drop = useRef(vanish)
  drop.current = vanish
  useEffect(() => {
    if (!hydrated) return
    const open = groupsOf(layout).flatMap((group) => group.tabs).flatMap((tabId) => {
      const id = noteIdOf(tabId)
      return id ? [{ tabId, id }] : []
    })
    // The first layout seen is the one kept from before: nothing an address names has been opened in it yet.
    if (!restored.current) {
      restored.current = true
      for (const { id } of open) had.current.add(id)
    }
    if (!notes) return
    for (const note of notes) had.current.add(note.id)
    const listed = new Set(notes.map((note) => note.id))
    for (const { tabId, id } of open) {
      if (listed.has(id) || !had.current.has(id) || asking.current.has(id)) continue
      asking.current.add(id)
      void isGone(id).then((gone) => {
        asking.current.delete(id)
        if (!gone) return
        drop.current(tabId)
        closedTabs.forget(tabId)
        forgetSeen(id)
      })
    }
  }, [hydrated, layout, notes])
}
