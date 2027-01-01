import { useCallback, useEffect, useMemo, useState } from "react"
import { useNavigate } from "react-router-dom"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { api } from "@/lib/api"
import { agoLabel, describeCron, formatNextRun, nextCronDate } from "@/lib/cron-utils"
import { Button } from "@/components/ui/button"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { PageLayout } from "@/components/page-layout"
import { PageScaffold } from "@/components/shell/page-scaffold"
import { CronListHeader } from "./list-header"
import { EmployeeAvatar } from "@/components/ui/employee-avatar"
import { WeeklySchedule } from "@/components/crons/weekly-schedule"
import {
  displayNameOf,
  filterJobs,
  groupJobsByEmployee,
  RunGlyph,
  runOutcome,
  runTimestamp,
  ToggleSwitch,
  type CronFilter,
  type CronJobWire,
} from "./shared"
import { CronDeleteMenu } from "./delete-menu"
import { CronSeriesSection } from "./series-section"
import { ListSkeleton } from "./list-skeleton"
import { useCronViewParams, type CronLens } from "./use-cron-params"
import { Banner } from "@/components/ui/banner"
import { InlineMessage } from "@/components/ui/inline-message"

/* design-cron §2 — Cron joins the shared language: inline large-title header
 * with true counts, a Jobs/Week segmented lens (Todos idiom, zero chrome
 * moves), grouped-inset containers per employee with flat hoverable rows, and
 * a row that answers everything at a glance — last-run outcome glyph, human
 * schedule, quiet mono expression, next fire, and the one-tap ToggleSwitch.
 * A row opens the job as a document (/cron/:id — the Skills idiom). The old
 * "Pipelines" card grid was an exact informational duplicate of this list and
 * is merged into it. */

type Lens = CronLens

function useEmployeesByName() {
  const org = useQuery({ queryKey: ["org"], queryFn: api.getOrg, staleTime: 60_000 })
  return useMemo(
    () => new Map((org.data?.employees ?? []).map((e) => [e.name, e])),
    [org.data],
  )
}

/** The list's enable switches: each moves at once, and a refused one goes back and keeps the gateway's reason by job. */
function useListToggle() {
  const qc = useQueryClient()
  // By job, and not read off the mutation, which only remembers the last press.
  const [refusals, setRefusals] = useState<Record<string, string | undefined>>({})
  const setRefusal = (id: string, why?: string) => setRefusals((old) => ({ ...old, [id]: why }))
  const { mutate } = useMutation({
    mutationFn: ({ job, enabled }: { job: CronJobWire; enabled: boolean }) =>
      api.updateCronJob(job.id, { enabled }),
    onMutate: async ({ job, enabled }) => {
      setRefusal(job.id)
      await qc.cancelQueries({ queryKey: ["cron-jobs"] })
      const prev = qc.getQueryData(["cron-jobs"])
      qc.setQueryData(["cron-jobs"], (old: unknown) =>
        Array.isArray(old) ? old.map((j) => ((j as CronJobWire).id === job.id ? { ...j, enabled } : j)) : old,
      )
      return { prev }
    },
    onSuccess: (_d, { job }) => setRefusal(job.id),
    onError: (e, { job }, ctx) => {
      setRefusal(job.id, e instanceof Error ? e.message : "Couldn't change it")
      if (ctx?.prev !== undefined) qc.setQueryData(["cron-jobs"], ctx.prev)
    },
    onSettled: () => void qc.invalidateQueries({ queryKey: ["cron-jobs"] }),
  })
  const onToggle = useCallback((job: CronJobWire, enabled: boolean) => mutate({ job, enabled }), [mutate])
  return { onToggle, refusals }
}

