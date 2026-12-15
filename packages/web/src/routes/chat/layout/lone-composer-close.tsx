import { X } from '@/components/ui/icon'

/**
 * The close of a lone new-chat tab. A composer on its own has no title bar to carry one and no page header to
 * hold the menu a lone chat closes from, so its pane gets this: an icon at the top right, the same close as
 * Mod+W, which lands on the empty workspace. A touch screen keeps a 44px target.
 */
export function LoneComposerClose({ onClose }: { onClose: () => void }) {
  return (
    <button
      type="button"
      data-lone-composer-close
      aria-label="Close tab"
      onClick={onClose}
      className="absolute right-[var(--space-3)] top-[var(--space-3)] z-20 grid size-8 place-items-center rounded-[var(--radius-md)] border-0 bg-transparent text-[var(--text-secondary)] transition-colors duration-[var(--duration-fast)] hover:bg-[var(--fill-secondary)] hover:text-[var(--text-primary)] focus-visible:outline-2 focus-visible:outline-[var(--accent)] [@media(pointer:coarse)]:size-11"
    >
      <X size={16} aria-hidden />
    </button>
  )
}
