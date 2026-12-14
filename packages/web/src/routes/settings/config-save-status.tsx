import { Check, Loader2, TriangleAlert } from "@/components/ui/icon"
import { cn } from "@/lib/utils"
import type { ConfigSaveState } from "./use-config-commit"

/**
 * Whether the last edit reached config.yaml. It floats over the page rather than
 * sitting at the end of it: Settings runs several screens long, and a refused save
 * used to be announced above the fold while the operator was editing below it.
 */
export function ConfigSaveStatus({ state }: { state: ConfigSaveState }) {
  if (state.phase === "idle") return null
  const failed = state.phase === "failed"

  return (
    <div
      role="status"
      aria-live="polite"
      className={cn(
        "fixed right-[var(--space-4)] bottom-[calc(var(--tab-bar-height)+max(var(--safe-bottom),8px))] z-40",
        "flex max-w-[min(24rem,calc(100vw-2*var(--space-4)))] items-center gap-2 rounded-[var(--radius-lg)] px-3 py-2",
        "text-[length:var(--text-footnote)] font-[var(--weight-medium)] shadow-overlay",
        "lg:right-[var(--space-5)] lg:bottom-[var(--space-5)]",
        // A refusal is the danger tint; saving and saved float on the overlay.
        failed ? "bg-danger-soft text-[var(--danger-soft-foreground)]" : "bg-overlay text-[var(--text-secondary)]",
      )}
    >
      {state.phase === "saving" && <Loader2 size={14} className="shrink-0 animate-spin" aria-hidden />}
      {state.phase === "saved" && (
        <Check size={14} className="shrink-0 text-[var(--success-soft-foreground)]" aria-hidden />
      )}
      {failed && <TriangleAlert size={14} className="mt-px shrink-0 self-start" aria-hidden />}
      <span>
        {state.phase === "saving" ? "Saving…" : state.phase === "saved" ? "Saved" : state.message}
      </span>
    </div>
  )
}
