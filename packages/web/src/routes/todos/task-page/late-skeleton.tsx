import type { CSSProperties } from "react"

/** A placeholder for something on its way. It holds its place from the start and shows itself only once the wait is long enough
 *  to notice, so an answer that comes at once is not preceded by a flash of grey. */
export function LateSkeleton({ className, style }: { className: string; style?: CSSProperties }) {
  return (
    <span aria-hidden data-testid="late-skeleton" className="block flex-none animate-[skeletonArrive_160ms_ease-out_250ms_backwards]">
      <span className={`block rounded-md bg-[var(--fill-tertiary)] motion-safe:animate-[skeletonPulse_1.6s_var(--ease-smooth)_infinite] ${className}`} style={style} />
    </span>
  )
}
