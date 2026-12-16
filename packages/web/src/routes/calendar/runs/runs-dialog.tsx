import { useState } from "react"
import { Button } from "@/components/ui/button"
import { ChevronLeft } from "@/components/ui/icon"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { CalendarDialog } from "../editors/calendar-dialog"
import { RecentChanges } from "./recent-changes"
import { RunDetail } from "./run-detail"
import { undoableRun } from "./run-text"
import { RunsList } from "./runs-list"
import { UndoRun } from "./undo-run"
import { useRuns } from "./use-runs"

type Tab = "runs" | "changes"
export type RunsView = { at: Tab } | { at: "run" | "undo"; runId: string }

const TITLE: Record<RunsView["at"], string> = { runs: "Calendar history", changes: "Calendar history", run: "Scheduler run", undo: "Undo run" }

const isTab = (view: RunsView): view is { at: Tab } => view.at === "runs" || view.at === "changes"

interface DialogProps {
  owner: string | undefined
  /** The calendar's own zone. */
  timeZone: string
  sheet: boolean
  start: RunsView
  onClose: () => void
}

/** The runs, and beside them what anybody but the calendar's owner changed on it. */
function History({ tab, onTab, runs, changes }: { tab: Tab; onTab: (tab: Tab) => void; runs: React.ReactNode; changes: React.ReactNode }) {
  return (
    <Tabs value={tab} onValueChange={(next) => onTab(next as Tab)}>
      <TabsList aria-label="Calendar history">
        <TabsTrigger value="runs" className="max-[700px]:min-h-11">Scheduler runs</TabsTrigger>
        <TabsTrigger value="changes" className="max-[700px]:min-h-11">Recent changes</TabsTrigger>
      </TabsList>
      <TabsContent value="runs" className="!px-0">{tab === "runs" && runs}</TabsContent>
      <TabsContent value="changes" className="!px-0">{tab === "changes" && changes}</TabsContent>
    </Tabs>
  )
}

/** What has happened on the calendar, a run of the scheduler and that run's undo: one dialog that steps between them (T063, FR-072). */
export function RunsDialog({ owner, timeZone, sheet, start, onClose }: DialogProps) {
  const [trail, setTrail] = useState<RunsView[]>([start])
  const runs = useRuns(owner)
  const view = trail[trail.length - 1]!
  const go = (next: RunsView) => setTrail([...trail, next])
  const openRun = (runId: string) => go({ at: "run", runId })
  return (
    <CalendarDialog title={TITLE[view.at]} sheet={sheet} onClose={onClose}>
      {trail.length > 1 && (
        <Button variant="ghost" size="sm" onClick={() => setTrail(trail.slice(0, -1))} className="-mt-2 self-start justify-self-start max-[700px]:!h-11">
          <ChevronLeft aria-hidden />
          Back
        </Button>
      )}
      <div className="min-w-0 sm:max-h-[min(65dvh,640px)] sm:overflow-y-auto">
        {isTab(view) && (
          <History
            tab={view.at}
            onTab={(at) => setTrail([...trail.slice(0, -1), { at }])}
            runs={<RunsList read={runs} onOpen={openRun} />}
            changes={<RecentChanges owner={owner} timeZone={timeZone} onOpenRun={openRun} />}
          />
        )}
        {view.at === "run" && (
          <RunDetail owner={owner} runId={view.runId} undoable={undoableRun(runs.data ?? []) === view.runId} onUndo={() => go({ at: "undo", runId: view.runId })} />
        )}
        {view.at === "undo" && <UndoRun owner={owner} runId={view.runId} onClose={onClose} />}
      </div>
    </CalendarDialog>
  )
}
