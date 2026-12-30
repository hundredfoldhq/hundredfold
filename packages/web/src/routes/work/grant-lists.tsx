import type { ReactNode } from "react"
import { Loader2 } from "@/components/ui/icon"
import { Badge } from "@/components/ui/badge"
import type { Grant } from "@/lib/api-work-grants"
import { cn } from "@/lib/utils"
import { cpusOf, duration, momentOf, type Heavy } from "./model"
import { StateChip, Who } from "./vocab"

/** The lists of a host's grants. Each row is one button, tall enough for a thumb, that opens the grant. */

export const grantKey = (grant: Grant) => `${grant.host}/${grant.id}`

interface RowProps {
  grant: Grant
  open: boolean
  onOpen: (grant: Grant) => void
}

function Row({ grant, open, onOpen, lead, meta }: RowProps & { lead?: ReactNode; meta: ReactNode }) {
  const cpus = cpusOf(grant)
  return (
    <li>
      <button
        type="button"
        data-grant={grantKey(grant)}
        aria-pressed={open}
        onClick={() => onOpen(grant)}
        className={cn(
          "focus-outline flex min-h-11 w-full items-start gap-2 rounded-[var(--radius-md)] bg-surface px-3 py-2 text-left hover:bg-[var(--fill-tertiary)]",
          open && "shadow-[inset_0_0_0_2px_var(--accent)]",
        )}
      >
        {lead}
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="flex items-start justify-between gap-2">
            <span className="min-w-0 truncate font-[family-name:var(--font-code)] text-[length:var(--text-footnote)] font-[var(--weight-medium)] text-[var(--text-primary)]">{grant.command}</span>
            {cpus ? <Badge variant="secondary">{cpus} CPUs</Badge> : null}
          </span>
          <span className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-[length:var(--text-caption1)] text-[var(--text-secondary)]">
            <Who grant={grant} />
            {meta}
          </span>
        </span>
      </button>
    </li>
  )
}

function Heading({ children, count }: { children: ReactNode; count?: number }) {
  return (
    <h3 className="flex items-center gap-2 text-[length:var(--text-footnote)] font-[var(--weight-semibold)] text-[var(--text-primary)]">
      {children}
      {count === undefined ? null : <span className="font-normal text-[var(--text-tertiary)]">{count}</span>}
    </h3>
  )
}

const Nothing = ({ children }: { children: ReactNode }) => (
  <p className="rounded-[var(--radius-md)] bg-surface px-3 py-3 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{children}</p>
)

interface ListProps {
  openKey: string | null
  onOpen: (grant: Grant) => void
}

export function RunningList({ grants, now, openKey, onOpen }: ListProps & { grants: Grant[]; now: number }) {
  return (
    <>
      <Heading count={grants.length}>Running</Heading>
      {grants.length === 0 ? <Nothing>Nothing running.</Nothing> : (
        <ul aria-label="Running grants" className="flex flex-col gap-2">
          {grants.map((grant) => (
            <Row
              key={grant.id}
              grant={grant}
              open={openKey === grantKey(grant)}
              onOpen={onOpen}
              lead={<Loader2 aria-label="Running" size={16} className="mt-0.5 shrink-0 text-[var(--accent-soft-foreground)]" />}
              meta={<span>Running {duration(now - (grant.startedAt ?? grant.askedAt))}</span>}
            />
          ))}
        </ul>
      )}
    </>
  )
}

export function WaitingList({ grants, now, why, openKey, onOpen }: ListProps & { grants: Grant[]; now: number; why: string | null }) {
  return (
    <>
      <Heading count={grants.length}>Waiting</Heading>
      {grants.length === 0 ? <Nothing>Nothing waiting.</Nothing> : (
        <>
          {why ? <p className="text-[length:var(--text-caption1)] text-[var(--text-secondary)]">{why}</p> : null}
          <ol aria-label="Waiting grants, in line" className="flex flex-col gap-2">
            {grants.map((grant, index) => (
              <Row
                key={grant.id}
                grant={grant}
                open={openKey === grantKey(grant)}
                onOpen={onOpen}
                lead={
                  <span aria-label={`Place ${grant.place ?? index + 1} in line`} className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border border-dashed border-[var(--text-secondary)] text-[length:var(--text-caption2)] text-[var(--text-primary)]">
                    {grant.place ?? index + 1}
                  </span>
                }
                meta={<span>Waited {duration(now - grant.askedAt)}</span>}
              />
            ))}
          </ol>
        </>
      )}
    </>
  )
}

/** What held the most CPU time in the range, with its agent and Todo: how a busy stretch is traced to its cause. */
export function HeaviestList({ title, rows, now, openKey, onOpen }: ListProps & { title: string; rows: Heavy[]; now: number }) {
  if (rows.length === 0) return null
  return (
    <section aria-label={title} className="flex flex-col gap-2">
      <Heading>{title}</Heading>
      <ol className="grid grid-cols-1 gap-2 @min-[640px]/host:grid-cols-2 @min-[1100px]/host:grid-cols-3">
        {rows.map(({ grant, ranMs }) => (
          <Row
            key={grant.id}
            grant={grant}
            open={openKey === grantKey(grant)}
            onOpen={onOpen}
            meta={
              <span className="flex flex-wrap items-center gap-2">
                <span>{grant.state === "running" ? "So far" : "Ran"} {duration(ranMs)}</span>
                <span>{momentOf(grant.startedAt ?? grant.askedAt, now)}</span>
                <StateChip state={grant.state} />
              </span>
            }
          />
        ))}
      </ol>
    </section>
  )
}
