// The bar's More. It holds what the note's routes do for this reader today, and nothing else.
import { useState, type FormEvent } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Clock, EyeOff, Folder, Lock, MoreHorizontal, Play, Trash2 } from "@/components/ui/icon"
import { Input } from "@/components/ui/input"
import { useMember } from "@/hooks/use-principal"
import { useEmployeeNamer } from "@/routes/calendar/use-employee-namer"
import { raiseNotice } from "@/lib/notices"
import { HUMAN_NOTES_KEY } from "../people"
import type { HumanNote } from "../types"
import { stopWords } from "./marks"
import { deleteNote, letAgentBack, moveNote, setNoteAccess } from "./api"

function useChange() {
  const client = useQueryClient()
  return useMutation({
    mutationFn: ({ run }: { run: () => Promise<unknown>; failed: string }) => run(),
    onSettled: () => client.invalidateQueries({ queryKey: HUMAN_NOTES_KEY }),
    onError: (_, { failed }) => raiseNotice({ key: "note-change", level: "error", title: failed }),
  })
}

function MoveDialog({ folder, onMove, onClose }: { folder: string; onMove(folder: string): void; onClose(): void }) {
  const [value, setValue] = useState(folder)
  const submit = (event: FormEvent) => {
    event.preventDefault()
    onMove(value.split("/").map((name) => name.trim()).filter(Boolean).join("/"))
    onClose()
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent>
        <form onSubmit={submit} className="flex flex-col gap-3">
          <DialogTitle>Move to folder</DialogTitle>
          <label className="flex flex-col gap-1 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
            Folder, with / between one and the one inside it. Leave empty for the top.
            <Input autoFocus value={value} onChange={(event) => setValue(event.target.value)} />
          </label>
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
            <Button type="submit">Move</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

/**
 * Everybody who can read a note has its history. The owner has what is done with it, and whoever may edit is told which
 * agents are stopped here, and can let each back. Only an instance owner's note can be opened to agents.
 */
export function NoteMore({ note, stopped, onHistory }: { note: HumanNote; stopped: ReadonlyArray<{ employee: string }>; onHistory(): void }) {
  const member = useMember()
  const name = useEmployeeNamer()
  const change = useChange()
  const [moving, setMoving] = useState(false)
  const owner = note.role === "owner"
  const closed = note.closedToAgents === true
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-lg" aria-label="More" data-note-more className="shrink-0 text-[var(--text-tertiary)]">
            <MoreHorizontal size={18} aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem className="min-h-11" onClick={onHistory}>
            <Clock aria-hidden />History
          </DropdownMenuItem>
          {stopped.map(({ employee }) => (
            <DropdownMenuItem key={employee} className="min-h-11" onClick={() => change.mutate({ run: () => letAgentBack(note.id, employee), failed: `${stopWords(employee, name).letBack}: that did not work. Try again.` })}>
              <Play aria-hidden />{stopWords(employee, name).letBack}
            </DropdownMenuItem>
          ))}
          {owner && (
            <>
              <DropdownMenuItem className="min-h-11" onClick={() => change.mutate({ run: () => setNoteAccess(note.id, { locked: !note.locked }), failed: note.locked ? "The note was not unlocked. Try again." : "The note was not locked. Try again." })}>
                <Lock aria-hidden />{note.locked ? "Unlock for agents" : "Lock against agents’ changes"}
              </DropdownMenuItem>
              {!member && (
                <DropdownMenuItem className="min-h-11" onClick={() => change.mutate({ run: () => setNoteAccess(note.id, { openToCompany: closed }), failed: "Who can read the note was not changed. Try again." })}>
                  <EyeOff aria-hidden />{closed ? "Open to the company’s agents" : "Close to the company’s agents"}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem className="min-h-11" onClick={() => setMoving(true)}>
                <Folder aria-hidden />Move to folder…
              </DropdownMenuItem>
              <DropdownMenuItem className="min-h-11" variant="destructive" onClick={() => change.mutate({ run: () => deleteNote(note.id), failed: "The note was not deleted. Try again." })}>
                <Trash2 aria-hidden />Delete
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {moving && <MoveDialog folder={note.folder} onClose={() => setMoving(false)} onMove={(folder) => change.mutate({ run: () => moveNote(note.id, folder), failed: "The note was not moved. Try again." })} />}
    </>
  )
}
