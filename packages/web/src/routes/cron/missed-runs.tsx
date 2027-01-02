import { useState } from "react"
import { Input } from "@/components/ui/input"
import { OverviewRow, SaveError, SwitchRow } from "./overview-row"
import { useJobSetting } from "./use-job-setting"
import type { CronJobWire } from "./shared"

const DEFAULT_MAX_AGE_DAYS = 31
const AGE_LABEL = "Skip missed times older than this many days"
const BACKLOG_NOTE = "A long gap means many runs: a job that runs every minute can queue 1,440 for each day missed."

/** How old a missed time may be and still be run. Saved on leaving the field or pressing Enter; emptied, it is the default. */
function MaxAgeRow({ id, saved, onSaved }: { id: string; saved: number | undefined; onSaved: () => (() => void) }) {
  const save = useJobSetting<number | null>(id, "missedMaxAgeDays")
  const [draft, setDraft] = useState<string | null>(null)
  const commit = () => {
    if (draft === null) return
    const value = draft.trim() === "" ? null : Number(draft)
    setDraft(null)
    if ((value ?? undefined) !== saved) save.mutate(value, { onSuccess: onSaved() })
  }
  return (
    <OverviewRow label="">
      <span aria-hidden>Skip times older than</span>
      <Input
        type="number"
        inputMode="numeric"
        min={1}
        max={366}
        aria-label={AGE_LABEL}
        className="!w-20 flex-none"
        placeholder={String(DEFAULT_MAX_AGE_DAYS)}
        value={draft ?? saved ?? ""}
        onChange={(e) => setDraft(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") commit()
        }}
      />
      <span aria-hidden>days</span>
      <SaveError error={save.error} />
    </OverviewRow>
  )
}

/** The Overview rows that say what happens to a scheduled time the job missed. `onSaved` is asked for as a save is made, and
 *  what it gives back is run if the save goes through. */
export function MissedRunRows({ id, job, onSaved }: { id: string; job: CronJobWire; onSaved: () => (() => void) }) {
  // "Run late if a scheduled time is missed": off unless the job says `runIfMissed: true`.
  const runIfMissed = useJobSetting(id, "runIfMissed")
  const runEvery = useJobSetting(id, "runEveryMissed")
  return (
    <>
      <SwitchRow
        label="Missed runs"
        text="Run late if a scheduled time is missed"
        testId="cron-run-if-missed-text"
        checked={job.runIfMissed === true}
        onChange={(value) => runIfMissed.mutate(value, { onSuccess: onSaved() })}
        error={runIfMissed.error}
      />
      {job.runIfMissed === true && (
        <>
          <SwitchRow
            label=""
            text="Run every missed time, one at a time"
            testId="cron-run-every-missed-text"
            note={job.runEveryMissed === true ? BACKLOG_NOTE : undefined}
            checked={job.runEveryMissed === true}
            onChange={(value) => runEvery.mutate(value, { onSuccess: onSaved() })}
            error={runEvery.error}
          />
          <MaxAgeRow id={id} saved={typeof job.missedMaxAgeDays === "number" ? job.missedMaxAgeDays : undefined} onSaved={onSaved} />
        </>
      )}
    </>
  )
}
