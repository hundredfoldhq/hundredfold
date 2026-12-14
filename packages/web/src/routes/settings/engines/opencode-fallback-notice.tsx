import { externalLinkTarget } from "@/lib/app-shell"
import type { EngineRegistryEntry, InternalFallbackStatus } from "@/lib/engine-registry"

/** Where the host migration is written down. */
export const FALLBACK_MIGRATION_URL = "https://github.com/hundredfoldhq/hundredfold/blob/main/docs/fallback-chains.md#migrating-a-host"

/**
 * opencode on a host that still runs a fallback plugin would switch models by
 * itself, on top of the chain, with the gateway none the wiser. Said on the
 * opencode card when the gateway reports it, with the way out: the migration, and
 * `hundredfold doctor`, which says where the plugin is. The paths themselves are the
 * operator's own and are not shown. Neutralised (the gateway runs opencode with it
 * off) there is nothing to act on, so no link; the sentence stays, because the
 * host's files still carry it.
 */
function noticeSentence(status: InternalFallbackStatus): string {
  if (status.neutralised) return "This host has an opencode fallback plugin installed. The gateway runs opencode with it off, so only the chain below falls back."
  const hosts = status.remote?.length ?? 0
  const remoteSources = status.remote?.reduce((n, host) => n + host.sources.length, 0) ?? 0
  const here = status.sources.length > remoteSources
  const remote = hosts === 1 ? "1 remote host" : `${hosts} remote hosts`
  const where = hosts === 0 ? "" : here ? `, here and on ${remote}` : ` on ${remote}`
  return `opencode's own fallback plugin is installed${where}: it switches models by itself when a provider reaches its limit, on top of the chain below. `
}

export function OpencodeFallbackNotice({ entry }: { entry: EngineRegistryEntry }) {
  const status = entry.internalFallback
  if (entry.name !== "opencode" || !status?.detected) return null
  return (
    <p
      data-opencode-internal-fallback={status.neutralised ? "neutralised" : "active"}
      role="status"
      className="mt-[var(--space-2)] rounded-[var(--radius-md)] bg-warning-soft px-[var(--space-3)] py-[var(--space-2)] text-[length:var(--text-caption1)] text-[var(--text-primary)]"
    >
      {noticeSentence(status)}
      {!status.neutralised && (
        <>
          <a href={FALLBACK_MIGRATION_URL} target={externalLinkTarget()} rel="noreferrer" className="underline">
            Move it into the chain
          </a>
          {", then run "}
          <code data-opencode-doctor>hundredfold doctor</code>
          {" to see where it is and confirm it is gone."}
        </>
      )}
    </p>
  )
}
