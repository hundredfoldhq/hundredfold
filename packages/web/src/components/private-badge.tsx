import { Lock } from "@/components/ui/icon"

/** Marks a private board wherever it is named: the lock and the word, so it does not rest on the icon alone. */
export function PrivateBadge({ className = "" }: { className?: string }) {
  return (
    <span
      data-testid="private-badge"
      title="Private board: only its members can see it"
      className={`inline-flex flex-none items-center gap-1 rounded-full bg-[var(--fill-tertiary)] px-2 py-0.5 text-[length:var(--text-caption2)] font-[var(--weight-semibold)] text-[var(--text-secondary)] ${className}`}
    >
      <Lock size={11} aria-hidden />
      Private
    </span>
  )
}
