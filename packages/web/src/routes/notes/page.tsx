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
import type { NoteDocument, NoteFolder, NoteSummary } from "./types"
import { notesIn } from "./visible-notes"
import { useHeaderHasBack, usePhoneScreen } from "@/components/phone-stack/phone-screen"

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

/** The stored last location, less whatever of it no longer exists; null when nothing of it does. */
function restorableLocation({ notes, folders }: { notes: NoteSummary[]; folders: NoteFolder[] }): NotesLocation | null {
  const last = loadLastNotesLocation()
  if (!last) return null
  const noteStillExists = last.notePath ? notes.some((n) => n.path === last.notePath) : true
  const folderStillExists = last.folder ? folders.some((f) => f.path === last.folder) : true
  if (!noteStillExists && !folderStillExists) return null
  return {
    folder: folderStillExists ? last.folder : null,
    notePath: noteStillExists ? last.notePath : null,
    listOpen: true,
  }
}

export function NotePage() {
  const { stacked, showList } = useNotesShell()
  // A screen of the phone's stack: its address is what it shows, and its header goes back.
  const screen = usePhoneScreen()
  const headerBack = useHeaderHasBack()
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

  // A real page load or back-forward (POP) to bare /notes reopens what was last open. A menu press, which pushes or
  // replaces the entry, is meant to land on the folders home, so it does not.
  // Never in the phone's stack: a covered or cold-started screen gets a POP, and the list under a note must stay the list.
  const restorePending = useRef(!screen && navigationType === "POP" && !listOpen)

  // Persist the current location so a later fresh visit can restore it. Bare /notes waits for the restore to have
  // read the memory, since persisting it forgets what was there.
  useEffect(() => {
    if (restorePending.current && !location.listOpen) return
    persistLastNotesLocation(location)
  }, [location])

  // Restore, then keep a note open: desktop auto-selects the newest visible note when none is chosen, mobile leaves the
  // list showing until the operator taps. One effect, so the auto-select cannot overtake the restore.
  useEffect(() => {
    if (restorePending.current && !listOpen) {
      if (!notesQuery.data) return
      const last = restorableLocation(notesQuery.data)
      if (last) {
        go(last, { replace: true })
        return
      }
    }
    restorePending.current = false
    if (stacked || selectedPath || visibleNotes.length === 0) return
    go({ folder: selectedFolder, notePath: visibleNotes[0].path, listOpen: true }, { replace: true })
  }, [go, listOpen, notesQuery.data, selectedFolder, selectedPath, stacked, visibleNotes])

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
    // A refusal is shown from `createNote.error`, so there is nothing to do with it here.
    const created = await createNote.mutateAsync({
      title: "New Note",
      body: "",
      ...(selectedFolder !== null ? { folder: selectedFolder } : {}),
    }).catch(() => null)
    if (created) go({ folder: selectedFolder, notePath: created.note.path, listOpen: true })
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
      onBack={stacked && !headerBack ? returnToList : undefined}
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
        createError={createNote.error}
        onBack={headerBack ? undefined : returnToFolders}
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
