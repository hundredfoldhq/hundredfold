// What the Notes screens ask of where they are drawn: the Notes tab and a note's own tab share it.
import { useCallback, useEffect, useMemo, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { NOTES_SECTION, sectionSidebarShowing, useShellSection } from "@/components/shell/shell-section"
import { queryKeys } from "@/lib/query-keys"
import { tabLayoutMinWidth } from "@/lib/tab-layout-width"
import { useTheme } from "@/routes/providers"
import type { NoteDocument, NoteSummary } from "./types"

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
 * Where the workspace has its sidebar, the sidebar holds the lists (notes-sidebar.tsx) and a note is drawn alone, in a
 * pane of any width. A phone has no sidebar (`stacked`), so there the Notes tab is the lists themselves.
 */
export function useNotesShell() {
  const shell = useShellSection()
  const narrowWindow = useNarrowWindow()
  const stacked = shell === null || narrowWindow
  // The way to the list while the sidebar is on another section, or folded.
  const showList = !stacked && !sectionSidebarShowing(shell, NOTES_SECTION, false) ? () => shell.pick(NOTES_SECTION) : undefined
  return { stacked, showList }
}

/**
 * A phone, held either way: fingers, on a screen whose short side is narrow. A tablet is not one, and neither is a
 * narrow window on a computer.
 */
export const isPhone = (): boolean =>
  window.matchMedia?.("(pointer: coarse)").matches === true && Math.min(window.screen.width, window.screen.height) < 600

export function useIsDark(): boolean {
  const { theme } = useTheme()
  return useMemo(() => {
    if (typeof document !== "undefined") {
      const attr = document.documentElement.getAttribute("data-theme")
      if (attr) return attr !== "light"
    }
    return theme !== "light"
  }, [theme])
}

/** Puts a saved agent's note into what is cached, so the lists and the tabs show its new title with the save. */
export function useAcceptSavedNote() {
  const queryClient = useQueryClient()
  return useCallback((note: NoteDocument) => {
    // A save does not say whether the file may be copied, which the reading did.
    queryClient.setQueryData<{ note: NoteDocument }>(queryKeys.notes.document(note.path), (read) => ({
      note: read?.note.copy ? { ...note, copy: true } : note,
    }))
    queryClient.setQueriesData<{ notes: NoteSummary[]; folders: unknown[] }>(
      { queryKey: queryKeys.notes.all },
      (existing) => existing
        ? { ...existing, notes: existing.notes.map((item) => item.path === note.path ? { ...item, ...note } : item) }
        : existing,
    )
  }, [queryClient])
}
