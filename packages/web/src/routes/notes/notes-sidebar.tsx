import { useEffect, useMemo, useState } from "react"
import { useLocation, useNavigate } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { PenSquare } from "@/components/ui/icon"
import { dragRegionProps } from "@/components/shell/window-chrome/window-chrome"
import { tabPath } from "@/components/shell/tabs/registry"
import { useTabState } from "@/components/shell/tabs/tab-state"
import { routeTabFor } from "@/components/shell/tabs/route-location"
import { FolderRows } from "./note-folders"
import { CreateError, NoteRows, SearchField } from "./note-list"
import { noteAt, noteHref } from "./note-address"
import { parseNotesLocation, type NotesLocation } from "./notes-route"
import { useCreateNote, useNotes } from "./use-notes"
import { notesIn } from "./visible-notes"

const NOTES_TAB_ID = routeTabFor({ pathname: "/notes", search: "" })!.tabId

/** The list the Notes tab is showing, open or not. */
function useNotesTabLocation(): NotesLocation {
  const state = useTabState(NOTES_TAB_ID)
  return useMemo(() => parseNotesLocation(tabPath(NOTES_TAB_ID, state) ?? "/notes"), [state])
}

/** The open note is the one in the tab in front, which is what the address names. */
function useOpenNotePath(): string | null {
  const front = noteAt(useLocation().pathname)
  return front?.kind === "agent" ? front.path : null
}

/** The folder whose notes the sidebar lists. Picking one only filters the list; when the Notes tab moves to another
 *  folder, the sidebar follows it. */
function useSidebarFolder(tab: NotesLocation) {
  const [folder, setFolder] = useState(() => tab.folder)
  useEffect(() => {
    if (tab.listOpen) setFolder(tab.folder)
  }, [tab.folder, tab.listOpen])
  return [folder, setFolder] as const
}

/** The section's top row, as the other lists have one: on the desktop shell it moves the window. */
function SidebarTop({ onNew }: { onNew: () => void }) {
  return (
    <header {...dragRegionProps()} data-window-top-row="" className="flex items-center gap-2 pb-2 pl-[calc(1rem+var(--window-controls-notch,0px))] pr-3 pt-3">
      <h2 {...dragRegionProps()} className="min-w-0 flex-1 truncate text-[length:var(--text-headline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">Notes</h2>
      <Button variant="ghost" size="icon" aria-label="New note" onClick={onNew} className="text-[var(--accent)]">
        <PenSquare size={19} aria-hidden />
      </Button>
    </header>
  )
}

/**
 * The Notes section's sidebar, on the same panel as the chat, consoles and calendar lists: folders, then the notes of the
 * one picked, with search and New note. Picking a note opens it in its own tab.
 */
export default function NotesSidebar() {
  const navigate = useNavigate()
  const tab = useNotesTabLocation()
  const openPath = useOpenNotePath()
  const [picked, setFolder] = useSidebarFolder(tab)
  const [query, setQuery] = useState("")
  const notesQuery = useNotes(query)
  const createNote = useCreateNote()
  const notes = notesQuery.data?.notes ?? []
  const folders = notesQuery.data?.folders ?? []
  // A folder that is gone (deleted on disk) lists everything, not nothing. A search hides folders, so it keeps the pick.
  const gone = !query && notesQuery.data !== undefined && !folders.some((one) => one.path === picked)
  const folder = gone ? null : picked
  // A search looks through every note, so no folder is in force while one is typed, and the folders stand aside: the
  // rows the gateway answers with are the folders of the matches, not the folders there are.
  const listed = query ? null : folder

  async function createNewNote() {
    // A refusal is shown from `createNote.error`, so there is nothing to do with it here.
    const created = await createNote.mutateAsync({ title: "New Note", body: "", ...(folder !== null ? { folder } : {}) }).catch(() => null)
    if (created) void navigate(noteHref({ kind: "agent", path: created.note.path }))
  }

  return (
    <aside aria-label="Notes" data-notes-sidebar="" className="flex h-full min-w-0 flex-col">
      <SidebarTop onNew={() => { void createNewNote() }} />
      <CreateError error={createNote.error} className="px-4 pb-2" />
      <div className="px-3 pb-2">
        <SearchField query={query} onQueryChange={setQuery} />
      </div>
      {/* The folders take what they need up to a share of the column, so the notes always have room. */}
      <div role="group" aria-label="Folders" hidden={query !== ""} className="max-h-[35%] shrink-0 overflow-y-auto px-2">
        <FolderRows folders={folders} total={notes.length} selectedFolder={folder} onSelect={setFolder} />
      </div>
      <div role="group" aria-label="Note list" data-scrollable className="mt-2 min-h-0 flex-1 overflow-y-auto border-t border-[var(--separator)] px-2 pb-3 pt-2">
        <NoteRows
          notes={notesIn(notes, listed)}
          selectedPath={openPath}
          query={query}
          loading={notesQuery.isPending}
          error={notesQuery.isError}
        />
      </div>
    </aside>
  )
}
