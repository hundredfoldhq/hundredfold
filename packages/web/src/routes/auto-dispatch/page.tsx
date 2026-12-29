import { RefreshCw } from "@/components/ui/icon"
import { Button } from "@/components/ui/button"
import { PageLayout } from "@/components/page-layout"
import { LargeTitleHeader } from "@/components/shell/large-title-header"
import { PageScaffold } from "@/components/shell/page-scaffold"
import { Skeleton } from "@/components/ui/skeleton"
import type { PolledReadState } from "@/hooks/use-polled-read"
import { SessionsList } from "./sessions-list"
import { DEFAULT_ACCOUNT, useAutoDispatchLive, useUsageSamples, type AutoDispatchLive, type UsageRead } from "./use-auto-dispatch"
import { TickHistory } from "./tick-history"
import { UsageCard } from "./usage-card"
import { capacityGlance } from "./usage-projection"
import { WalkOverview } from "./walk-overview"

/**
 * Auto-Dispatch: what the board walk is doing, where the Claude allowance is
 * heading, and every session started on each engine. Read-only — what the
 * walk may start, and when, is prose in `board-walk.md`.
 *
 * Laid out for the glance first: the walk's overview (on or off, last and next
 * run, what it started, what needs a person, capacity left), then the tick
 * history as one compact row per tick with the detail on demand, then the
 * capacity graph and the sessions list.
 */

function RefreshButton({ onClick, busy }: { onClick: () => void; busy: boolean }) {
  return (
    <Button variant="ghost" size="icon" onClick={onClick} aria-label="Refresh" aria-busy={busy}>
      <RefreshCw size={17} className={busy ? "animate-spin" : ""} />
    </Button>
  )
}

/** The overview's "Graph" jumps to the capacity section, wherever the scroller is. */
function showCapacity() {
  const section = document.getElementById("capacity")
  section?.scrollIntoView({ behavior: window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth", block: "start" })
  section?.querySelector<HTMLElement>("h2")?.focus({ preventScroll: true })
}

function Body({ live, usage }: { live: PolledReadState<AutoDispatchLive>; usage: UsageRead }) {
  if (live.phase === "loading") {
    return (
      <>
        <Skeleton height={248} className="rounded-[var(--radius-lg)]" />
        <Skeleton height={320} className="rounded-[var(--radius-lg)]" />
      </>
    )
  }
  const data: AutoDispatchLive = live.data ?? { status: null, walkAbsent: false, ticks: [], sessions: [] }
  // With several Claude accounts the card is one account's history, so the starts
  // on it are that account's too; a session with no account ran on the default.
  const switcher = usage.accounts.length > 1 ? { accounts: usage.accounts, account: usage.account, onSelect: usage.select } : undefined
  const claudeStarts = data.sessions.filter(
    (session) => session.engine === "claude" && (!switcher || (session.account ?? DEFAULT_ACCOUNT) === usage.account),
  )
  return (
    <>
      <WalkOverview
        status={data.status}
        absent={data.walkAbsent}
        ticks={data.ticks}
        sessions={data.sessions}
        glance={capacityGlance(usage.data ?? [], live.now)}
        capacityAccount={switcher?.accounts.find((option) => option.account === switcher.account)?.label}
        now={live.now}
        onShowCapacity={showCapacity}
      />
      <TickHistory ticks={data.ticks} now={live.now} unread={!live.data} />
      <UsageCard samples={usage.data} starts={claudeStarts} now={live.now} error={usage.error} switcher={switcher} />
      <SessionsList sessions={data.sessions} now={live.now} unread={!live.data} />
    </>
  )
}

export default function AutoDispatchPage() {
  const live = useAutoDispatchLive()
  const usage = useUsageSamples()

  return (
    <PageLayout>
      <PageScaffold
        contentWidth="960px"
        header={
          <LargeTitleHeader
            title="Auto-Dispatch"
            subtitle="The board walk: what is ready, what it started, and the capacity it spends"
            trailing={<RefreshButton onClick={live.refresh} busy={live.refreshing} />}
          />
        }
      >
        <div className="grid grid-cols-1 gap-[var(--space-8)]">
          {live.error && (
            <div role="alert" className="rounded-[var(--radius-lg)] bg-danger-soft px-4 py-3 text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]">
              {live.error}
            </div>
          )}
          <Body live={live} usage={usage} />
        </div>
      </PageScaffold>
    </PageLayout>
  )
}