export function CronRow({
  job,
  now,
  refusal,
  onToggle,
  onOpen,
}: {
  job: CronJobWire
  now: Date
  /** Why the gateway refused the last press of this row's switch. */
  refusal?: string
  onToggle: (job: CronJobWire, enabled: boolean) => void
  onOpen: (id: string) => void
}) {
  const outcome = runOutcome(job.lastRun)
  const lastTs = runTimestamp(job.lastRun)
  const ago = agoLabel(lastTs ?? undefined, now)
  const lastLabel =
    outcome === "error" ? `failed ${ago}` : ago ? `ran ${ago}` : "never ran"
  const next = useMemo(
    () => (job.enabled ? formatNextRun(nextCronDate(job.schedule, job.timezone ?? undefined, now), now) : ""),
    [job.enabled, job.schedule, job.timezone, now],
  )

  return (
    // The job opens from one button, its name and schedule; the switch and the actions menu sit beside it, so no
    // control nests in another.
    <div
      data-testid={`cron-row-${job.id}`}
      className="flex min-h-[52px] flex-wrap items-center gap-x-3 border-t border-[var(--separator)] pl-4 pr-3 transition-colors duration-150 ease-[var(--ease-smooth)] first:border-t-0 hover:bg-surface-tertiary has-[[data-cron-open]:focus-visible]:bg-surface-tertiary"
    >
      <RunGlyph outcome={outcome} />
      <button
        type="button"
        data-cron-open
        onClick={() => onOpen(job.id)}
        className="focus-outline flex min-h-[44px] min-w-0 flex-1 cursor-pointer items-center gap-3 self-stretch rounded-[var(--radius-sm)] py-2 text-left focus-visible:outline-offset-[-2px]"
      >
      {/* A switched-off job reads quieter by its ink, not by fading, so its text still clears AA; the switch says it is off. */}
      <span className="flex min-w-0 flex-1 flex-col gap-1">
        <span className={`truncate text-[length:var(--text-subheadline)] font-medium leading-[1.3] ${job.enabled ? "text-[var(--text-primary)]" : "text-[var(--text-tertiary)]"}`}>
          {job.name}
        </span>
        <span className="flex min-w-0 items-center gap-2 whitespace-nowrap text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
          <span className="truncate">{describeCron(job.schedule)}</span>
          <code className="flex-none font-mono text-[length:var(--text-caption1)] text-[var(--text-tertiary)] max-[500px]:hidden">
            {job.schedule}
          </code>
          <span className={`flex-none ${outcome === "error" ? "text-[var(--danger-soft-foreground)]" : "text-[var(--text-tertiary)]"}`}>
            · {lastLabel}
          </span>
        </span>
      </span>
      {next ? (
        <span
          className="flex-none text-[length:var(--text-caption1)] tabular-nums text-[var(--text-tertiary)] max-[640px]:hidden"
          data-testid={`cron-next-${job.id}`}
        >
          next {next}
        </span>
      ) : !job.enabled && (
        // A switched-off job says so in words beside its switch.
        <span className="flex-none text-[length:var(--text-caption1)] text-[var(--text-tertiary)] max-[640px]:hidden">Paused</span>
      )}
      </button>
      <ToggleSwitch
        checked={job.enabled}
        onChange={(v) => onToggle(job, v)}
        label={job.enabled ? `Disable ${job.name}` : `Enable ${job.name}`}
      />
      <CronDeleteMenu job={job} variant="row" />
      {refusal && (
        <InlineMessage level="error" size="caption" className="basis-full pb-2">{refusal}</InlineMessage>
      )}
    </div>
  )
}

