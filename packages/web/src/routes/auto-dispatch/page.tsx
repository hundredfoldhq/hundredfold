import { RefreshCw } from "@/components/ui/icon"
import { Button } from "@/components/ui/button"
import { PageLayout } from "@/components/page-layout"
import { LargeTitleHeader } from "@/components/shell/large-title-header"
import { PageScaffold } from "@/components/shell/page-scaffold"
import { Skeleton } from "@/components/ui/skeleton"
import type { PolledReadState } from "@/hooks/use-polled-read"
import { BoardWalkCard } from "./board-walk-card"
import { SessionsList } from "./sessions-list"
import { DEFAULT_ACCOUNT, useAutoDispatchLive, useUsageSamples, type AutoDispatchLive, type UsageRead } from "./use-auto-dispatch"
import { UsageCard } from "./usage-card"

/**
 * Auto-Dispatch: what the board walk is doing, where the Claude allowance is
 * heading, and every session started on each engine. Read-only — what the
 * walk may start, and when, is prose in `board-walk.md`.
 */

function RefreshButton({ onClick, busy }: { onClick: () => void; busy: boolean }) {
  return (
    <Button variant="ghost" size="icon" onClick={onClick} aria-label="Refresh" aria-busy={busy}>
      <RefreshCw size={17} className={busy ? "animate-spin" : ""} />
    </Button>
  )
}

function Body({ live, usage }: { live: PolledReadState<AutoDispatchLive>; usage: UsageRead }) {
  if (live.phase === "loading") {
    return (
      <>
        <Skeleton height={140} className="rounded-[var(--radius-xl)]" />
        <Skeleton height={320} className="rounded-[var(--radius-xl)]" />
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
      <BoardWalkCard status={data.status} ticks={data.ticks} absent={data.walkAbsent} now={live.now} />
      <UsageCard samples={usage.data} starts={claudeStarts} now={live.now} error={usage.error} switcher={switcher} />
      <SessionsList sessions={data.sessions} now={live.now} />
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
        <div className="grid gap-[var(--space-5)]">
          {live.error && (
            <div role="alert" className="rounded-[var(--radius-lg)] bg-danger-soft px-3 py-2 text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]">
              {live.error}
            </div>
          )}
          <Body live={live} usage={usage} />
        </div>
      </PageScaffold>
    </PageLayout>
  )
}
