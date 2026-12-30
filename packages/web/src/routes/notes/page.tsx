import { tabLayoutMinWidth } from "@/lib/tab-layout-width"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { Button } from "@/components/ui/button"
import { FileText, PanelLeft } from "@/components/ui/icon"
import { useLocation, useNavigate, useNavigationType } from "react-router-dom"
import { useQueryClient } from "@tanstack/react-query"
import { PageLayout } from "@/components/page-layout"
import { NOTES_SECTION, sectionSidebarShowing, useShellSection } from "@/components/shell/shell-section"
import { useTheme } from "@/routes/providers"
import { queryKeys } from "@/lib/query-keys"
import { FolderHome } from "./note-folders"
import { NoteList } from "./note-list"
import { NoteEditor } from "./note-editor"
import { useCreateNote, useNote, useNotes } from "./use-notes"
import {
  buildNotesPath,
  loadLastNotesLocation,
  parseNotesLocation,
  persistLastNotesLocation,
  type NotesLocation,
} from "./notes-route"
import type { NoteDocument, NoteSummary } from "./types"
import { notesIn } from "./visible-notes"

const narrowWindowQuery = () => `(max-width: ${tabLayoutMinWidth() - 1}px)`

function useNarrowWindow(): boolean {
  const [narrow, setNarrow] = useState(() => (
    typeof window !== "undefined" && window.matchMedia(narrowWindowQuery()).matches
  ))

  useEffect(() => {
    const media = window.matchMedia(narrowWindowQuery())
    const update = () => setNarrow(media.matches)
    update()
    media.addEventListener("change", update)
    return () => media.removeEventListener("change", update)
  }, [])

  return narrow
}

/**
 * Where the workspace has its sidebar, the sidebar holds the folders and the note list (notes-sidebar.tsx) and this
 * page is the open note alone, in a pane of any width. A phone has no sidebar, so there the page is the folders, the
 * list and the note, one at a time.
 */
function useNotesShell() {
  const shell = useShellSection()
  const narrowWindow = useNarrowWindow()
  const stacked = shell === null || narrowWindow
  // The way to the list while the sidebar is on another section, or folded.
  const showList = !stacked && !sectionSidebarShowing(shell, NOTES_SECTION, false) ? () => shell.pick(NOTES_SECTION) : undefined
  return { stacked, showList }
}

function useIsDark(): boolean {
  const { theme } = useTheme()
  return useMemo(() => {
    if (typeof document !== "undefined") {
      const attr = document.documentElement.getAttribute("data-theme")
      if (attr) return attr !== "light"
    }
    return theme !== "light"
  }, [theme])
}

