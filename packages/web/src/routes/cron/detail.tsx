import { useEffect, useMemo, useRef, useState } from "react"
import { useNavigate, useParams } from "react-router-dom"
import { useQuery } from "@tanstack/react-query"
import { api } from "@/lib/api"
import { useTriggerCronJob } from "@/hooks/use-cron"
import {
  agoLabel,
  describeCron,
  formatRunTime,
  nextCronDate,
} from "@/lib/cron-utils"
import { Button } from "@/components/ui/button"
import { PageLayout } from "@/components/page-layout"
import { PageScaffold } from "@/components/shell/page-scaffold"
import { CronJobHeader } from "./detail-header"
import { EmployeeAvatar } from "@/components/ui/employee-avatar"
import {
  actionLabel,
  displayNameOf,
  runTimestamp,
  type CronJobWire,
  type CronRunWire,
} from "./shared"
import { RunRow } from "./run-row"
import { useJobSetting } from "./use-job-setting"
import { OverviewRow, SwitchRow } from "./overview-row"
import { MissedRunRows } from "./missed-runs"
import { Banner } from "@/components/ui/banner"
import { InlineMessage } from "@/components/ui/inline-message"

/* design-cron §2.4 — a cron job opens as a document (the Skills idiom): back
 * link, large-title name, the schedule as a sentence, quiet mono metadata,
 * Run-now + the ToggleSwitch in the header, an Overview inset, and the full
 * run history (GET /api/cron/:id/runs) as a grouped-inset list. The read tier
 * deliberately scrubs prompt/env server-side, so the document shows everything
 * the gateway exposes — no more, no less. */

function DetailSkeleton() {
  return (
    <div aria-hidden data-testid="cron-detail-skeleton">
      <div className="h-8 w-[42%] rounded-[var(--radius-sm)] bg-[var(--fill-tertiary)] motion-safe:animate-[skeletonPulse_1.6s_var(--ease-smooth)_infinite]" />
      <div className="mt-3 h-4 w-[30%] rounded-full bg-[var(--fill-tertiary)] motion-safe:animate-[skeletonPulse_1.6s_var(--ease-smooth)_infinite]" style={{ animationDelay: "150ms" }} />
      <div className="mt-10 space-y-3">
        {["70%", "62%", "66%"].map((w, i) => (
          <div
            key={i}
            className="h-3 rounded-full bg-[var(--fill-tertiary)] motion-safe:animate-[skeletonPulse_1.6s_var(--ease-smooth)_infinite]"
            style={{ width: w, animationDelay: `${200 + i * 150}ms` }}
          />
        ))}
      </div>
    </div>
  )
}

type SaveSwitch = (value: boolean, callbacks: { onSuccess?: () => void; onError?: (error: Error) => void }) => void

/** Why the last enable or disable was refused. It stays until the switch is pressed again, or until a save of another of
 *  the job's settings that was made with it on screen goes through. */
function useToggleRefusal(saveEnabled: SaveSwitch) {
  // An object per refusal, so that a save takes away the one it was pressed under and no later one with the same words.
  const [refusal, setRefusal] = useState<{ why: string } | null>(null)
  // The switch stays in the title bar however far down the page is, so a refusal is brought into view.
  const refusalRef = useRef<HTMLParagraphElement>(null)
  useEffect(() => {
    if (refusal) refusalRef.current?.scrollIntoView?.({ block: "nearest" })
  }, [refusal])
  const onToggle = (enabled: boolean) => {
    setRefusal(null)
    saveEnabled(enabled, { onError: (error) => setRefusal({ why: error.message || "Couldn't change it" }) })
  }
  // Asked as another setting is saved: what it gives back takes away the refusal that was on screen at the press.
  const onSaved = () => {
    const shown = refusal
    return () => setRefusal((latest) => (latest === shown ? null : latest))
  }
  return { refusal, refusalRef, onToggle, onSaved }
}

