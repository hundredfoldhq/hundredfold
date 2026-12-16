import type { RunWire } from "@/lib/calendar-api"
import { useToday } from "../use-calendar"
import { ranText, TRIGGER } from "./run-text"

function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-2">
      <dt className="text-[var(--text-secondary)]">{label}</dt>
      <dd className="break-words text-[var(--text-primary)]">{children}</dd>
    </div>
  )
}

/** What set a run off, when it ran, on what and at what cost (FR-057). */
export function RunFacts({ run }: { run: RunWire }) {
  const at = useToday()
  return (
    <dl className="flex flex-col gap-0.5 text-[12px] tabular-nums">
      <Fact label="Triggered by">{TRIGGER[run.trigger]}</Fact>
      <Fact label="Ran">{ranText(run, at)}</Fact>
    </dl>
  )
}
