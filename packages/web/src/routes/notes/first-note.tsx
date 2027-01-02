// Said once, before the operator's first note of their own is made, whichever way it is made (FR-035): that the company's
// agents can read and edit it, and behind a press what none of that stops. Cancel makes nothing.
import { useCallback, useRef, useState, type ReactNode } from "react"
import { useQueryClient, type QueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { useMember } from "@/hooks/use-principal"
import { NOT_STOPPED } from "./human/readers"
import { useNotesShell } from "./note-shell"
import { fetchHumanNotes, HUMAN_NOTES_KEY } from "./people"
import { fetchKeptOut, KEPT_OUT_KEY } from "./take-on/api"
import { Starts, useSettled } from "./take-on/read-first"

const LOCK = "You can lock a note or close it to agents at any time. An agent that reads a note can repeat it elsewhere."
const OPENS = `This note starts open to them. ${LOCK.replace("a note or", "it or")}`
/** For a copy of a note that is closed to agents, which the copy is too. */
const STAYS_CLOSED = `Notes you make start open to them; this copy stays closed, as the note it comes from is. ${LOCK}`

/** The first of them is what the sentence above the press has just said. */
const WORDS = NOT_STOPPED.slice(1)

/**
 * Whether the warning is due: the operator, with no note of their own yet. The gateway answers the list of what is kept
 * out to the operator alone. Where either cannot be read, it is said.
 */
async function isDue(client: QueryClient): Promise<boolean> {
  try {
    const notes = await client.fetchQuery({ queryKey: HUMAN_NOTES_KEY, queryFn: fetchHumanNotes, staleTime: 0 })
    if (notes.some((note) => note.role === "owner")) return false
    return await client.fetchQuery({ queryKey: KEPT_OUT_KEY, queryFn: fetchKeptOut, staleTime: 0 }) !== null
  } catch {
    return true
  }
}

interface Held { make: () => void; closed: boolean }

function Warning({ closed, onCancel, onMake }: { closed: boolean; onCancel: () => void; onMake: () => void }) {
  const { stacked } = useNotesShell()
  // On a phone "Create note" comes up where New note was, so a second tap of the same press must not count. Nor may one
  // that lands beside the box close it before it has been seen.
  const { settled, start } = useSettled("")
  const onScreen = useRef(false)
  const shown = useCallback(() => { onScreen.current = true; start() }, [start])
  return (
    <Dialog open onOpenChange={(open) => { if (!open && (!onScreen.current || settled())) onCancel() }}>
      <DialogContent placement={stacked ? "sheet-bottom" : "center"} showCloseButton={false} className="flex max-h-[85dvh] flex-col gap-3 overflow-y-auto">
        <Starts start={shown} />
        <DialogTitle>The company’s agents can read and edit your notes</DialogTitle>
        <DialogDescription>{closed ? STAYS_CLOSED : OPENS}</DialogDescription>
        <details className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
          <summary className="focus-outline min-h-11 cursor-pointer content-center rounded-[var(--radius-sm)] font-[var(--weight-medium)] text-[var(--accent)]">What can go wrong</summary>
          {WORDS.map((words) => <p key={words} className="m-0 mt-1">{words}</p>)}
        </details>
        <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="ghost" className="min-h-11 w-full sm:w-auto" onClick={onCancel}>Cancel</Button>
          <Button className="min-h-11 w-full sm:w-auto" onClick={() => { if (settled()) onMake() }}>Create note</Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}

/**
 * `before(make)` makes the note at once, or after the warning is agreed to. `closed`: the note will be closed to agents.
 * `warning` is drawn by whoever calls it.
 */
export function useFirstNoteWarning(): { before: (make: () => void, closed?: boolean) => void; warning: ReactNode } {
  const client = useQueryClient()
  const member = useMember() !== null
  const [held, setHeld] = useState<Held | null>(null)
  // One press at a time: a second one while the first is still being looked into would make two.
  const asking = useRef(false)
  const before = (make: () => void, closed = false) => {
    // A board member's notes start closed to agents, and this is not theirs to be told.
    if (member) return make()
    if (asking.current) return
    asking.current = true
    void isDue(client).then((due) => {
      asking.current = false
      if (due) setHeld({ make, closed })
      else make()
    })
  }
  const warning = held && (
    <Warning closed={held.closed} onCancel={() => setHeld(null)} onMake={() => { held.make(); setHeld(null) }} />
  )
  return { before, warning }
}
