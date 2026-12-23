import { RefreshCw } from "@/components/ui/icon"
import { Button } from "@/components/ui/button"
import { AccountBoostBanner } from "@/components/account-boost"
import { PageLayout } from "@/components/page-layout"
import { LargeTitleHeader } from "@/components/shell/large-title-header"
import { PageScaffold } from "@/components/shell/page-scaffold"
import { Skeleton } from "@/components/ui/skeleton"
import { EngineCards } from "./account-cards"
import { LoginsSection } from "./logins-section"
import { useEngineLimits } from "./use-engine-limits"

function RefreshButton({ reading, onClick }: { reading: boolean; onClick: () => void }) {
  return (
    <Button variant="ghost" size="icon" onClick={onClick} aria-label="Refresh engine limits" aria-busy={reading}>
      <RefreshCw size={17} className={reading ? "animate-spin" : ""} />
    </Button>
  )
}

export default function LimitsPage() {
  const { data, phase, refreshing, error, now, refresh, forceRefresh } = useEngineLimits()
  // Either a request is out, or the gateway is still reading behind the last answer.
  const reading = refreshing || (!error && data?.refreshing === true)

  return (
    <PageLayout>
      <PageScaffold
        contentWidth="1080px"
        header={
          <LargeTitleHeader
            title="Engines"
            subtitle="Engine usage windows and quotas"
            trailing={<RefreshButton reading={reading} onClick={forceRefresh} />}
          />
        }
      >
        <div>

          {error && (
            <div className="mb-5 rounded-[var(--radius-lg)] bg-danger-soft px-3 py-2 text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]">
              {data ? `Couldn’t refresh — showing last-known values. (${error})` : error}
            </div>
          )}

          <AccountBoostBanner />

          {phase === "loading" ? (
            <div className="grid auto-rows-fr gap-4 sm:grid-cols-2 xl:grid-cols-3">
              {[0, 1, 2].map((key) => (
                <Skeleton key={key} height={220} className="rounded-[var(--radius-xl)]" />
              ))}
            </div>
          ) : (
            <EngineCards data={data} now={now} />
          )}

          {phase !== "loading" && <LoginsSection logins={data?.logins} pending={data?.loginsPending} now={now} onRetry={refresh} />}
        </div>
      </PageScaffold>
    </PageLayout>
  )
}
