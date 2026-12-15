import { useEffect, useRef } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Loader2, TriangleAlert } from "@/components/ui/icon"
import { getCalendar, type CalendarSettingsWire, type ScheduleWire } from "@/lib/calendar-api"
import type { CalendarConfigWire } from "@/lib/calendar-config-api"
import { TODO_QUERY_FRESHNESS } from "@/lib/query-keys"
import { CALENDAR_KEY, refreshCalendar, useCalendarSettings, useToday } from "@/routes/calendar/use-calendar"
import { ConfigSaveStatus } from "../../config-save-status"
import { ConfigEditor } from "./config-editor"
import { FileChanged } from "./file-changes"
import { Notifications, PlanningRules, Scheduler } from "./plan-form"
import { RunLimits, type InstanceLimits } from "./run-limits"
import { usePlanConfig, withChange, type PlanForm } from "./use-plan-config"
import { WorkingTime } from "./working-time"

/** The named schedules come with the calendar itself; one day of it is enough. */
function useSchedules() {
  const { today } = useToday()
  return useQuery({
    queryKey: [...CALENDAR_KEY, null, "schedules"],
    queryFn: async () => (await getCalendar({ from: today, to: today })).schedules,
    ...TODO_QUERY_FRESHNESS,
  })
}

/** Why the form cannot be used just now, and the way to where it can be put right. */
function Locked({ problems, onShow }: { problems: boolean; onShow: () => void }) {
  return (
    <div
      role={problems ? "alert" : "status"}
      className={`mb-[var(--space-6)] flex flex-wrap items-center gap-[var(--space-2)] rounded-[var(--radius-lg)] p-[var(--space-3)] text-[length:var(--text-footnote)] ${
        problems ? "bg-danger-soft text-[var(--danger-soft-foreground)]" : "bg-warning-soft text-[var(--warning-soft-foreground)]"}`}
    >
      <TriangleAlert size={16} className="shrink-0" aria-hidden />
      <span className="min-w-0 flex-1 basis-56">
        {problems
          ? "The config file has a problem, so scheduler runs are on hold and the settings below can't be changed here. Your calendar still works, on the last good settings."
          : "You are editing the config file. Save or discard that first to change settings here."}
      </span>
      <Button size="sm" variant="secondary" onClick={onShow}>Go to the file</Button>
    </div>
  )
}

function StaleNotice({ form, text }: { form: PlanForm; text: string }) {
  if (!form.stale) return null
  const { set, before } = form.stale
  return (
    <div className="mb-[var(--space-6)]">
      <FileChanged
        before={before}
        after={text}
        actions={
          <>
            <Button size="sm" variant="secondary" onClick={form.dropStale}>Leave it</Button>
            <Button size="sm" onClick={() => form.change(set)}>Save my change too</Button>
          </>
        }
      >
        The config file was changed somewhere else, so your last change was not saved. The settings here now show the newer file. This is what changed in it:
      </FileChanged>
    </div>
  )
}

interface Loaded {
  settings: CalendarSettingsWire & { configPath?: string }
  schedules: ScheduleWire[]
  config: CalendarConfigWire
  plan: ReturnType<typeof usePlanConfig>
}

export interface PlanSettingsProps {
  /** The instance's limits and how to change them. Left out for a member, whose limits are the operator's. */
  limits?: InstanceLimits
  /** True on a board member's own page. */
  member?: boolean
}

function Sections({ settings, schedules, config, plan, limits, member = false }: Loaded & PlanSettingsProps) {
  const { form, editor } = plan
  const file = useRef<HTMLTextAreaElement>(null)
  const problems = config.issues.length > 0
  const locked = problems || editor.dirty
  const rows = { settings: withChange(config.settings, form.pending), locked, onChange: form.change }
  const showFile = () => {
    file.current?.scrollIntoView({ block: "center" })
    file.current?.focus({ preventScroll: true })
  }
  return (
    <>
      {locked && <Locked problems={problems} onShow={showFile} />}
      <StaleNotice form={form} text={config.text} />
      <WorkingTime settings={settings} schedules={schedules} zoneRow={!member} />
      <PlanningRules {...rows} />
      <Notifications {...rows} operator={!member} />
      <Scheduler {...rows} allowed={config.allowed} />
      <RunLimits caps={config.caps} limits={limits} />
      <p className="mb-[var(--space-4)] px-[var(--space-2)] text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
        A change made above keeps the file&apos;s comments and rules. It may tidy the spacing of settings you laid out by hand.
      </p>
      <ConfigEditor data={config} path={member ? undefined : settings.configPath} editor={editor} textRef={file} />
      <ConfigSaveStatus state={plan.saveState} />
    </>
  )
}

/**
 * Settings → Calendar, the planning half: working time, how work is placed, notifications, the scheduler and its
 * limits, and the config file they are kept in (FR-051). The operator's page and a member's own are the same parts.
 */
export function PlanSettings({ refreshKey, ...props }: PlanSettingsProps & {
  /** Changes when the gateway config has been written: the limits and what is allowed come from it. */
  refreshKey?: unknown
}) {
  const qc = useQueryClient()
  const settings = useCalendarSettings(undefined)
  const schedules = useSchedules()
  const plan = usePlanConfig()
  const first = useRef(true)
  useEffect(() => {
    if (first.current) first.current = false
    else void refreshCalendar(qc)
  }, [qc, refreshKey])
  const failed = settings.error ?? schedules.error ?? plan.query.error
  if (settings.data && schedules.data && plan.query.data) {
    return <Sections settings={settings.data} schedules={schedules.data} config={plan.query.data} plan={plan} {...props} />
  }
  if (!failed) {
    return (
      <p className="mb-[var(--space-6)] flex items-center gap-[var(--space-2)] text-[length:var(--text-footnote)] text-[var(--text-tertiary)]">
        <Loader2 size={16} className="animate-spin" aria-hidden /> Loading planning settings…
      </p>
    )
  }
  return (
    <div role="alert" className="mb-[var(--space-6)] flex flex-col items-start gap-[var(--space-2)] text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]">
      Planning settings could not be read: {failed.message}
      <Button variant="secondary" onClick={() => void refreshCalendar(qc)}>Try again</Button>
    </div>
  )
}
