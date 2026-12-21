import { LateSkeleton } from "./late-skeleton"
import { TASK_TABS } from "./task-tabs"

/* The task page's states other than the document, kept out of `task-page.tsx` so the
 * page file holds the page. All are presentational: they take what to show and
 * a way back, and own no state of their own. */

export function TaskPageSkeleton({ mobile }: { mobile: boolean }) {
  const pulse =
    "bg-[var(--fill-tertiary)] motion-safe:animate-[skeletonPulse_1.6s_var(--ease-smooth)_infinite]"
  return (
    <div data-testid="task-page-skeleton" className="min-w-0" aria-hidden>
      {mobile && (
        <div data-testid="task-id-skeleton" className={`mb-1 h-[18px] w-14 rounded-md ${pulse}`} />
      )}
      <div
        data-testid="task-title-skeleton"
        className={`${mobile ? "h-[62px] w-[82%]" : "h-[38px] w-[68%]"} rounded-[10px] ${pulse}`}
      />
      <div className={`mt-3 flex ${mobile ? "h-[34px]" : "h-7"} items-center gap-2`}>
        <span className={`h-full w-[92px] rounded-full ${pulse}`} />
        <span className={`h-full w-[116px] rounded-full ${pulse}`} />
        <span className={`h-full w-[84px] rounded-full ${pulse}`} />
      </div>
      {/* A phone folds the properties into a disclosure here; a narrow pane is not measured yet. */}
      {mobile && <div className={`mt-3 h-11 w-28 rounded-full ${pulse}`} />}
      {/* The description, then the one tab row under it. */}
      <div data-testid="task-document-skeleton" className="mt-5 space-y-3">
        <div className={`h-3 w-full rounded-md ${pulse}`} />
        <div className={`h-3 w-[88%] rounded-md ${pulse}`} />
        <div className={`h-3 w-[72%] rounded-md ${pulse}`} />
      </div>
      <div data-testid="task-tabs-skeleton" className={`mt-5 flex ${mobile ? "h-11" : "h-9"} items-center gap-4`}>
        {TASK_TABS.map((tab) => (
          <span key={tab.id} className={`h-3.5 rounded-md ${pulse}`} style={{ width: tab.label.length * 7 + 8 }} />
        ))}
      </div>
    </div>
  )
}

/** The Sessions tab before its sessions have come: not yet a Todo nobody has worked on. */
export function SessionsPending() {
  return (
    <div data-testid="task-sessions-pending" role="status" aria-label="Loading sessions" className="flex flex-col gap-3 py-4">
      <LateSkeleton className="h-3.5 w-[62%]" />
      <LateSkeleton className="h-3.5 w-[48%]" />
    </div>
  )
}

/** `onBack` absent (a Todo shown as a tab), the tab's own close is the way out. */
export function TaskEmpty({ message, onBack, backLabel = "Back to Todos" }: { message: string; onBack?: () => void; backLabel?: string }) {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 px-6 text-center">
      <div className="text-[20px] font-bold tracking-[-0.41px] text-[var(--text-primary)]">{message}</div>
      {onBack && (
        <button
          type="button"
          onClick={onBack}
          className="focus-outline rounded-full px-4 py-2 text-[13px] font-semibold text-[var(--accent-soft-foreground)] outline-none hover:bg-[var(--accent-fill)]"
        >
          {backLabel}
        </button>
      )}
    </div>
  )
}
