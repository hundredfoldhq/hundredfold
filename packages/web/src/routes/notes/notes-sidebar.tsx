import { useMemo } from "react"
import { useNavigate } from "react-router-dom"
import { Button } from "@/components/ui/button"
import { PenSquare } from "@/components/ui/icon"
import { dragRegionProps } from "@/components/shell/window-chrome/window-chrome"
import { tabPath } from "@/components/shell/tabs/registry"
import { useTabState } from "@/components/shell/tabs/tab-state"
import { routeTabFor } from "@/components/shell/tabs/route-location"
import { CreateError, useNewNote } from "./new-note"
import { NoteShelves } from "./note-shelves"
import { parseNotesLocation } from "./notes-route"

const NOTES_TAB_ID = routeTabFor({ pathname: "/notes", search: "" })!.tabId

/** The folder the Notes tab's address names, open or not. */
function useNotesTabFolder(): string | null {
  const state = useTabState(NOTES_TAB_ID)
  return useMemo(() => parseNotesLocation(tabPath(NOTES_TAB_ID, state) ?? "/notes").folder, [state])
}

/** The section's top row, as the other lists have one: on the desktop shell it moves the window. */
function SidebarTop({ onOverview, onNew }: { onOverview: () => void; onNew?: () => void }) {
  return (
    <header {...dragRegionProps()} data-window-top-row="" className="flex min-h-14 items-center gap-2 pb-2 pl-[calc(1rem+var(--window-controls-notch,0px))] pr-3 pt-3">
      <h2 {...dragRegionProps()} className="min-w-0 flex-1 text-[length:var(--text-headline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">
        <button type="button" title="Show every note" onClick={onOverview} className="focus-outline max-w-full truncate rounded-[var(--radius-sm)] outline-none hover:text-[var(--accent)]">
          Notes
        </button>
      </h2>
      {onNew && (
        <Button variant="ghost" size="icon" aria-label="New note" onClick={onNew} className="text-[var(--accent)]">
          <PenSquare size={19} aria-hidden />
        </Button>
      )}
    </header>
  )
}

/**
 * The Notes section's sidebar, on the same panel as the chat, consoles and calendar lists. Pressing the word Notes shows
 * the overview; picking a note opens it in its own tab.
 */
export default function NotesSidebar() {
  const navigate = useNavigate()
  const folder = useNotesTabFolder()
  const newNote = useNewNote()

  return (
    <aside aria-label="Notes" data-notes-sidebar="" className="flex h-full min-w-0 flex-col">
      <SidebarTop onOverview={() => { void navigate("/notes") }} onNew={newNote.offered ? newNote.make : undefined} />
      <CreateError error={newNote.error} className="px-4 pb-2" />
      {newNote.warning}
      <NoteShelves folder={folder} />
    </aside>
  )
}
