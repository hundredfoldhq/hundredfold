import { useState } from "react"
import { Button } from "@/components/ui/button"
import { ChevronLeft } from "@/components/ui/icon"
import { CalendarDialog } from "../editors/calendar-dialog"
import { RunDetail } from "./run-detail"
import { undoableRun } from "./run-text"
import { RunsList } from "./runs-list"
import { UndoRun } from "./undo-run"
import { useRuns } from "./use-runs"

export type RunsView = { at: "list" } | { at: "run" | "undo"; runId: string }

const TITLE: Record<RunsView["at"], string> = { list: "Scheduler runs", run: "Scheduler run", undo: "Undo this run?" }

/** The scheduler's history, a run of it and that run's undo: one dialog that steps between them (T063). */
export function RunsDialog({ owner, sheet, start, onClose }: { owner: string | undefined; sheet: boolean; start: RunsView; onClose: () => void }) {
  const [trail, setTrail] = useState<RunsView[]>([start])
  const runs = useRuns(owner)
  const view = trail[trail.length - 1]!
  const go = (next: RunsView) => setTrail([...trail, next])
  return (
    <CalendarDialog title={TITLE[view.at]} sheet={sheet} onClose={onClose}>
      {trail.length > 1 && (
        <Button variant="ghost" size="sm" onClick={() => setTrail(trail.slice(0, -1))} className="-mt-2 self-start justify-self-start max-[700px]:!h-11">
          <ChevronLeft aria-hidden />
          Back
        </Button>
      )}
      <div className="min-w-0 sm:max-h-[min(65dvh,640px)] sm:overflow-y-auto">
        {view.at === "list" && <RunsList read={runs} onOpen={(runId) => go({ at: "run", runId })} />}
        {view.at === "run" && (
          <RunDetail owner={owner} runId={view.runId} undoable={undoableRun(runs.data ?? []) === view.runId} onUndo={() => go({ at: "undo", runId: view.runId })} />
        )}
        {view.at === "undo" && <UndoRun owner={owner} runId={view.runId} onClose={onClose} />}
      </div>
    </CalendarDialog>
  )
}