export function NotePage() {
  const { stacked, showList } = useNotesShell()
  const isDark = useIsDark()
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const navigationType = useNavigationType()
  const { pathname } = useLocation()
  const [query, setQuery] = useState("")

  const location = useMemo(() => parseNotesLocation(pathname), [pathname])
  const { folder: selectedFolder, notePath: selectedPath, listOpen } = location

  const notesQuery = useNotes(query)
  const documentQuery = useNote(selectedPath)
  const createNote = useCreateNote()

  const visibleNotes = useMemo(() => notesIn(notesQuery.data?.notes ?? [], selectedFolder), [notesQuery.data?.notes, selectedFolder])

  const go = useCallback((next: NotesLocation, opts?: { replace?: boolean }) => {
    navigate(buildNotesPath(next), opts)
  }, [navigate])

  // Persist the current location so a later fresh visit can restore it.
  useEffect(() => {
    persistLastNotesLocation(location)
  }, [location])

  // Restore the last-open folder/note on a fresh landing at bare /notes — but
  // only on a real page load / back-forward (POP), never when the operator taps
  // the Notes tab (PUSH), where landing on the folders home is intended. Runs
  // at most once per mount.
  const restoredRef = useRef(false)
  useEffect(() => {
    if (restoredRef.current) return
    if (listOpen || selectedFolder || selectedPath) { restoredRef.current = true; return }
    if (navigationType === "PUSH") { restoredRef.current = true; return }
    if (!notesQuery.data) return
    restoredRef.current = true
    const last = loadLastNotesLocation()
    if (!last) return
    const notes = notesQuery.data.notes
    const noteStillExists = last.notePath ? notes.some((n) => n.path === last.notePath) : true
    const folderStillExists = last.folder
      ? notesQuery.data.folders.some((f) => f.path === last.folder)
      : true
    if (!noteStillExists && !folderStillExists) return
    go({
      folder: folderStillExists ? last.folder : null,
      notePath: noteStillExists ? last.notePath : null,
      listOpen: true,
    }, { replace: true })
  }, [go, listOpen, navigationType, notesQuery.data, selectedFolder, selectedPath])

  // Desktop keeps a note open at all times: auto-select the newest visible note
  // when none is chosen. Mobile leaves the list showing until the operator taps.
  useEffect(() => {
    if (stacked || selectedPath || visibleNotes.length === 0) return
    go({ folder: selectedFolder, notePath: visibleNotes[0].path, listOpen: true }, { replace: true })
  }, [go, selectedFolder, selectedPath, stacked, visibleNotes])

  function selectFolder(folder: string | null) {
    go({ folder, notePath: null, listOpen: true })
  }

  function selectNote(path: string) {
    go({ folder: selectedFolder, notePath: path, listOpen: true })
  }

  function returnToList() {
    go({ folder: selectedFolder, notePath: null, listOpen: true })
  }

  function returnToFolders() {
    go({ folder: null, notePath: null, listOpen: false })
  }

  async function createNewNote() {
    const { note } = await createNote.mutateAsync({
      title: "New Note",
      body: "",
      ...(selectedFolder !== null ? { folder: selectedFolder } : {}),
    })
    go({ folder: selectedFolder, notePath: note.path, listOpen: true })
  }

  function acceptSavedNote(note: NoteDocument) {
    queryClient.setQueryData(queryKeys.notes.document(note.path), { note })
    queryClient.setQueriesData<{ notes: NoteSummary[]; folders: unknown[] }>(
      { queryKey: queryKeys.notes.all },
      (existing) => existing
        ? {
            ...existing,
            notes: existing.notes.map((item) => item.path === note.path ? { ...item, ...note } : item),
          }
        : existing,
    )
  }

  const folderTitle = selectedFolder === null
    ? "All Notes"
    : (notesQuery.data?.folders.find((f) => f.path === selectedFolder)?.name || selectedFolder || "Notes")

  const editor = documentQuery.data?.note ? (
    <NoteEditor
      key={documentQuery.data.note.path}
      note={documentQuery.data.note}
      isDark={isDark}
      onBack={stacked ? returnToList : undefined}
      backLabel={folderTitle}
      onShowList={showList}
      onSaved={acceptSavedNote}
    />
  ) : (
    <EditorState loading={documentQuery.isPending && !!selectedPath} error={documentQuery.isError} onShowList={showList} />
  )

  const phone = () => {
    if (!listOpen) {
      return <FolderHome folders={notesQuery.data?.folders ?? []} total={notesQuery.data?.notes.length ?? 0} selectedFolder={selectedFolder} listOpen={listOpen} onSelect={selectFolder} />
    }
    if (selectedPath) return editor
    return (
      <NoteList
        title={folderTitle}
        notes={visibleNotes}
        selectedPath={selectedPath}
        query={query}
        loading={notesQuery.isPending}
        error={notesQuery.isError}
        onQueryChange={setQuery}
        onSelect={selectNote}
        onCreate={() => { void createNewNote() }}
        onBack={returnToFolders}
      />
    )
  }
  // An open note's title is a field, so with no list beside it the page is named out of sight.
  const openTitle = documentQuery.data?.note.title || "Note"

  return (
    <PageLayout>
      <div data-notes-page={stacked ? "stacked" : "editor"} className="h-full min-w-0 overflow-hidden bg-[var(--bg)]">
        {stacked ? (
          <>
            {selectedPath && <h1 className="sr-only">{openTitle}</h1>}
            {phone()}
          </>
        ) : (
          <>
            <h1 className="sr-only">{selectedPath ? openTitle : "Notes"}</h1>
            {editor}
          </>
        )}
      </div>
    </PageLayout>
  )
}

function EditorState({ loading, error, onShowList }: { loading: boolean; error: boolean; onShowList?: () => void }) {
  return (
    <section className="flex h-full min-w-0 items-center justify-center bg-[var(--bg)] px-8 text-center">
      <div className="flex max-w-xs flex-col items-center gap-3 text-[var(--text-secondary)]">
        <span className="flex size-12 items-center justify-center rounded-full bg-[var(--fill-tertiary)]">
          <FileText size={22} aria-hidden />
        </span>
        <p className="text-pretty text-[length:var(--text-footnote)]">
          {loading ? "Opening note…" : error ? "This note could not be opened." : "Choose a note to begin writing."}
        </p>
        {onShowList && (
          <Button variant="secondary" onClick={onShowList}>
            <PanelLeft size={17} aria-hidden />
            Show the note list
          </Button>
        )}
      </div>
    </section>
  )
}

export default NotePage
