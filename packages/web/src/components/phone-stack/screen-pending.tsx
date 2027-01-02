/* What a screen shows of a view that is not there: still coming, or not coming at all. */
import { useContext, type ReactNode } from 'react'
import { ScreenStandInContext } from './phone-screen'

export function ScreenSpinner() {
  return (
    <div role="status" aria-label="Loading" className="flex min-h-0 flex-1 items-center justify-center">
      <div className="size-5 animate-spin rounded-full border-2 border-[var(--fill-tertiary)] border-t-[var(--accent)]" />
    </div>
  )
}

/** A view whose chunk did not load, or which threw: a chunk gone stale after a deploy is put right by a reload. */
export function LoadFailed({ noun, testId }: { noun: string; testId?: string }) {
  return (
    <div role="alert" data-testid={testId} className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
      <p className="text-[length:var(--text-subheadline)] text-[var(--text-secondary)]">
        Couldn&apos;t show this {noun}.
      </p>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="focus-outline rounded-full px-4 py-2 text-[13px] font-semibold text-[var(--accent-soft-foreground)] outline-none hover:bg-[var(--accent-fill)]"
      >
        Reload
      </button>
    </div>
  )
}

/** A state of a self-headed view that draws no head of its own keeps the screen's way back above it. */
export function UnderScreenHead({ children }: { children: ReactNode }) {
  const head = useContext(ScreenStandInContext)?.head
  if (!head) return children
  return (
    <div className="relative flex h-full min-h-0 flex-col">
      {head}
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  )
}
