import { useEffect, useRef, useState, type ReactNode } from "react"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { Link } from "react-router-dom"
import { ChevronLeft, MessageSquare, X } from "@/components/ui/icon"
import { Button, buttonVariants } from "@/components/ui/button"
import { sessionPath } from "@/components/chat/chat-route-helpers"
import { cancelGrant, type Grant, type WorkHost } from "@/lib/api-work-grants"
import { queryKeys } from "@/lib/query-keys"
import { cn } from "@/lib/utils"
import { cpusOf, duration, momentOf, STATE_LABEL } from "./model"
import { HostChip, StateChip, Who } from "./vocab"

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt className="text-[var(--text-secondary)]">{label}</dt>
      <dd className="min-w-0 break-words text-[var(--text-primary)]">{children}</dd>
    </>
  )
}

const waited = (grant: Grant, now: number) => (grant.startedAt ?? grant.endedAt ?? now) - grant.askedAt
const ran = (grant: Grant, now: number) => (grant.startedAt === null ? null : (grant.endedAt ?? now) - grant.startedAt)

function Steps({ grant, now }: { grant: Grant; now: number }) {
  const ranMs = ran(grant, now)
  const steps = [
    `Asked ${momentOf(grant.askedAt, now)}`,
    grant.startedAt === null
      ? (grant.endedAt === null ? `Waiting, ${duration(waited(grant, now))} so far` : "Never started")
      : `Started ${momentOf(grant.startedAt, now)}, after ${duration(waited(grant, now))}`,
    grant.endedAt === null
      ? (ranMs === null ? null : `Running, ${duration(ranMs)} so far`)
      : `${STATE_LABEL[grant.state]} ${momentOf(grant.endedAt, now)}`,
  ]
  return (
    <ol aria-label="Progress" className="flex list-decimal flex-col gap-1 pl-5 text-[length:var(--text-footnote)] text-[var(--text-primary)]">
      {steps.filter(Boolean).map((step) => <li key={step}>{step}</li>)}
    </ol>
  )
}

function cpuTime(grant: Grant, now: number): ReactNode {
  if (grant.startedAt === null) return "Not started"
  if (grant.backend === "command") return "Not measured: that machine's CPU is not visible here"
  if (grant.cpuMs === null) return grant.endedAt === null ? "Known when it ends" : "Not recorded"
  const held = (ran(grant, now) ?? 0) * (cpusOf(grant) ?? 1)
  return `${duration(grant.cpuMs)} of ${duration(held)} held`
}

function askedCpus(grant: Grant, host: WorkHost | undefined): string {
  const asked = `Asked for ${cpusOf(grant) ?? "no number"}.`
  const limit = host?.effective?.atOnce
  return limit ? `${asked} The limit is ${limit} grants at once, asked and not enforced.` : `${asked} Not enforced.`
}

function cpusFact(grant: Grant, host: WorkHost | undefined): string {
  if (grant.backend === "command") return askedCpus(grant, host)
  const cpus = cpusOf(grant)
  if (cpus === null) return "Not known"
  const budget = host?.effective?.grantCpus
  const of = budget ? ` of ${budget} set aside` : ""
  if (grant.startedAt === null) return `Asks for ${cpus}${of}. Held once it starts.`
  return `${cpus}${of}${grant.endedAt === null ? ", held by the machine" : ""}`
}

/** Cancel, asked twice: it ends work an agent is in the middle of. */
function Cancel({ grant }: { grant: Grant }) {
  const [asking, setAsking] = useState(false)
  const client = useQueryClient()
  const cancel = useMutation({
    mutationFn: () => cancelGrant(grant.host, grant.id),
    onSettled: () => client.invalidateQueries({ queryKey: queryKeys.workGrants.all }),
  })
  const label = grant.state === "queued" ? "Withdraw request" : "Cancel run"
  const keep = useRef<HTMLButtonElement>(null)
  useEffect(() => { if (asking) keep.current?.focus() }, [asking])
  if (cancel.isSuccess) return <p role="status" className="text-[length:var(--text-footnote)] text-[var(--text-secondary)]">Cancel sent. It stops within a few seconds.</p>
  return (
    <div className={cn("flex flex-col gap-2", (asking || cancel.isError) && "w-full")}>
      {asking ? (
        <div role="group" aria-label={`${label}?`} className="flex flex-col gap-2 rounded-[var(--radius-md)] bg-danger-soft p-3">
          <p className="text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]">
            {grant.state === "queued" ? "It leaves the line" : "The work stops now"}, and {grant.session === null ? "whoever asked" : "the agent"} is told you cancelled it.
          </p>
          <div className="flex flex-wrap gap-2">
            <Button variant="destructive" className="min-h-11" disabled={cancel.isPending} onClick={() => cancel.mutate()}>{label}</Button>
            <Button ref={keep} variant="secondary" className="min-h-11" disabled={cancel.isPending} onClick={() => setAsking(false)}>Keep it</Button>
          </div>
        </div>
      ) : (
        <Button variant="destructive-soft" className="min-h-11 self-start" onClick={() => setAsking(true)}>{label}</Button>
      )}
      {cancel.isError ? <p role="alert" className="text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]">Not cancelled: {cancel.error.message}</p> : null}
    </div>
  )
}

