import { useEffect, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { archiveDoneSessions, type ArchiveDoneSessionsResult } from "@/lib/archive-done-api"
import { raiseNotice } from "@/lib/notices"
import { queryKeys } from "@/lib/query-keys"
import { archiveDoneQuestion, archiveDoneNotice, archiveDoneWork } from "./archive-done-copy"

/* The confirm step of the "Archive Done Sessions" command. It asks the gateway for a dry run first, so the number it states is what
 * the real call will do (a session that went busy meanwhile is counted again by the real call, which answers
 * what it did and is the number the notice carries). Loaded on first use: the board sits close to its size budget. */

type Phase =
  | { kind: "counting" }
  | { kind: "ready"; counts: ArchiveDoneSessionsResult }
  | { kind: "failed"; message: string }
  | { kind: "archiving"; counts: ArchiveDoneSessionsResult }

const messageOf = (err: unknown) => (err instanceof Error ? err.message : "The request failed")

/** The dry run, then the real call: what the dialog shows and what Confirm does. */
function useArchiveDone(department: string | undefined, onDone: () => void) {
  const qc = useQueryClient()
  const [phase, setPhase] = useState<Phase>({ kind: "counting" })
  useEffect(() => {
    let live = true
    archiveDoneSessions({ ...(department ? { department } : {}), dryRun: true }).then(
      (counts) => { if (live) setPhase({ kind: "ready", counts }) },
      (err) => { if (live) setPhase({ kind: "failed", message: messageOf(err) }) },
    )
    return () => { live = false }
  }, [department])

  const confirm = (counts: ArchiveDoneSessionsResult) => {
    setPhase({ kind: "archiving", counts })
    archiveDoneSessions(department ? { department } : {}).then(
      (done) => {
        raiseNotice({ level: "success", title: archiveDoneNotice(done) })
        void qc.invalidateQueries({ queryKey: queryKeys.sessions.all })
        onDone()
      },
      (err) => setPhase({ kind: "failed", message: messageOf(err) }),
    )
  }
  return { phase, confirm }
}

export function ArchiveDoneDialog({ department, onClose }: { department?: string; onClose: () => void }) {
  const { phase, confirm } = useArchiveDone(department, onClose)
  const counts = phase.kind === "ready" || phase.kind === "archiving" ? phase.counts : null
  const nothing = counts !== null && archiveDoneWork(counts) === 0
  return (
    <Dialog open onOpenChange={(next) => { if (!next) onClose() }}>
      <DialogContent className="max-w-[420px] border-0" overlayClassName="bg-[var(--scrim)]" showCloseButton={false} role="alertdialog" dismissable={false} data-testid="archive-done-dialog">
        <DialogTitle>Archive sessions of done Todos?</DialogTitle>
        <DialogDescription data-testid="archive-done-message">
          {phase.kind === "counting" && "Counting the sessions…"}
          {phase.kind === "failed" && phase.message}
          {counts && archiveDoneQuestion(counts)}
        </DialogDescription>
        <p className="mt-2 text-[length:var(--text-footnote)] text-[var(--text-tertiary)]" data-testid="archive-done-scope">
          Covers every done Todo of this board, whatever filters are on. Open and cancelled Todos keep their sessions.
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={onClose} data-testid="archive-done-cancel">Cancel</Button>
          <Button
            size="sm"
            autoFocus
            disabled={phase.kind !== "ready" || nothing}
            onClick={() => phase.kind === "ready" && confirm(phase.counts)}
            data-testid="archive-done-confirm"
          >
            Archive
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  )
}