export default function CronPage() {
  const navigate = useNavigate()
  const { lens, setLens, filter, setFilter } = useCronViewParams()
  // Re-render tick so "updated Xm ago" / next-run labels stay honest.
  const [now, setNow] = useState(() => new Date())
  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 30_000)
    return () => clearInterval(t)
  }, [])

  const jobsQuery = useQuery({
    queryKey: ["cron-jobs"],
    queryFn: api.getCronJobs,
    refetchInterval: 60_000,
  })
  const jobs = useMemo(() => (jobsQuery.data ?? []) as unknown as CronJobWire[], [jobsQuery.data])
  const byName = useEmployeesByName()

  const { onToggle, refusals } = useListToggle()
  const onOpen = useCallback((id: string) => navigate(`/cron/${encodeURIComponent(id)}`), [navigate])

  const enabledCount = useMemo(() => jobs.filter((j) => j.enabled).length, [jobs])
  const shown = useMemo(() => filterJobs(jobs, filter), [jobs, filter])
  const groups = useMemo(() => groupJobsByEmployee(shown), [shown])
  const updatedAgo = jobsQuery.dataUpdatedAt ? agoLabel(jobsQuery.dataUpdatedAt, now) : ""

  const filters: { id: CronFilter; label: string; count: number }[] = [
    { id: "all", label: "All", count: jobs.length },
    { id: "enabled", label: "Enabled", count: enabledCount },
    { id: "disabled", label: "Disabled", count: jobs.length - enabledCount },
  ]

  return (
    <PageLayout>
      <PageScaffold
        contentWidth="840px"
        header={
          <CronListHeader
            subtitle={
              jobsQuery.isSuccess
                ? `${jobs.length} ${jobs.length === 1 ? "job" : "jobs"} · ${enabledCount} enabled`
                : "Scheduled work your company runs on its own"
            }
            updatedAgo={updatedAgo}
            fetching={jobsQuery.isFetching}
            onRefresh={() => void jobsQuery.refetch()}
          />
        }
      >
        <Tabs value={lens} onValueChange={(value) => setLens(value as Lens)}>
          {/* The lens is the app's in-page tabs; only the panel below swaps. */}
          <div className="mb-4 flex max-md:justify-center">
            <TabsList aria-label="View">
              {([
                { id: "jobs", label: "Jobs", count: jobsQuery.isSuccess ? jobs.length : null },
                { id: "week", label: "Week", count: null },
              ] as { id: Lens; label: string; count: number | null }[]).map((it) => (
                <TabsTrigger key={it.id} value={it.id} data-testid={`cron-tab-${it.id}`}>
                  {it.label}
                  {it.count != null && it.count > 0 && (
                    <span className="ml-2 inline-grid h-5 min-w-5 place-items-center rounded-full bg-[var(--fill-secondary)] px-1 text-[length:var(--text-caption2)] font-semibold tabular-nums text-[var(--text-secondary)]">
                      {it.count}
                    </span>
                  )}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>

          <TabsContent value="week" className="motion-safe:animate-[lensFade_120ms_var(--ease-smooth)]">
            <WeeklySchedule crons={jobs} />
          </TabsContent>
          <TabsContent value="jobs" className="motion-safe:animate-[lensFade_120ms_var(--ease-smooth)]">
            {jobsQuery.isLoading ? (
              <>
                <ListSkeleton />
                <ListSkeleton />
              </>
            ) : jobsQuery.isError ? (
              <Banner level="error" action={<Button variant="link" size="sm" onClick={() => void jobsQuery.refetch()}> Retry </Button>}>
                {jobsQuery.error instanceof Error ? jobsQuery.error.message : "Failed to load cron jobs"}
            </Banner>
            ) : jobs.length === 0 ? (
              <div className="rounded-[var(--radius-xl)] bg-surface-secondary" data-testid="cron-empty">
                <div className="px-6 py-12 text-center">
                  <h3 className="text-[length:var(--text-title3)] font-bold tracking-[var(--tracking-tight)] text-[var(--text-primary)]">
                    No cron jobs yet
                  </h3>
                  <p className="mx-auto mt-2 max-w-[320px] text-[length:var(--text-subheadline)] leading-relaxed text-[var(--text-tertiary)]">
                    Schedule one in chat — recurring work lands here the moment it's saved.
                  </p>
                </div>
              </div>
            ) : (
              <>
                <div className="mb-4 flex gap-2" role="group" aria-label="Filter jobs">
                  {filters.map((f) => {
                    const active = filter === f.id
                    return (
                      <Button
                        key={f.id}
                        variant="ghost"
                        size="xs"
                        data-testid={`cron-filter-${f.id}`}
                        aria-pressed={active}
                        onClick={() => setFilter(f.id)}
                        className={`h-8 gap-1 px-3 max-md:min-h-[44px] md:h-8 ${
                          active
                            ? "font-semibold text-[var(--accent-soft-foreground)] [--button-bg:var(--accent-fill)] [--button-bg-hover:var(--accent-fill)]"
                            : "text-[var(--text-secondary)] [--button-bg:var(--fill-tertiary)] [--button-bg-hover:var(--fill-secondary)]"
                        }`}
                      >
                        {f.label}
                        <span className="text-[length:var(--text-caption2)] tabular-nums opacity-75">{f.count}</span>
                      </Button>
                    )
                  })}
                </div>

                {shown.length === 0 ? (
                  <div className="px-6 py-12 text-center" data-testid="cron-no-match">
                    <p className="text-[length:var(--text-subheadline)] text-[var(--text-tertiary)]">No jobs match.</p>
                    <Button variant="link" className="mt-2" onClick={() => setFilter("all")}>
                      Clear filter
                    </Button>
                  </div>
                ) : (
                  groups.map((group) => (
                    <section key={group.employee ?? "_unassigned"} className="mb-6">
                      <div className="flex items-center gap-2 px-2 pb-2">
                        {group.employee ? (
                          <EmployeeAvatar name={group.employee} size={20} fontSize={11} className="bg-[var(--fill-secondary)]" />
                        ) : (
                          <span className="grid size-5 flex-none place-items-center rounded-full bg-[var(--fill-tertiary)] text-[length:var(--text-caption2)] text-[var(--text-tertiary)]" aria-hidden>
                            —
                          </span>
                        )}
                        <h2 className="text-[length:var(--text-subheadline)] font-semibold text-[var(--text-primary)]">
                          {displayNameOf(group.employee, byName)}
                        </h2>
                        <span className="inline-grid h-5 min-w-5 place-items-center rounded-full bg-[var(--fill-secondary)] px-1 text-[length:var(--text-caption2)] font-medium tabular-nums text-[var(--text-secondary)]">
                          {group.jobs.length}
                        </span>
                      </div>
                      <div className="overflow-hidden rounded-[var(--radius-lg)] bg-surface-secondary">
                        {group.jobs.map((job) => (
                          <CronRow key={job.id} job={job} now={now} refusal={refusals[job.id]} onToggle={onToggle} onOpen={onOpen} />
                        ))}
                      </div>
                    </section>
                  ))
                )}
              </>
            )}
            <CronSeriesSection now={now} />
          </TabsContent>
        </Tabs>
      </PageScaffold>
    </PageLayout>
  )
}
