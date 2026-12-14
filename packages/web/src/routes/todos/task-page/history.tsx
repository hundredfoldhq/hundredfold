import { useMemo } from "react"
import type { Employee, WorkItemDetailWire } from "@/lib/api"
import { useViewer, withCreatorActor } from "../attribution"
import { buildHistory, type HistoryEntry } from "./activity-feed"
import { LegacyBlockedNote } from "./legacy-note"
import { RunEntryLine } from "./runs"
import { WhisperLine } from "./whisper"

/* The Activity tab: the Todo's history, oldest first. Field changes read as
 * whisper lines, and each run is one plain line with its handoff. Comments have
 * their own tab, and this one carries no filter bar or second row of tabs. */

export function useHistory(detail: WorkItemDetailWire | undefined): HistoryEntry[] {
  const viewer = useViewer()
  return useMemo(
    () => (detail ? buildHistory(withCreatorActor(detail.events, detail.workItem.createdBy, viewer), detail.runs ?? []) : []),
    [detail, viewer],
  )
}

function HistoryLine({ entry, byName, isDark }: { entry: HistoryEntry; byName: Map<string, Employee>; isDark: boolean }) {
  if (entry.kind === "blocked-note") return <LegacyBlockedNote event={entry.event} note={entry.note} byName={byName} isDark={isDark} />
  if (entry.kind === "run") return <RunEntryLine run={entry.run} byName={byName} />
  return <WhisperLine event={entry.event} byName={byName} />
}

export function HistorySection({ entries, byName, isDark }: {
  entries: HistoryEntry[]
  byName: Map<string, Employee>
  isDark: boolean
}) {
  return (
    <div data-testid="task-activity" className="pt-2">
      {entries.length === 0 && <p className="py-2 text-[13px] text-[var(--text-tertiary)]">Nothing has happened here yet.</p>}
      {entries.map((entry) => (
        <HistoryLine key={historyKey(entry)} entry={entry} byName={byName} isDark={isDark} />
      ))}
    </div>
  )
}

function historyKey(entry: HistoryEntry): string {
  if (entry.kind === "run") return `run-${entry.run.id}`
  return `${entry.kind}-${entry.event.id}`
}
