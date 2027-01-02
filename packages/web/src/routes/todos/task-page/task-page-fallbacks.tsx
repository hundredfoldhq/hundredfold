import { LateSkeleton } from "./late-skeleton"

/* The task page's states other than the document, kept out of `task-page.tsx` so the
 * page file holds the page. All are presentational: they take what to show and
 * a way back, and own no state of their own. */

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
      <h1 className="text-[20px] font-bold tracking-[-0.41px] text-[var(--text-primary)]">{message}</h1>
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
