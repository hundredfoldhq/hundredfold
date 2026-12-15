import { lazy, Suspense } from "react"
import { Skeleton } from "@/components/ui/skeleton"

const UsageSection = lazy(() => import("./usage-section").then((module) => ({ default: module.UsageSection })))

/** The Token analytics section of Settings, in a chunk of its own: nothing of the charts is fetched until the section
 *  is opened. It reads nothing of the gateway's config, so it does not wait for it as the config sections do. */
export function UsageEntry() {
  return (
    <Suspense
      fallback={
        <div role="status" aria-label="Loading Token analytics" className="flex flex-col gap-[var(--space-3)] px-[var(--space-3)] pt-[var(--space-5)]">
          <Skeleton height={28} width={180} />
          <Skeleton height={96} />
        </div>
      }
    >
      <UsageSection />
    </Suspense>
  )
}
