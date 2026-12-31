import { useContext } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { useNavigate } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { useShellSection } from "@/components/shell/shell-section"
import { TabHostContext } from "@/components/shell/tabs/tab-state"
import { useFeatures } from "@/hooks/use-features"
import { useMember } from "@/hooks/use-principal"
import { api, ApiError } from "@/lib/api"
import type { NoteRef } from "./note-address"
import { NoteEditor } from "./note-editor"
import { useAcceptSavedNote, useIsDark, useNotesShell } from "./note-shell"
import { NoteUnavailable } from "./note-unavailable"
import { HUMAN_NOTES_KEY, useHumanNotes } from "./people"
import { useNote } from "./use-notes"

const NOT_AVAILABLE = "This note is not available."
const NOT_OPENED = "This note could not be opened."
const OPENING = "Opening note…"

/** A note in its own tab: an agent's in the Markdown editor; a person's has no page yet. */
export default function NoteTabView({ tabId, note }: { tabId: string; note: NoteRef }) {
  const member = useMember() !== null
  const off = useFeatures().data?.notesEnabled === false
  const { showList } = useNotesShell()
  // A board member does not get agents' notes (FR-018), and none is drawn where Notes is switched off (FR-026).
  if (off || (member && note.kind === "agent")) return <NoteUnavailable>{NOT_AVAILABLE}</NoteUnavailable>
  if (note.kind === "human") return <HumanNoteView id={note.id} onShowList={showList} />
  return <AgentNoteView tabId={tabId} path={note.path} />
}

/** A person's note, until its page is built. Its owner is offered a deleted one back. */
function HumanNoteView({ id, onShowList }: { id: string; onShowList?: () => void }) {
  const client = useQueryClient()
  const list = useHumanNotes()
  const note = list.data?.find((one) => one.id === id)
  const restore = useMutation({
    mutationFn: () => api.restoreHumanNote(id),
    onSuccess: () => client.invalidateQueries({ queryKey: HUMAN_NOTES_KEY }),
  })
  if (!list.data) {
    return <NoteUnavailable onShowList={onShowList}>{list.isError ? NOT_OPENED : OPENING}</NoteUnavailable>
  }
  if (!note?.deletedAt || note.role !== "owner") return <NoteUnavailable onShowList={onShowList}>{NOT_AVAILABLE}</NoteUnavailable>
  return (
    <NoteUnavailable
      onShowList={onShowList}
      action={<Button disabled={restore.isPending} onClick={() => restore.mutate()}>Restore</Button>}
    >
      {restore.isError ? "The note was not restored. Try again." : "This note is deleted."}
    </NoteUnavailable>
  )
}

function AgentNoteView({ tabId, path }: { tabId: string; path: string }) {
  const host = useContext(TabHostContext)
  const shell = useShellSection()
  const navigate = useNavigate()
  const { stacked, showList } = useNotesShell()
  const isDark = useIsDark()
  const accept = useAcceptSavedNote()
  const query = useNote(path)
  // A refetch that finds it gone keeps what it had read; the note is gone all the same.
  const gone = query.error instanceof ApiError && query.error.status === 404
  const note = gone ? undefined : query.data?.note

  if (!note) {
    return (
      <NoteUnavailable onShowList={showList}>
        {gone ? NOT_AVAILABLE : query.isError ? NOT_OPENED : OPENING}
      </NoteUnavailable>
    )
  }
  // A phone has no sidebar: back goes to the Notes tab as it was left.
  const back = () => { void navigate(shell?.addressOf("/notes") ?? "/notes") }
  return (
    <div data-note-tab={path} className="flex min-h-0 min-w-0 flex-1 flex-col">
      {/* The title is a field, so the page is named out of sight. */}
      <h1 className="sr-only">{note.title || "Note"}</h1>
      <div className="min-h-0 flex-1">
        <NoteEditor
          key={note.path}
          note={note}
          isDark={isDark}
          // Typing in a note keeps its tab, as sending in a chat does.
          onEdit={() => host?.keep?.(tabId)}
          onBack={stacked ? back : undefined}
          backLabel="Notes"
          onShowList={showList}
          onSaved={accept}
        />
      </div>
    </div>
  )
}
