// **Copy to my notes** on an agents' note (FR-013): the note as the copy will look, drawn as notes are drawn before the
// editor loads, what will look different in words, and one button. The gateway decides which files have it.
import { useEffect, useRef, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { ApiError } from "@/lib/api"
import { raiseNotice } from "@/lib/notices"
import { useFirstNoteWarning } from "./first-note"
import { copyAgentNote, previewCopy, type CopyPreview } from "./human/api"
import { NoteWords } from "./human/words"
import { noteHref } from "./note-address"
import { NOTE_ICONS } from "./note-icon"
import { HUMAN_NOTES_KEY } from "./people"

const reason = (error: unknown): string => (error instanceof ApiError && error.status !== 404 ? error.message : "This note can’t be copied.")

const SEE_AGAIN = new Set([404, 409, 413])

function Preview({ note }: { note: CopyPreview }) {
  return (
    <>
      <div tabIndex={0} role="region" aria-label="The note as it will look" className="min-h-0 flex-1 overflow-y-auto rounded-[var(--radius-md)] border border-[var(--separator)] px-3 py-3">
        <h3 className="m-0 break-words pl-[9px] text-[length:var(--text-title3)] font-[var(--weight-bold)]">{note.title}</h3>
        <NoteWords markdown={note.markdown} apps={note.apps} pictures={note.pictures} />
      </div>
      {note.differences.length > 0 && (
        <ul aria-label="What will look different" className="m-0 list-none p-0 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">
          {note.differences.map((sentence) => <li key={sentence}>{sentence}</li>)}
        </ul>
      )}
    </>
  )
}

/** Somebody who has gone elsewhere while it was being made is left where they are. */
function useStillHere() {
  const here = useRef(false)
  useEffect(() => {
    here.current = true
    return () => { here.current = false }
  }, [])
  return here
}

function CopyDialog({ path, onClose }: { path: string; onClose(): void }) {
  const client = useQueryClient()
  const navigate = useNavigate()
  const first = useFirstNoteWarning()
  const [changed, setChanged] = useState(false)
  const here = useStillHere()
  // Nothing of it is kept once the dialog is closed, and it is asked for anew each time it is opened.
  const preview = useQuery({ queryKey: ["note-copy-preview", path], queryFn: () => previewCopy(path), retry: false, gcTime: 0, staleTime: Infinity })
  const copy = useMutation({
    mutationFn: (revision: string) => copyAgentNote(path, revision),
    onSuccess: ({ note }) => {
      void client.invalidateQueries({ queryKey: HUMAN_NOTES_KEY })
      if (!here.current) return
      onClose()
      void navigate(noteHref({ kind: "human", id: note.id }))
    },
    onError: (error) => {
      // It is not what was seen any more (changed, gone, or grown too long), so it is looked at again: what is there
      // now is shown to be pressed, or why there is nothing to show.
      if (error instanceof ApiError && SEE_AGAIN.has(error.status)) {
        setChanged(true)
        void preview.refetch()
      } else raiseNotice({ key: "note-copy", level: "error", title: "The note was not copied.", description: reason(error) })
    },
  })
  // A second look that fails says why, and what was seen before it is not shown as if it still stood.
  const failed = preview.isError && !preview.isFetching
  const seen = preview.isFetching || failed ? undefined : preview.data
  return (
    <>
      {/* Closing would not stop a copy being made, so it stays until there is an answer. */}
      <Dialog open onOpenChange={(open) => { if (!open && !copy.isPending) onClose() }}>
        <DialogContent showCloseButton={!copy.isPending} className="flex max-h-[85dvh] flex-col gap-3 sm:max-w-[640px]">
          <DialogTitle>Copy to my notes</DialogTitle>
          <DialogDescription>{changed && !failed ? "The file has changed. This is how it looks now." : "A note of your own, made from this file. The file stays as it is."}</DialogDescription>
          {seen
            ? <Preview note={seen} />
            : <p role="status" className="m-0 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{failed ? reason(preview.error) : "Making a preview…"}</p>}
          <Button className="min-h-11 w-full shrink-0 sm:ml-auto sm:w-auto" disabled={!seen || copy.isPending} onClick={() => { if (seen) first.before(() => copy.mutate(seen.revision)) }}>
            Copy
          </Button>
        </DialogContent>
      </Dialog>
      {first.warning}
    </>
  )
}

export function CopyToMine({ path }: { path: string }) {
  const [open, setOpen] = useState(false)
  const Icon = NOTE_ICONS.page
  return (
    <>
      <Button variant="ghost" size="sm" className="min-h-11 shrink-0" onClick={() => setOpen(true)}>
        <Icon size={16} aria-hidden />
        Copy to my notes
      </Button>
      {open && <CopyDialog path={path} onClose={() => setOpen(false)} />}
    </>
  )
}
