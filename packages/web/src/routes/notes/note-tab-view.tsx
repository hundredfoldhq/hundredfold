import { lazy, Suspense, useContext } from "react"
import { useNavigate } from "react-router-dom"
import { useShellSection } from "@/components/shell/shell-section"
import { TabHostContext } from "@/components/shell/tabs/tab-state"
import { useFeatures } from "@/hooks/use-features"
import { useMember } from "@/hooks/use-principal"
import { ApiError } from "@/lib/api"
import type { NoteRef } from "./note-address"
import { NoteEditor } from "./note-editor"
import { useAcceptSavedNote, useIsDark, useNotesShell } from "./note-shell"
import { NoteUnavailable } from "./note-unavailable"
import { useNote } from "./use-notes"

const NOT_AVAILABLE = "This note is not available."
const NOT_OPENED = "This note could not be opened."
const OPENING = "Opening note…"

const HumanNotePage = lazy(() => import("./human/note-page"))

/** A note in its own tab: an agent's in the Markdown editor, a person's on its page. */
export default function NoteTabView({ tabId, note }: { tabId: string; note: NoteRef }) {
  const member = useMember() !== null
  const off = useFeatures().data?.notesEnabled === false
  // A board member does not get agents' notes (FR-018), and none is drawn where Notes is switched off (FR-026).
  if (off || (member && note.kind === "agent")) return <NoteUnavailable>{NOT_AVAILABLE}</NoteUnavailable>
  if (note.kind === "human") {
    return (
      <Suspense fallback={<NoteUnavailable>{OPENING}</NoteUnavailable>}>
        <HumanNotePage key={note.id} id={note.id} tabId={tabId} />
      </Suspense>
    )
  }
  return <AgentNoteView tabId={tabId} path={note.path} />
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
