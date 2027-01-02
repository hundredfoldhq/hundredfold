import { Link, useNavigate } from "react-router-dom"
import { Check, ChevronLeft, Play } from "@/components/ui/icon"
import { Button } from "@/components/ui/button"
import { useHeaderHasBack } from "@/components/phone-stack/phone-screen"
import { describeCron } from "@/lib/cron-utils"
import { LargeTitleHeader } from "@/components/shell/large-title-header"
import { ToggleSwitch, type CronJobWire } from "./shared"
import { CronDeleteMenu } from "./delete-menu"

function CronBackLink() {
  if (useHeaderHasBack()) return null
  return (
    <Link
      to="/cron"
      className="mb-4 inline-flex min-h-[44px] items-center md:min-h-0 gap-1 text-[length:var(--text-footnote)] font-medium text-[var(--text-tertiary)] transition-colors hover:text-[var(--text-secondary)]"
    >
      <ChevronLeft size={13} aria-hidden />
      Cron
    </Link>
  )
}

function CronJobSubtitle({ job }: { job: CronJobWire }) {
  return (
    <>
      <p className="text-[length:var(--text-subheadline)] leading-[var(--leading-normal)] text-[var(--text-secondary)]">
        {describeCron(job.schedule)}
        {job.timezone ? ` · ${job.timezone}` : ""}
      </p>
      <div className="mt-2 font-mono text-[length:var(--text-caption1)] leading-[1.7] text-[var(--text-tertiary)] [overflow-wrap:anywhere]">
        {job.schedule}
        <br />
        id: {job.id}
      </div>
    </>
  )
}

function CronJobTrailing({
  job,
  triggerPending,
  triggered,
  onRun,
  onToggle,
}: {
  job: CronJobWire
  triggerPending: boolean
  triggered: boolean
  onRun: () => void
  onToggle: (enabled: boolean) => void
}) {
  const navigate = useNavigate()
  return (
    <div className="flex flex-none items-center gap-3">
      <Button
        variant={triggered ? "ghost" : "secondary"}
        data-testid="cron-run-now"
        disabled={triggerPending || triggered}
        onClick={onRun}
        className={triggered ? "text-[var(--success-soft-foreground)] [--button-bg:var(--success-soft)] disabled:opacity-100" : "disabled:opacity-80"}
      >
        {triggered ? (
          <>
            <Check className="size-[15px]" aria-hidden />
            Triggered
          </>
        ) : (
          <>
            <Play className="size-[13px]" filled aria-hidden />
            {triggerPending ? "Starting…" : "Run now"}
          </>
        )}
      </Button>
      <ToggleSwitch
        checked={job.enabled}
        onChange={onToggle}
        label={job.enabled ? `Disable ${job.name}` : `Enable ${job.name}`}
      />
      <CronDeleteMenu job={job} variant="header" onDeleted={() => navigate("/cron")} />
    </div>
  )
}

export function CronJobHeader({
  job,
  triggerPending,
  triggered,
  onRun,
  onToggle,
}: {
  job: CronJobWire | undefined
  triggerPending: boolean
  triggered: boolean
  onRun: () => void
  onToggle: (enabled: boolean) => void
}) {
  return (
    <LargeTitleHeader
      bodyGap={false}
      leading={<CronBackLink />}
      title={job?.name ?? "Cron"}
      subtitle={job ? <CronJobSubtitle job={job} /> : undefined}
      trailing={
        job ? (
          <CronJobTrailing
            job={job}
            triggerPending={triggerPending}
            triggered={triggered}
            onRun={onRun}
            onToggle={onToggle}
          />
        ) : null
      }
    />
  )
}
