import type { UseQueryResult } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { PluginRow } from "./plugin-row"
import type { PluginInventoryRow } from "./inventory"

/** The loading, failed, empty and populated states of the inventory, in the
 *  order the Cron page settles them. */

function ListSkeleton() {
  return (
    <div
      data-testid="plugins-skeleton"
      className="overflow-hidden rounded-[var(--radius-lg)] bg-surface-secondary"
      aria-hidden
    >
      {["44%", "31%", "56%"].map((width, index) => (
        <div key={width} className="flex min-h-[56px] items-center gap-3 border-t border-[var(--separator)] px-4 py-2 first:border-t-0">
          <span className="flex flex-1 flex-col gap-2">
            <span
              className="h-3 rounded-[var(--radius-sm)] bg-surface motion-safe:animate-[skeletonPulse_1.6s_var(--ease-smooth)_infinite]"
              style={{ width, animationDelay: `${index * 200}ms` }}
            />
            <span
              className="h-3 w-[38%] rounded-[var(--radius-sm)] bg-surface motion-safe:animate-[skeletonPulse_1.6s_var(--ease-smooth)_infinite]"
              style={{ animationDelay: `${index * 200}ms` }}
            />
          </span>
          <span
            className="h-6 w-11 flex-none rounded-full bg-surface motion-safe:animate-[skeletonPulse_1.6s_var(--ease-smooth)_infinite]"
            style={{ animationDelay: `${index * 200}ms` }}
          />
        </div>
      ))}
    </div>
  )
}

function EmptyState() {
  return (
    <div className="rounded-[var(--radius-xl)] bg-surface-secondary" data-testid="plugins-empty">
      <div className="px-6 py-12 text-center">
        <h3 className="text-[length:var(--text-title3)] font-bold tracking-[var(--tracking-tight)] text-[var(--text-primary)]">
          No plugins installed
        </h3>
        <p className="mx-auto mt-2 max-w-[340px] text-[length:var(--text-subheadline)] leading-relaxed text-[var(--text-tertiary)]">
          Drop a plugin folder into <code className="font-[family-name:var(--font-code)]">~/.hundredfold/plugins/</code> and
          rescan. Only the ones you enable here ever run.
        </p>
      </div>
    </div>
  )
}

function LoadFailed({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-[var(--radius-lg)] bg-danger-soft p-4 text-[length:var(--text-subheadline)] text-[var(--danger-soft-foreground)]"
    >
      <span>{error instanceof Error ? error.message : "Failed to load plugins"}</span>
      {/* A full-size button rather than inline underlined text: this is the only
          way back from a failed load, and on a phone it has to be thumb-sized. */}
      <Button variant="secondary" size="sm" onClick={onRetry}>
        Retry
      </Button>
    </div>
  )
}

export function PluginList({
  inventory,
  onToggle,
  onReveal,
}: {
  inventory: UseQueryResult<PluginInventoryRow[]>
  onToggle: (id: string, enabled: boolean) => void
  onReveal: (id: string) => void
}) {
  if (inventory.isLoading) return <ListSkeleton />
  if (inventory.isError) return <LoadFailed error={inventory.error} onRetry={() => void inventory.refetch()} />

  const plugins = inventory.data ?? []
  if (plugins.length === 0) return <EmptyState />

  return (
    <div className="overflow-hidden rounded-[var(--radius-lg)] bg-surface-secondary">
      {plugins.map((plugin) => (
        <PluginRow
          key={plugin.id}
          plugin={plugin}
          onToggle={(enabled) => onToggle(plugin.id, enabled)}
          onReveal={() => onReveal(plugin.id)}
        />
      ))}
    </div>
  )
}
