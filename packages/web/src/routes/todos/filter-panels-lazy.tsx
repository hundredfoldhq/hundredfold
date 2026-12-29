import { lazy, Suspense, type ComponentProps } from "react"
import { LoadBoundary } from "@/components/ui/lazy-overlay"
import type { DatePanel as DatePanelComponent, FieldPanel as FieldPanelComponent } from "./filter-panels"

/* The two filter panels are drawn only once a chip or a sheet row is opened, so they load on first open instead of riding in
 * the board's chunk. The chips preload them when the pointer or focus reaches one, so a press normally finds them loaded.
 * If the chunk cannot be fetched the panel is closed and the app's notice surface says so. */

const load = () => import("./filter-panels")
const FieldPanel = lazy(() => load().then((module) => ({ default: module.FieldPanel })))
const DatePanel = lazy(() => load().then((module) => ({ default: module.DatePanel })))

/** Starts fetching the panels' chunk. */
export const preloadFilterPanels = (): void => { void load().catch(() => undefined) }

function Loading() {
  return <p role="status" className="px-3 py-3 text-[length:var(--text-footnote)] text-[var(--text-tertiary)]">Loading…</p>
}

export function LazyFieldPanel({ onFailed, ...props }: ComponentProps<typeof FieldPanelComponent> & { onFailed: () => void }) {
  return (
    <LoadBoundary what="The filter" onFailed={onFailed}>
      <Suspense fallback={<Loading />}><FieldPanel {...props} /></Suspense>
    </LoadBoundary>
  )
}

export function LazyDatePanel({ onFailed, ...props }: ComponentProps<typeof DatePanelComponent> & { onFailed: () => void }) {
  return (
    <LoadBoundary what="The filter" onFailed={onFailed}>
      <Suspense fallback={<Loading />}><DatePanel {...props} /></Suspense>
    </LoadBoundary>
  )
}
