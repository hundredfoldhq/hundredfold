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
  ToggleSwitch,
  type CronJobWire,
  type CronRunWire,
} from "./shared"
import { RunRow } from "./run-row"
import { useJobSwitch } from "./use-job-switch"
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

function OverviewRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex min-h-[48px] items-center gap-3 border-t border-[var(--separator)] px-4 py-2 first:border-t-0">
      <span className="w-24 flex-none text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{label}</span>
      <span className="flex min-w-0 items-center gap-2 text-[length:var(--text-footnote)] text-[var(--text-primary)]">
        {children}
      </span>
    </div>
  )
}

/** An Overview row for one of the job's yes-or-no settings, saying why when a save fails. */
function SwitchRow({ label, text, testId, checked, save, onChange = (value) => save.mutate(value) }: {
  label: string
  text: string
  testId: string
  checked: boolean
  save: ReturnType<typeof useJobSwitch>
  onChange?: (value: boolean) => void
}) {
  return (
    <OverviewRow label={label}>
      <ToggleSwitch checked={checked} onChange={onChange} label={text} />
      <span data-testid={testId}>{text}</span>
      {save.isError && (
        <InlineMessage level="error" size="caption" as="span">
          {save.error instanceof Error ? save.error.message : "Couldn't change it"}
        </InlineMessage>
      )}
    </OverviewRow>
  )
}

type SaveSwitch = (value: boolean, callbacks: { onSuccess?: () => void; onError?: (error: Error) => void }) => void

/** Why the last enable or disable was refused. It stays until the switch is pressed again, or until a save of the Todo
 *  switch that was pressed with it on screen goes through. */
function useToggleRefusal(saveEnabled: SaveSwitch, saveTodo: SaveSwitch) {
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
  const onKeepTodo = (keep: boolean) => {
    const shown = refusal
    saveTodo(keep, { onSuccess: () => setRefusal((latest) => (latest === shown ? null : latest)) })
  }
  return { refusal, refusalRef, onToggle, onKeepTodo }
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

  const toggle = useJobSwitch(id, "enabled")
  // "Keep a Todo for each run": on unless the job says `todo: false`, as every job always has.
  const keepTodo = useJobSwitch(id, "todo")
  // "Run late if a scheduled time is missed": off unless the job says `runIfMissed: true`.
  const runIfMissed = useJobSwitch(id, "runIfMissed")

  const { refusal, refusalRef, onToggle, onKeepTodo } = useToggleRefusal(toggle.mutate, keepTodo.mutate)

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
                      onChange={onKeepTodo}
                      save={keepTodo}
                    />
                  )}
                  <SwitchRow
                    label="Missed runs"
                    text="Run late if a scheduled time is missed"
                    testId="cron-run-if-missed-text"
                    checked={job.runIfMissed === true}
                    save={runIfMissed}
                  />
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
