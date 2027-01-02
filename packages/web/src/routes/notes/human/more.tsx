// The bar's More. It holds what the note's routes do for this reader today, and nothing else.
import { useState, type FormEvent } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Clock, EyeOff, FileText, Folder, Lock, MoreHorizontal, Play, Shapes, Trash2, Users } from "@/components/ui/icon"
import { Input } from "@/components/ui/input"
import { useMember } from "@/hooks/use-principal"
import { useEmployeeNamer } from "@/routes/calendar/use-employee-namer"
import { raiseNotice } from "@/lib/notices"
import { PageMenuItems, usePageMenuMark } from "../page-menu"
import { HUMAN_NOTES_KEY } from "../people"
import { ExportItem } from "./export-item"
import { MadeFromItem } from "./made-from"
import { stopWords } from "./marks"
import { deleteNote, letAgentBack, moveNote, setNoteAccess, type OpenedNote } from "./api"
import { EveryReader, noteReadersLine } from "./readers-line"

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

/** The page's line of who can read, which the canvas has no room for. Pressing it lists everybody, as on the page. */
function ReadersDialog({ data, onClose }: { data: OpenedNote; onClose(): void }) {
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="flex max-h-[80vh] flex-col gap-3 overflow-y-auto text-[length:var(--text-footnote)]">
        <DialogTitle>Who can read and edit this note</DialogTitle>
        <EveryReader audience={data.audience!} locked={data.note.locked === true} />
      </DialogContent>
    </Dialog>
  )
}

/** The line of who can read, which the canvas keeps here. */
function ReadersItem({ data, onOpen }: { data: OpenedNote; onOpen(): void }) {
  const line = noteReadersLine(data)
  if (!line) return null
  return (
    <>
      <DropdownMenuItem data-note-readers className="min-h-11 max-w-[min(86vw,340px)] whitespace-normal text-[var(--text-secondary)]" onClick={onOpen}>
        {line}
      </DropdownMenuItem>
      <DropdownMenuSeparator />
    </>
  )
}

function OwnerItems({ note, change, onMove }: { note: OpenedNote["note"]; change: ReturnType<typeof useChange>; onMove(): void }) {
  const member = useMember()
  const closed = note.closedToAgents === true
  return (
    <>
      <DropdownMenuItem className="min-h-11" onClick={() => change.mutate({ run: () => setNoteAccess(note.id, { locked: !note.locked }), failed: note.locked ? "The note was not unlocked. Try again." : "The note was not locked. Try again." })}>
        <Lock aria-hidden />{note.locked ? "Unlock for agents" : "Lock against agents’ changes"}
      </DropdownMenuItem>
      {!member && (
        <DropdownMenuItem className="min-h-11" onClick={() => change.mutate({ run: () => setNoteAccess(note.id, { openToCompany: closed }), failed: "Who can read the note was not changed. Try again." })}>
          <EyeOff aria-hidden />{closed ? "Open to the company’s agents" : "Close to the company’s agents"}
        </DropdownMenuItem>
      )}
      <DropdownMenuItem className="min-h-11" onClick={() => onMove()}>
        <Folder aria-hidden />Move to folder…
      </DropdownMenuItem>
      <ExportItem note={note} />
      <DropdownMenuItem className="min-h-11" variant="destructive" onClick={() => change.mutate({ run: () => deleteNote(note.id), failed: "The note was not deleted. Try again." })}>
        <Trash2 aria-hidden />Delete
      </DropdownMenuItem>
    </>
  )
}

interface MoreProps {
  data: OpenedNote
  canvas: boolean
  onCanvas(): void
  /** Sharing, where the bar has no button for it. */
  onShare?: () => void
  onHistory(): void
}

/**
 * Anybody who can read a note can go to the canvas and back from here, and has its history. The owner has what is done
 * with it. Whoever may edit is told which agents are stopped here, and can let each back. Only an instance owner's note
 * can be opened to agents.
 */
export function NoteMore({ data, canvas, onCanvas, onShare, onHistory }: MoreProps) {
  const { note } = data
  const stopped = data.stopped ?? []
  const [readers, setReaders] = useState(false)
  const name = useEmployeeNamer()
  const change = useChange()
  const [moving, setMoving] = useState(false)
  const mark = usePageMenuMark()
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-lg" aria-label="More" data-note-more className="shrink-0 text-[var(--text-tertiary)]" {...mark}>
            <MoreHorizontal size={18} aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <PageMenuItems />
          {canvas && <ReadersItem data={data} onOpen={() => setReaders(true)} />}
          {onShare && <DropdownMenuItem className="min-h-11" onClick={onShare}><Users aria-hidden />Share…</DropdownMenuItem>}
          <DropdownMenuItem className="min-h-11" onClick={onCanvas}>
            {canvas ? <FileText aria-hidden /> : <Shapes aria-hidden />}{canvas ? "Show as page" : "Show as canvas"}
          </DropdownMenuItem>
          <DropdownMenuItem className="min-h-11" onClick={onHistory}>
            <Clock aria-hidden />History
          </DropdownMenuItem>
          {data.madeFrom && <MadeFromItem path={data.madeFrom} />}
          {stopped.map(({ employee }) => (
            <DropdownMenuItem key={employee} className="min-h-11" onClick={() => change.mutate({ run: () => letAgentBack(note.id, employee), failed: `${stopWords(employee, name).letBack}: that did not work. Try again.` })}>
              <Play aria-hidden />{stopWords(employee, name).letBack}
            </DropdownMenuItem>
          ))}
          {note.role !== "owner" && <ExportItem note={note} />}
          {note.role === "owner" && <OwnerItems note={note} change={change} onMove={() => setMoving(true)} />}
        </DropdownMenuContent>
      </DropdownMenu>
      {readers && <ReadersDialog data={data} onClose={() => setReaders(false)} />}
      {moving && <MoveDialog folder={note.folder} onClose={() => setMoving(false)} onMove={(folder) => change.mutate({ run: () => moveNote(note.id, folder), failed: "The note was not moved. Try again." })} />}
    </>
  )
}
