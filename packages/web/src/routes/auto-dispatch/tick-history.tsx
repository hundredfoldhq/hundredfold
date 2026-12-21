import { useId, useMemo, useState } from "react"
import { Link } from "react-router-dom"
import { ArrowUpRight, ChevronDown } from "@/components/ui/icon"
import { Badge } from "@/components/ui/badge"
import { OptionPills } from "@/components/ui/option-pills"
import { formatDuration, formatRunTime } from "@/lib/cron-utils"
import type { TickRecord } from "@/lib/api-auto-dispatch"
import { RunGlyph } from "../cron/shared"
import { agoLabel } from "./format"
import { LINK_CLASS, NEUTRAL_CHIP, SURFACE, SectionHeading, TodoLink } from "./parts"
import {
  DECISION_GROUPS,
  GROUP_LABEL,
  OUTCOME_LABEL,
  countGroups,
  decisionsOf,
  tickGlyph,
  type Decision,
  type DecisionGroup,
  type GroupCounts,
} from "./tick-model"

/**
 * The tick history: one compact row per tick — outcome,
 * when, how it was started, what it came to as counts per group, how long it
 * took — and the detail on demand. Opened, a tick shows the gateway's summary,
 * the model's own account, its turn, and every per-Todo decision grouped by
 * verdict with a filter, instead of every tick's prose stacked end to end.
 */

/** Ticks shown before "Show more": enough for a day of hourly runs at a glance. */
export const TICKS_SHOWN = 8

const GROUP_VARIANT: Record<DecisionGroup, "success" | "warning" | "default"> = {
  started: "success",
  stuck: "warning",
  unclear: "warning",
  refused: "default",
  gated: "default",
  ready: "default",
  undecided: "default",
  other: "default",
}

function Counts({ counts }: { counts: GroupCounts }) {
  const groups = DECISION_GROUPS.filter((group) => counts[group])
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1" data-testid="tick-counts">
      {groups.map((group) => (
        <Badge key={group} variant={GROUP_VARIANT[group]} className={GROUP_VARIANT[group] === "default" ? NEUTRAL_CHIP : undefined}>
          <span className="chip__label tabular-nums">{counts[group]} {GROUP_LABEL[group].toLowerCase()}</span>
        </Badge>
      ))}
    </span>
  )
}

function DecisionRow({ decision }: { decision: Decision }) {
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 border-t border-[var(--separator)] py-2 first:border-t-0" data-testid="decision-row">
      <span className="flex items-start sm:min-w-[96px]">
        <TodoLink id={decision.workItemId} />
      </span>
      <span className="min-w-0">
        <span className="block text-[length:var(--text-footnote)] text-[var(--text-primary)]">{decision.reason}</span>
        {decision.outcome && decision.outcome !== "left alone" && (
          <span className="mt-0.5 block text-[length:var(--text-caption1)] text-[var(--text-secondary)]">{decision.outcome}</span>
        )}
      </span>
    </li>
  )
}

function DecisionGroups({ groups, decisions, counts }: { groups: DecisionGroup[]; decisions: Decision[]; counts: GroupCounts }) {
  return groups.map((group) => (
    <section key={group} className="mt-3" aria-label={GROUP_LABEL[group]} data-testid={`decision-group-${group}`}>
      <h4 className="text-[length:var(--text-caption1)] font-[var(--weight-semibold)] text-[var(--text-secondary)]">
        {GROUP_LABEL[group]} · {counts[group]}
      </h4>
      <ul>
        {decisions.filter((decision) => decision.group === group).map((decision, index) => (
          <DecisionRow key={`${decision.workItemId}-${index}`} decision={decision} />
        ))}
      </ul>
    </section>
  ))
}

/** Past this many characters the model's own account opens on demand, like the tick itself. */
export const MODEL_ACCOUNT_PREVIEW = 220

function ModelAccount({ text }: { text: string }) {
  const [whole, setWhole] = useState(false)
  const long = text.length > MODEL_ACCOUNT_PREVIEW
  return (
    <p className="mt-1 text-[length:var(--text-footnote)] text-[var(--text-secondary)]" data-testid="model-account">
      <span className="font-[var(--weight-medium)]">The model's account: </span>
      {long && !whole ? `${text.slice(0, MODEL_ACCOUNT_PREVIEW).trimEnd()}…` : text}
      {long && (
        <>
          {" "}
          <button type="button" onClick={() => setWhole((was) => !was)} className={`${LINK_CLASS} min-h-6`} aria-expanded={whole}>
            {whole ? "Show less" : "Show all"}
          </button>
        </>
      )}
    </p>
  )
}