function Machine({ grant, host }: { grant: Grant; host: WorkHost | undefined }) {
  return (
    <span className="flex flex-wrap items-center gap-2">
      <span className="font-[family-name:var(--font-code)]">{host?.label ?? grant.host}</span>
      {host ? <HostChip host={host} /> : null}
    </span>
  )
}

function Facts({ grant, host, now }: { grant: Grant; host: WorkHost | undefined; now: number }) {
  const ranMs = ran(grant, now)
  const extra: [string, string | number | null][] = [
    ["Place in line", grant.state === "queued" ? grant.place : null],
    ["Exit code", grant.exitCode],
    ["Reason", grant.reason || null],
  ]
  return (
    <dl className="grid grid-cols-[minmax(6.5rem,auto)_minmax(0,1fr)] items-baseline gap-x-3 gap-y-2 text-[length:var(--text-footnote)]">
      <Fact label="Asked by"><Who grant={grant} linkTodo /></Fact>
      {grant.mine && grant.session !== null ? <Fact label="Session">{grant.sessionTitle ?? "Untitled chat"}</Fact> : null}
      <Fact label="Machine"><Machine grant={grant} host={host} /></Fact>
      <Fact label="CPUs">{cpusFact(grant, host)}</Fact>
      <Fact label="Time waiting">{duration(waited(grant, now))}</Fact>
      <Fact label="Time running">{ranMs === null ? "Not started" : duration(ranMs)}</Fact>
      <Fact label="CPU time used">{cpuTime(grant, now)}</Fact>
      {extra.map(([label, value]) => (value === null ? null : <Fact key={label} label={label}>{value}</Fact>))}
    </dl>
  )
}

/** The way back: a "Work" button where the detail takes the panels' place, a cross where it sits beside them. */
function Head({ grant, onClose }: { grant: Grant; onClose: () => void }) {
  return (
    <>
      <Button variant="ghost" className="min-h-11 self-start @min-[1000px]/work:hidden" onClick={onClose}>
        <ChevronLeft size={16} aria-hidden />
        Work
      </Button>
      <header className="flex items-center gap-2">
        <StateChip state={grant.state} />
        <span className="font-[family-name:var(--font-code)] text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{grant.id.slice(0, 8)}</span>
        <Button variant="ghost" size="icon" aria-label="Close details" className="ml-auto hidden size-11 @min-[1000px]/work:inline-flex" onClick={onClose}>
          <X size={16} aria-hidden />
        </Button>
      </header>
    </>
  )
}

export function GrantDetail({ grant, host, now, onClose }: { grant: Grant; host: WorkHost | undefined; now: number; onClose: () => void }) {
  const heading = useRef<HTMLHeadingElement>(null)
  const key = `${grant.host}/${grant.id}`
  useEffect(() => { heading.current?.focus() }, [key])
  const live = grant.state === "running" || grant.state === "queued"
  return (
    <section
      aria-label="Grant details"
      onKeyDown={(event) => { if (event.key === "Escape") onClose() }}
      className="flex flex-col gap-3 rounded-[var(--radius-lg)] bg-surface-secondary p-4"
    >
      <Head grant={grant} onClose={onClose} />
      <h2 ref={heading} tabIndex={-1} className="break-words font-[family-name:var(--font-code)] text-[length:var(--text-headline)] font-[var(--weight-semibold)] text-[var(--text-primary)] outline-none">
        {grant.command}
      </h2>
      {grant.cwd ? <p className="break-all font-[family-name:var(--font-code)] text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">in {grant.cwd}</p> : null}
      <Steps grant={grant} now={now} />
      <Facts grant={grant} host={host} now={now} />
      <div className="flex flex-wrap items-start gap-2">
        {grant.mine && grant.session !== null ? (
          <Link to={sessionPath(grant.session)} className={cn(buttonVariants({ variant: "secondary" }), "min-h-11")}>
            <MessageSquare size={14} aria-hidden />
            Open the session
          </Link>
        ) : null}
        {live ? <Cancel key={key} grant={grant} /> : null}
      </div>
    </section>
  )
}
