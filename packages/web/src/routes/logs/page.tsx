
import { useCallback, useEffect, useState } from "react"
import { RefreshCw, Radio } from "@/components/ui/icon"
import { api } from "@/lib/api"
import { openLiveStream } from "@/lib/live-stream-event"
import { Button } from "@/components/ui/button"
import { PageLayout } from "@/components/page-layout"
import { LargeTitleHeader } from "@/components/shell/large-title-header"
import { PageScaffold } from "@/components/shell/page-scaffold"
import { LogBrowser, parseLogLine } from "@/components/activity/log-browser"

/* ── Summary ──────────────────────────────────────────────────── */

/** One count in the summary well: its name above, the number below, in the ink of what it counts. */
function SummaryStat({
  label,
  value,
  tone,
  pulse,
}: {
  label: string
  value: number
  tone?: string
  pulse?: boolean
}) {
  return (
    <div className="flex min-w-0 flex-col gap-1 px-[var(--space-4)] py-[var(--space-3)]">
      <dt className="text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">{label}</dt>
      <dd className="flex items-center gap-[var(--space-2)] text-[length:var(--text-title3)] font-[var(--weight-semibold)] tabular-nums" style={{ color: tone ?? "var(--text-primary)" }}>
        {/* The label says what the number is; the pulse only draws the eye to errors. */}
        {pulse && value > 0 && (
          <span aria-hidden className="animate-error-pulse size-2 shrink-0 rounded-full bg-[var(--system-red)]" />
        )}
        {value}
      </dd>
    </div>
  )
}

/* ── Page ──────────────────────────────────────────────────────── */

export default function LogsPage() {
  const [lines, setLines] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [lastRefresh, setLastRefresh] = useState<Date>(new Date())
  const [updatedAgo, setUpdatedAgo] = useState("just now")

  const refresh = useCallback(() => {
    setRefreshing(true)
    setError(null)
    api
      .getLogs(500)
      .then((data) => {
        setLines(data.lines ?? [])
        setLastRefresh(new Date())
      })
      .catch((err) => {
        setError(err instanceof Error ? err.message : "Failed to load logs")
      })
      .finally(() => {
        setLoading(false)
        setRefreshing(false)
      })
  }, [])

  // Initial load + auto-refresh every 30s
  useEffect(() => {
    refresh()
    const interval = setInterval(refresh, 30000)
    return () => clearInterval(interval)
  }, [refresh])

  // Updated ago ticker
  useEffect(() => {
    function tick() {
      const diff = Date.now() - lastRefresh.getTime()
      const secs = Math.floor(diff / 1000)
      if (secs < 10) setUpdatedAgo("just now")
      else if (secs < 60) setUpdatedAgo(`${secs}s ago`)
      else setUpdatedAgo(`${Math.floor(secs / 60)}m ago`)
    }
    tick()
    const interval = setInterval(tick, 10000)
    return () => clearInterval(interval)
  }, [lastRefresh])

  // Parse lines for summary counts
  const entries = lines.map(parseLogLine)
  const totalCount = entries.length
  const errorCount = entries.filter((e) => e.level === "error").length
  const infoCount = entries.filter((e) => e.level === "info").length
  const warnCount = entries.filter((e) => e.level === "warn").length

  const subtitle = loading ? undefined : (
    <>
      {totalCount} event{totalCount !== 1 ? "s" : ""}
      {errorCount > 0 && (
        <span className="text-[var(--system-red)]">
          {" \u00b7 "}
          {errorCount} error{errorCount !== 1 ? "s" : ""}
        </span>
      )}
      {" \u00b7 "}updated {updatedAgo}
    </>
  )

  return (
    <PageLayout>
      <PageScaffold
        contentWidth="960px"
        header={
          <LargeTitleHeader
            title="Activity Console"
            subtitle={subtitle}
            trailing={
              <div className="flex items-center gap-[var(--space-2)]">
                <Button
                  variant="secondary"
                  size="sm"
                  aria-label="Open live stream"
                  onClick={openLiveStream}
                >
                  <Radio size={14} />
                  <span className="max-sm:hidden">Open Live Stream</span>
                </Button>
                <Button variant="ghost" size="icon-sm" aria-label="Refresh logs" onClick={refresh}>
                  <RefreshCw size={16} className={refreshing ? "animate-spin" : ""} />
                </Button>
              </div>
            }
          />
        }
      >
        <div>
          {error && (
            <div className="mb-[var(--space-3)] rounded-[var(--radius-md)] bg-danger-soft px-[var(--space-4)] py-[var(--space-3)] text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]">
              Failed to load logs: {error}
            </div>
          )}

          {loading ? (
            <div className="flex items-center justify-center h-[200px] text-[var(--text-tertiary)]">
              Loading...
            </div>
          ) : (
            <>
              {/* The counts as one quiet row in a well, not as tiles. */}
              <dl className="mb-[var(--space-4)] grid grid-cols-2 rounded-[var(--radius-lg)] bg-surface-secondary md:grid-cols-4">
                <SummaryStat label="Total events" value={totalCount} />
                <SummaryStat label="Errors" value={errorCount} tone={errorCount > 0 ? "var(--system-red)" : undefined} pulse />
                <SummaryStat label="Info" value={infoCount} />
                <SummaryStat label="Warnings" value={warnCount} tone={warnCount > 0 ? "var(--system-orange)" : undefined} />
              </dl>

              <LogBrowser lines={lines} />
            </>
          )}
        </div>
      </PageScaffold>
    </PageLayout>
  )
}
