import { useLocation } from "react-router-dom"
import { PageLayout } from "@/components/page-layout"
import { Button } from "@/components/ui/button"
import { PenSquare } from "@/components/ui/icon"
import { CreateError, useNewNote } from "./new-note"
import { NoteShelves } from "./note-shelves"
import { useNotesShell } from "./note-shell"
import { NotesOverview } from "./notes-overview"
import { parseNotesLocation } from "./notes-route"
import { takeOnAt } from "./take-on/address"
import { KeptOutMenu, KeptOutRow } from "./take-on/kept-out-row"
import { TakeOnPage } from "./take-on/take-on-page"

/** The phone's Notes: the one list, with a floating New note where one is offered. */
function PhoneList({ folder }: { folder: string | null }) {
  const newNote = useNewNote()
  return (
    // Above the fade the shell lays over the top of a phone's pane: the list scrolls under its own search, not the bar.
    <section className="relative z-10 flex h-full min-w-0 flex-col overflow-hidden bg-[var(--bg)]">
      {/* The shell's bar names the screen; this is for a screen reader's headings. */}
      <h1 className="sr-only">Notes</h1>
      <KeptOutRow className="mx-3 mt-3" />
      <NoteShelves touch folder={folder} actions={<KeptOutMenu />} className="pt-3" />
      {newNote.offered && (
        <>
          {/* Beside the floating button, and clear of it. */}
          <CreateError error={newNote.error} className="pb-8 pl-5 pr-24 pt-2" />
          <Button size="icon-lg" aria-label="New note" onClick={newNote.make} className="absolute bottom-5 right-5 size-14 rounded-full shadow-[var(--shadow-overlay)]">
            <PenSquare size={24} aria-hidden />
          </Button>
          {newNote.warning}
        </>
      )}
    </section>
  )
}

/**
 * The Notes tab. Each note opens in a tab of its own (note-tab-view.tsx), so where the workspace has its sidebar this is
 * the overview of every note; on a phone, which has none, it is the list itself.
 */
export function NotePage() {
  const { stacked, showList } = useNotesShell()
  const { pathname } = useLocation()
  const { folder } = parseNotesLocation(pathname)
  const takeOn = takeOnAt(pathname)
  if (takeOn) return <PageLayout><div className="flex h-full min-w-0 flex-col overflow-hidden"><TakeOnPage open={takeOn.entry} /></div></PageLayout>

  return (
    <PageLayout>
      <div data-notes-page={stacked ? "stacked" : "overview"} className="flex h-full min-w-0 flex-col overflow-hidden bg-[var(--bg)]">
        {stacked ? <PhoneList folder={folder} /> : <NotesOverview onShowList={showList} />}
      </div>
    </PageLayout>
  )
}

export default NotePage
