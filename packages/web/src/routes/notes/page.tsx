import { tabLayoutMinWidth } from "@/lib/tab-layout-width"
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react"
import { FileText } from "@/components/ui/icon"
import { useLocation, useNavigate, useNavigationType } from "react-router-dom"
import { useQueryClient } from "@tanstack/react-query"
import { PageLayout } from "@/components/page-layout"
import { useInTab } from "@/components/shell/in-tab"
import { useTheme } from "@/routes/providers"
import { queryKeys } from "@/lib/query-keys"
import { NoteSidebar } from "./note-sidebar"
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

/** The narrowest box the three columns fit in: folders (212px), list (320px) and an editor of at least 368px. */
const NOTES_COLUMNS_MIN_WIDTH = 900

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

/** The box's own width, followed as it changes; null until measured. */
function useBoxWidth(box: RefObject<HTMLElement | null>, enabled: boolean): number | null {
  const [width, setWidth] = useState<number | null>(null)
  useLayoutEffect(() => {
    const node = box.current
    if (!enabled || !node) return
    const measure = () => setWidth(node.getBoundingClientRect().width)
    measure()
    if (typeof ResizeObserver === "undefined") return
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [box, enabled])
  return width
}

/**
 * Whether Notes stacks folders, list and editor one at a time instead of showing three columns. On a page of
 * its own that follows the window; drawn as a tab it follows the pane it is in, which can be far narrower than
 * the window (plan D11: every kind is usable at 360px).
 */
function useStackedNotesLayout(box: RefObject<HTMLElement | null>): boolean {
  const inTab = useInTab()
  const narrowWindow = useNarrowWindow()
  const width = useBoxWidth(box, inTab)
  if (inTab && width !== null) return width < NOTES_COLUMNS_MIN_WIDTH
  return narrowWindow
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
  const box = useRef<HTMLDivElement | null>(null)
  const mobile = useStackedNotesLayout(box)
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

  const visibleNotes = useMemo(() => {
    const notes = notesQuery.data?.notes ?? []
    return notes
      .filter((note) => selectedFolder === null || note.folder === selectedFolder)
      .toSorted((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
  }, [notesQuery.data?.notes, selectedFolder])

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
    if (mobile || selectedPath || visibleNotes.length === 0) return
    go({ folder: selectedFolder, notePath: visibleNotes[0].path, listOpen: true }, { replace: true })
  }, [go, mobile, selectedFolder, selectedPath, visibleNotes])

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

  const sidebar = (
    <NoteSidebar
      folders={notesQuery.data?.folders ?? []}
      total={notesQuery.data?.notes.length ?? 0}
      selectedFolder={selectedFolder}
      listOpen={listOpen}
      mobile={mobile}
      onSelect={selectFolder}
    />
  )

  const list = (
    <NoteList
      title={folderTitle}
      notes={visibleNotes}
      selectedPath={selectedPath}
      query={query}
      loading={notesQuery.isPending}
      error={notesQuery.isError}
      mobile={mobile}
      onQueryChange={setQuery}
      onSelect={selectNote}
      onCreate={() => { void createNewNote() }}
      onBack={mobile ? returnToFolders : undefined}
    />
  )

  const editor = documentQuery.data?.note ? (
    <NoteEditor
      key={documentQuery.data.note.path}
      note={documentQuery.data.note}
      isDark={isDark}
      onBack={mobile ? returnToList : undefined}
      backLabel={folderTitle}
      onSaved={acceptSavedNote}
    />
  ) : (
    <EditorState loading={documentQuery.isPending && !!selectedPath} error={documentQuery.isError} />
  )

  return (
    <PageLayout>
      <div ref={box} data-notes-box="" className="h-full min-w-0">
        {mobile ? (
          <div className="h-full overflow-hidden bg-[var(--bg)]">
            {/* An open note's title is a field, so here, with no list beside it, the page is named out of sight. */}
            {selectedPath && <h1 className="sr-only">{documentQuery.data?.note.title || "Note"}</h1>}
            {!listOpen ? sidebar : selectedPath ? editor : list}
          </div>
        ) : (
          <div data-notes-columns="" className="grid h-full min-w-0 grid-cols-[212px_320px_minmax(0,1fr)] overflow-hidden">
            {sidebar}
            {list}
            {editor}
          </div>
        )}
      </div>
    </PageLayout>
  )
}

function EditorState({ loading, error }: { loading: boolean; error: boolean }) {
  return (
    <section className="flex h-full min-w-0 items-center justify-center bg-[var(--bg)] px-8 text-center">
      <div className="flex max-w-xs flex-col items-center gap-3 text-[var(--text-secondary)]">
        <span className="flex size-12 items-center justify-center rounded-full bg-[var(--fill-tertiary)]">
          <FileText size={22} aria-hidden />
        </span>
        <p className="text-pretty text-[length:var(--text-footnote)]">
          {loading ? "Opening note…" : error ? "This note could not be opened." : "Choose a note to begin writing."}
        </p>
      </div>
    </section>
  )
}

export default NotePage
