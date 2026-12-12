import { lazy, Suspense, useState } from "react"
import { Archive } from "@/components/ui/icon"
import { LoadBoundary, LoadingScrim } from "@/components/ui/lazy-overlay"
import { ARCHIVE_DONE_LABEL } from "./archive-done-copy"

/* "Archive all" in a Done group's header. The confirm dialog is a chunk of its own, fetched when the button is
 * hovered, focused or touched, so the board and list chunks do not carry it. */

const load = () => import("./archive-done-dialog")
const ArchiveDoneDialog = lazy(() => load().then((module) => ({ default: module.ArchiveDoneDialog })))
const preload = () => { void load().catch(() => {}) }

/** Where the button archives: one board's done Todos, or every board's when no department is named. */
export interface ArchiveDoneScope {
  department?: string
}

export function ArchiveDoneButton({ scope }: { scope: ArchiveDoneScope }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button
        type="button"
        data-testid="archive-done-button"
        title={ARCHIVE_DONE_LABEL}
        aria-label={ARCHIVE_DONE_LABEL}
        onClick={() => setOpen(true)}
        onPointerEnter={preload}
        onFocus={preload}
        onTouchStart={preload}
        className="focus-outline ml-auto flex min-h-8 flex-none items-center gap-1 rounded-[var(--radius-sm)] px-2 text-[12px] font-medium text-[var(--text-tertiary)] outline-none transition-colors hover:bg-[var(--fill-secondary)] hover:text-[var(--text-secondary)]"
      >
        <Archive size={13} aria-hidden />
        Archive all
      </button>
      {open && (
        <LoadBoundary what="The archive dialog" onFailed={() => setOpen(false)}>
          <Suspense fallback={<LoadingScrim testId="archive-done-loading" />}>
            <ArchiveDoneDialog department={scope.department} onClose={() => setOpen(false)} />
          </Suspense>
        </LoadBoundary>
      )}
    </>
  )
}