function TickDetail({ tick, decisions, counts, id }: { tick: TickRecord; decisions: Decision[]; counts: GroupCounts; id: string }) {
  const [filter, setFilter] = useState<"all" | DecisionGroup>("all")
  const present = DECISION_GROUPS.filter((group) => counts[group])
  const shown = filter === "all" ? present : present.filter((group) => group === filter)
  return (
    <div id={id} className="border-t border-[var(--separator)] bg-surface px-4 pb-4 pt-3" data-testid="tick-detail">
      <p className="text-[length:var(--text-footnote)] text-[var(--text-primary)]">{tick.summary}</p>
      {tick.modelSummary && <ModelAccount text={tick.modelSummary} />}
      <p className="mt-2 flex flex-wrap gap-x-3 text-[length:var(--text-caption1)] text-[var(--text-secondary)]">
        <span>{new Date(tick.at).toLocaleString()}</span>
        {tick.sessionId && (
          <Link to={`/chat/${tick.sessionId}`} className={`${LINK_CLASS} inline-flex items-center gap-0.5`}>
            Open the turn<ArrowUpRight size={12} aria-hidden />
          </Link>
        )}
      </p>
      {decisions.length > 0 && (
        <>
          {present.length > 1 && (
            <OptionPills
              label="Show decisions"
              className="mt-3"
              options={[
                { value: "all", label: `All ${decisions.length}` },
                ...present.map((group) => ({ value: group, label: `${GROUP_LABEL[group]} ${counts[group]}` })),
              ]}
              selected={filter}
              onSelect={(value) => setFilter(value as "all" | DecisionGroup)}
            />
          )}
          <DecisionGroups groups={shown} decisions={decisions} counts={counts} />
        </>
      )}
    </div>
  )
}

function TickRow({ tick, now }: { tick: TickRecord; now: number }) {
  const [open, setOpen] = useState(false)
  const detailId = useId()
  const decisions = useMemo(() => decisionsOf(tick), [tick])
  const counts = useMemo(() => countGroups(decisions), [decisions])
  const at = Date.parse(tick.at)
  return (
    <li className="border-t border-[var(--separator)] first:border-t-0" data-testid="tick-row">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={open ? detailId : undefined}
        onClick={() => setOpen((was) => !was)}
        className="focus-outline grid min-h-[52px] w-full grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1 px-4 py-2 text-left outline-none transition-colors duration-150 ease-[var(--ease-smooth)] hover:bg-surface-tertiary focus-visible:bg-surface-tertiary focus-visible:outline-offset-[-2px]! sm:grid-cols-[auto_minmax(9rem,auto)_minmax(0,1fr)_auto_auto]"
      >
        <RunGlyph outcome={tickGlyph(tick.outcome)} size={24} label={OUTCOME_LABEL[tick.outcome]} />
        <span className="flex min-w-0 flex-col">
          <span className="text-[length:var(--text-footnote)] text-[var(--text-primary)]" title={new Date(at).toLocaleString()}>
            {formatRunTime(at, new Date(now))}
          </span>
          <span className="text-[length:var(--text-caption1)] text-[var(--text-secondary)]">
            {agoLabel(at, now)} · {tick.trigger === "manual" ? "by hand" : "on schedule"}
          </span>
        </span>
        <span className="col-span-3 col-start-1 row-start-2 min-w-0 pl-9 sm:col-span-1 sm:col-start-auto sm:row-start-auto sm:pl-0">
          {decisions.length > 0
            ? <Counts counts={counts} />
            : <span className="line-clamp-1 text-[length:var(--text-caption1)] text-[var(--text-secondary)]">{tick.summary}</span>}
        </span>
        <span className="hidden min-w-[52px] text-right text-[length:var(--text-caption1)] tabular-nums text-[var(--text-secondary)] sm:block">
          {tick.durationMs != null ? formatDuration(tick.durationMs) : ""}
        </span>
        <ChevronDown
          size={16}
          aria-hidden
          className={`col-start-3 row-start-1 justify-self-end text-[var(--text-secondary)] transition-transform duration-150 sm:col-start-auto sm:row-start-auto ${open ? "rotate-180" : ""}`}
        />
        <span className="sr-only">{open ? "Hide" : "Show"} this tick's detail</span>
      </button>
      {open && <TickDetail tick={tick} decisions={decisions} counts={counts} id={detailId} />}
    </li>
  )
}

/** `unread`: the log could not be read at all, which is not the same as an empty one. */
export function TickHistory({ ticks, now, unread = false }: { ticks: TickRecord[]; now: number; unread?: boolean }) {
  const [limit, setLimit] = useState(TICKS_SHOWN)
  const shown = ticks.slice(0, limit)
  return (
    <section aria-labelledby="ticks-heading" data-testid="ticks">
      <SectionHeading id="ticks-heading" title="Recent ticks" count={ticks.length > 0 ? String(ticks.length) : undefined} />
      <div className={SURFACE}>
        {ticks.length === 0 ? (
          <p className="px-4 py-4 text-[length:var(--text-footnote)] text-[var(--text-secondary)]">{unread ? "The tick log could not be read." : "No ticks yet."}</p>
        ) : (
          <ul>
            {shown.map((tick) => <TickRow key={`${tick.at}-${tick.trigger}`} tick={tick} now={now} />)}
          </ul>
        )}
        {ticks.length > shown.length && (
          <button
            type="button"
            onClick={() => setLimit(ticks.length)}
            className="focus-outline min-h-[44px] w-full border-t border-[var(--separator)] px-4 text-left text-[length:var(--text-footnote)] font-[var(--weight-semibold)] text-[var(--accent-soft-foreground)] outline-none hover:bg-surface-tertiary focus-visible:outline-offset-[-2px]!"
          >
            Show {ticks.length - shown.length} older {ticks.length - shown.length === 1 ? "tick" : "ticks"}
          </button>
        )}
      </div>
    </section>
  )
}