export default function CronDetailPage() {
  const params = useParams<{ id: string }>()
  const id = params.id ? decodeURIComponent(params.id) : ""
  const navigate = useNavigate()
  const now = useMemo(() => new Date(), [])

  // The read tier has no single-job GET; the list query is the source of truth
  // and a deep link simply loads it.
  const jobsQuery = useQuery({
    queryKey: ["cron-jobs"],
    queryFn: api.getCronJobs,
    refetchInterval: 60_000,
  })
  const job = useMemo(
    () => ((jobsQuery.data ?? []) as unknown as CronJobWire[]).find((j) => j.id === id),
    [jobsQuery.data, id],
  )

  const runsQuery = useQuery({
    queryKey: ["cron-runs", id],
    queryFn: () => api.getCronRuns(id),
    enabled: !!id,
  })
  const runs = useMemo(() => (runsQuery.data ?? []) as unknown as CronRunWire[], [runsQuery.data])

  const org = useQuery({ queryKey: ["org"], queryFn: api.getOrg, staleTime: 60_000 })
  const byName = useMemo(() => new Map((org.data?.employees ?? []).map((e) => [e.name, e])), [org.data])

  const toggle = useJobSetting(id, "enabled")
  // "Keep a Todo for each run": on unless the job says `todo: false`, as every job always has.
  const keepTodo = useJobSetting(id, "todo")

  const { refusal, refusalRef, onToggle, onSaved } = useToggleRefusal(toggle.mutate)

  const { trigger, triggered } = useTriggerCronJob(id)

  const next = useMemo(
    () => (job?.enabled ? nextCronDate(job.schedule, job.timezone ?? undefined, now) : null),
    [job, now],
  )
  const lastTs = runTimestamp(job?.lastRun)

  const notFound = jobsQuery.isSuccess && !job

  return (
    <PageLayout>
      <PageScaffold
        contentWidth="840px"
        header={
          <CronJobHeader
            job={job}
            triggerPending={trigger.isPending}
            triggered={triggered}
            onRun={() => trigger.mutate()}
            onToggle={onToggle}
          />
        }
      >
        <div>
          {jobsQuery.isLoading ? (
            <DetailSkeleton />
          ) : notFound ? (
            <div className="px-2 py-12 text-center" data-testid="cron-not-found">
              <h2 className="text-[length:var(--text-title3)] font-bold tracking-[var(--tracking-tight)] text-[var(--text-primary)]">
                Job not found
              </h2>
              <p className="mt-2 text-[length:var(--text-subheadline)] text-[var(--text-tertiary)]">
                “{id}” isn't scheduled on this gateway.
              </p>
              <Button variant="link" className="mt-4" onClick={() => navigate("/cron")}>
                Back to Cron
              </Button>
            </div>
          ) : jobsQuery.isError ? (
            <Banner level="error">
              {jobsQuery.error instanceof Error ? jobsQuery.error.message : "Failed to load the job"}
            </Banner>
          ) : job ? (
            <>
              {refusal && (
                <InlineMessage ref={refusalRef} level="error" className="mt-4 scroll-mt-24 px-2">
                  {refusal.why}
                </InlineMessage>
              )}
              {trigger.isError && (
                <Banner level="error" className="mt-4">
                  {trigger.error instanceof Error ? trigger.error.message : "Couldn't trigger the job"}
                </Banner>
              )}

              {job.problem && (
                <Banner level="error" className="mt-4">
                  {job.problem}
                </Banner>
              )}

              <section className="mt-8">
                <div className="flex items-baseline gap-2 px-2 pb-2">
                  <h2 className="text-[length:var(--text-subheadline)] font-semibold text-[var(--text-primary)]">
                    Overview
                  </h2>
                </div>
                <div className="overflow-hidden rounded-[var(--radius-lg)] bg-surface-secondary">
                  <OverviewRow label="Target">
                    {job.action ? (
                      <span className="truncate">{actionLabel(job.action)}</span>
                    ) : job.employee ? (
                      <>
                        <EmployeeAvatar name={job.employee} size={20} fontSize={11} className="bg-[var(--fill-secondary)]" />
                        <span className="truncate">{displayNameOf(job.employee, byName)}</span>
                      </>
                    ) : (
                      <span className="text-[var(--text-tertiary)]">Unassigned</span>
                    )}
                    {job.engine && (
                      <span className="rounded-full bg-surface px-2 py-1 text-[length:var(--text-caption2)] leading-none text-[var(--text-secondary)]">
                        {job.engine}
                      </span>
                    )}
                  </OverviewRow>
                  <OverviewRow label="Schedule">
                    <span>{describeCron(job.schedule)}</span>
                    <code className="font-mono text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
                      {job.schedule}
                    </code>
                  </OverviewRow>
                  {job.timezone && <OverviewRow label="Timezone">{job.timezone}</OverviewRow>}
                  {job.enabled && next && (
                    <OverviewRow label="Next run">{formatRunTime(next.getTime(), now)}</OverviewRow>
                  )}
                  {!job.action && (
                    <SwitchRow
                      label="Todo"
                      text="Keep a Todo for each run"
                      testId="cron-keep-todo-text"
                      checked={job.todo !== false && !job.problem?.includes("todo must")}
                      onChange={(keep) => keepTodo.mutate(keep, { onSuccess: onSaved() })}
                      error={keepTodo.error}
                    />
                  )}
                  <MissedRunRows id={id} job={job} onSaved={onSaved} />
                  <OverviewRow label="Status">
                    <span className={job.enabled ? "text-[var(--success-soft-foreground)]" : "text-[var(--text-tertiary)]"}>
                      {job.enabled ? "Enabled" : "Disabled"}
                    </span>
                    {lastTs != null && (
                      <span className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
                        · last ran {agoLabel(lastTs, now)}
                      </span>
                    )}
                  </OverviewRow>
                </div>
              </section>

              <section className="mt-8">
                <div className="flex items-baseline gap-2 px-2 pb-2">
                  <h2 className="text-[length:var(--text-subheadline)] font-semibold text-[var(--text-primary)]">
                    Run history
                  </h2>
                  {runsQuery.isSuccess && runs.length > 0 && (
                    <span className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
                      {runs.length >= 50 ? "last 50" : `${runs.length} ${runs.length === 1 ? "run" : "runs"}`}
                    </span>
                  )}
                </div>
                {runsQuery.isLoading ? (
                  <div className="overflow-hidden rounded-[var(--radius-lg)] bg-surface-secondary" aria-hidden>
                    {[0, 1, 2].map((i) => (
                      <div key={i} className="flex min-h-[48px] items-center gap-3 border-t border-[var(--separator)] py-2 pl-4 pr-4 first:border-t-0">
                        <span className="size-6 flex-none rounded-full bg-[var(--fill-tertiary)] motion-safe:animate-[skeletonPulse_1.6s_var(--ease-smooth)_infinite]" style={{ animationDelay: `${i * 200}ms` }} />
                        <span className="h-3 w-[34%] rounded-full bg-[var(--fill-tertiary)] motion-safe:animate-[skeletonPulse_1.6s_var(--ease-smooth)_infinite]" style={{ animationDelay: `${i * 200}ms` }} />
                      </div>
                    ))}
                  </div>
                ) : runs.length === 0 ? (
                  <div className="rounded-[var(--radius-lg)] bg-surface-secondary" data-testid="cron-runs-empty">
                    <div className="px-5 py-8 text-center text-[length:var(--text-subheadline)] text-[var(--text-tertiary)]">
                      No runs yet.
                    </div>
                  </div>
                ) : (
                  <div className="overflow-hidden rounded-[var(--radius-lg)] bg-surface-secondary" data-testid="cron-runs">
                    {runs.map((run, i) => (
                      <RunRow key={`${runTimestamp(run) ?? "run"}-${i}`} run={run} now={now} timezone={job.timezone} />
                    ))}
                  </div>
                )}
              </section>
            </>
          ) : (
            <DetailSkeleton />
          )}
        </div>
      </PageScaffold>
    </PageLayout>
  )
}
