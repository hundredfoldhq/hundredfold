import { lazy, Suspense, useState } from "react"
import { LoadBoundary, LoadingScrim } from "@/components/ui/lazy-overlay"
import { useRegisterCommands } from "@/lib/commands"

/* "Archive Done Sessions…": the command that opens the confirm dialog of the bulk archive. The board
 * registers it while it is on screen, so the palette lists it there and nowhere a person may not use it. The
 * dialog is a chunk of its own, fetched when the command first runs, so the board chunk does not carry it. */

const ArchiveDoneDialog = lazy(() => import("./archive-done-dialog").then((module) => ({ default: module.ArchiveDoneDialog })))

/** Where the command archives: one board's done Todos, or every board's when no department is named. */
export interface ArchiveDoneScope {
  department?: string
}

export function ArchiveDoneCommand({ scope }: { scope: ArchiveDoneScope }) {
  const [open, setOpen] = useState(false)
  useRegisterCommands({ "todo-archive-done": { run: () => setOpen(true) } })
  if (!open) return null
  return (
    <LoadBoundary what="The archive dialog" onFailed={() => setOpen(false)}>
      <Suspense fallback={<LoadingScrim testId="archive-done-loading" />}>
        <ArchiveDoneDialog department={scope.department} onClose={() => setOpen(false)} />
      </Suspense>
    </LoadBoundary>
  )
}
