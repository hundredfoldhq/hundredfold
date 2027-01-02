import { useEffect, useRef } from "react"
import { api, ApiError } from "@/lib/api"
import { raiseNotice } from "@/lib/notices"
import { closedTabs } from "@/routes/chat/layout"
import { groupsOf, type SplitLayout } from "@/routes/chat/layout/split-layout"
import type { useSplitWorkingSet } from "@/routes/chat/layout/use-split-working-set"
import { openNote } from "@/routes/notes/human/api"
import { forgetSeen } from "@/routes/notes/human/marks"
import { onceNoWordsHeld } from "@/routes/notes/human/sessions"
import { parseNoteTabId } from "@/routes/notes/note-address"
import { useHumanNotes } from "@/routes/notes/people"

type Workspace = ReturnType<typeof useSplitWorkingSet>

interface OpenTab { tabId: string; id: string }

/** A note they have had: whether this screen has listed it, and not only found its tab from before, and whose it was. */
interface Had { listed: boolean; own: boolean }

/** The same whether it was taken back or deleted, and with no title. */
const LOST = { key: "note-lost", title: "This note is no longer shared with you." }

const openNotes = (layout: SplitLayout): OpenTab[] => groupsOf(layout).flatMap((group) => group.tabs).flatMap((tabId) => {
  const ref = parseNoteTabId(tabId)
  return ref?.kind === "human" ? [{ tabId, id: ref.id }] : []
})

const notThere = (error: unknown): boolean => error instanceof ApiError && error.status === 404

/** Whether the note is still theirs to open, and `unknown` where that could not be asked. */
async function standing(id: string): Promise<"here" | "gone" | "unknown"> {
  try {
    await openNote(id)
    return "here"
  } catch (error) {
    if (!notThere(error)) return "unknown"
  }
  // With Notes switched off every note is answered for as one that is not there, and so is the list: nothing is lost then.
  try {
    await api.listHumanNotes()
    return "gone"
  } catch (error) {
    return notThere(error) ? "here" : "unknown"
  }
}

/** How long before a note that could not be asked about is asked about again, doubling up to the longest. */
const AGAIN_MS = 2_000
const AGAIN_LONGEST_MS = 60_000

/** A tab being asked about or waiting on its words, and what stops that. `gone` once the gateway has said so. */
interface Leaving { tab: OpenTab; gone: boolean; stop: () => void }

/** Asks about a note until it can be told, then waits for its words before `close`. */
function depart(tab: OpenTab, leaving: Map<string, Leaving>, close: (atOnce: boolean) => void, again = AGAIN_MS): void {
  let wanted = true
  const one: Leaving = { tab, gone: false, stop: () => { wanted = false } }
  leaving.set(tab.id, one)
  void standing(tab.id).then((found) => {
    if (!wanted) return
    if (found === "here") return void leaving.delete(tab.id)
    if (found === "unknown") {
      const timer = setTimeout(() => depart(tab, leaving, close, Math.min(again * 2, AGAIN_LONGEST_MS)), again)
      one.stop = () => clearTimeout(timer)
      return
    }
    one.gone = true
    let atOnce = true
    one.stop = onceNoWordsHeld(tab.id, () => close(atOnce))
    atOnce = false
  })
}

/** Its tab goes, and what the browser kept of it. Not told where its page has already said that it is lost. */
function forget({ tabId, id }: OpenTab, vanish: Workspace["vanish"], { tell }: { tell: boolean }): void {
  vanish(tabId)
  closedTabs.forget(tabId)
  forgetSeen(id)
  if (tell) raiseNotice(LOST)
}

/** Those closed by hand in the meantime: there is nothing more to wait for, and of one found gone nothing is kept. */
function closedByHand(open: readonly OpenTab[], leaving: Map<string, Leaving>, vanish: Workspace["vanish"]): void {
  const shown = new Set(open.map((tab) => tab.id))
  for (const [id, one] of leaving) {
    if (shown.has(id)) continue
    one.stop()
    leaving.delete(id)
    if (one.gone) forget(one.tab, vanish, { tell: false })
  }
}

/**
 * A note the reader has lost leaves their tabs, and nothing of it stays in the browser (FR-032), whether it was taken back
 * while they looked or while they were away. Lost is one they had, in a tab kept from before or in their list, that the
 * list no longer holds and the gateway no longer answers for. An address they never had stays open and says so.
 *
 * Words they typed that are not in the note keep its page, which offers them as the operator's does, until they are put
 * away.
 */
export function useForgetLostNotes({ split, vanish, hydrated }: Workspace) {
  const { data: notes } = useHumanNotes()
  const had = useRef(new Map<string, Had>())
  const restored = useRef(false)
  const leaving = useRef(new Map<string, Leaving>())
  const { layout } = split
  // The latest, for an answer that comes back after the layout or the list has moved on.
  const now = useRef({ vanish, notes })
  now.current = { vanish, notes }

  useEffect(() => {
    const waiting = leaving.current
    return () => {
      waiting.forEach((one) => one.stop())
      waiting.clear()
    }
  }, [])

  useEffect(() => {
    if (!hydrated) return
    const open = openNotes(layout)
    // The first layout seen is the one kept from before: nothing an address names has been opened in it yet.
    if (!restored.current) {
      restored.current = true
      for (const { id } of open) had.current.set(id, { listed: false, own: false })
    }
    closedByHand(open, leaving.current, now.current.vanish)
    if (!notes) return
    for (const note of notes) had.current.set(note.id, { listed: true, own: note.role === "owner" })
    const listed = new Set(notes.map((note) => note.id))

    const close = (tab: OpenTab, atOnce: boolean) => {
      leaving.current.delete(tab.id)
      // Given back while its words were waiting.
      if (now.current.notes?.some((note) => note.id === tab.id)) return
      const was = had.current.get(tab.id)
      had.current.delete(tab.id)
      // Somebody who was away is told nothing: it is simply not there. Nor is whoever deleted their own.
      forget(tab, now.current.vanish, { tell: atOnce && !!was?.listed && !was.own })
    }

    for (const tab of open) {
      if (listed.has(tab.id) || !had.current.has(tab.id) || leaving.current.has(tab.id)) continue
      depart(tab, leaving.current, (atOnce) => close(tab, atOnce))
    }
  }, [hydrated, layout, notes])
}
