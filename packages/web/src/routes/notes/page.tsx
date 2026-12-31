import { useMemo, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { PageLayout } from "@/components/page-layout"
import { noteHref } from "./note-address"
import { FolderHome } from "./note-folders"
import { NoteList } from "./note-list"
import { useNotesShell } from "./note-shell"
import { NoteUnavailable } from "./note-unavailable"
import { useCreateNote, useNotes } from "./use-notes"
import { buildNotesPath, parseNotesLocation, type NotesLocation } from "./notes-route"
import { notesIn } from "./visible-notes"

/**
 * The Notes tab. Each note opens in a tab of its own (note-tab-view.tsx), so where the workspace has its sidebar there
 * is nothing to list here; on a phone, which has none, this is the folders and then the list.
 */
export function NotePage() {
  const { stacked, showList } = useNotesShell()
  const navigate = useNavigate()
  const { pathname } = useLocation()
  const [query, setQuery] = useState("")

  const location = useMemo(() => parseNotesLocation(pathname), [pathname])
  const { folder: selectedFolder, listOpen } = location

  const notesQuery = useNotes(query)
  const createNote = useCreateNote()

  const visibleNotes = useMemo(() => notesIn(notesQuery.data?.notes ?? [], selectedFolder), [notesQuery.data?.notes, selectedFolder])

  const go = (next: NotesLocation) => { void navigate(buildNotesPath(next)) }

  async function createNewNote() {
    // A refusal is shown from `createNote.error`, so there is nothing to do with it here.
    const created = await createNote.mutateAsync({
      title: "New Note",
      body: "",
      ...(selectedFolder !== null ? { folder: selectedFolder } : {}),
    }).catch(() => null)
    if (created) void navigate(noteHref({ kind: "agent", path: created.note.path }))
  }

  const folderTitle = selectedFolder === null
    ? "All Notes"
    : (notesQuery.data?.folders.find((f) => f.path === selectedFolder)?.name || selectedFolder || "Notes")

  const phone = () => {
    if (!listOpen) {
      return <FolderHome folders={notesQuery.data?.folders ?? []} total={notesQuery.data?.notes.length ?? 0} selectedFolder={selectedFolder} listOpen={listOpen} onSelect={(folder) => go({ folder, notePath: null, listOpen: true })} />
    }
    return (
      <NoteList
        title={folderTitle}
        notes={visibleNotes}
        selectedPath={null}
        query={query}
        loading={notesQuery.isPending}
        error={notesQuery.isError}
        onQueryChange={setQuery}
        onCreate={() => { void createNewNote() }}
        createError={createNote.error}
        onBack={() => go({ folder: null, notePath: null, listOpen: false })}
      />
    )
  }

  return (
    <PageLayout>
      <div data-notes-page={stacked ? "stacked" : "editor"} className="flex h-full min-w-0 flex-col overflow-hidden bg-[var(--bg)]">
        {stacked ? phone() : (
          <>
            <h1 className="sr-only">Notes</h1>
            <NoteUnavailable onShowList={showList}>Choose a note to begin writing.</NoteUnavailable>
          </>
        )}
      </div>
    </PageLayout>
  )
}

export default NotePage
