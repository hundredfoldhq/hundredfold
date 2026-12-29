import { ArrowRightLeftIcon } from '@/components/ui/icon'
import type { DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import type { PopoverTrigger } from '@/components/ui/popover'
import { FallbackMenu, useFallbackMenu } from './fallback-menu'
import type { FallbackSave } from './use-fallback-view'
import { fallbackChipText, fallbackChipTitle, type SessionFallbackView } from './fallback-mode-model'

interface FallbackModeChipProps {
  sessionId: string
  /** `session.fallback` from GET /api/sessions/:id; absent on an older gateway. */
  view: SessionFallbackView | null | undefined
  disabled?: boolean
  /** Takes a change instead of the session's PUT: the new-chat screen, where no session exists yet. */
  save?: FallbackSave
}

/** The chip's button: what happens at a usage limit, in one truncating line. */
function ChipButton({ local, disabled, trigger: Trigger }: { local: SessionFallbackView; disabled?: boolean; trigger: typeof DropdownMenuTrigger | typeof PopoverTrigger }) {
  return (
    <Trigger asChild disabled={disabled}>
      {/* shrink-[100] against the model button's 1: the chip gives up its text first, and
          once it is down to its icon the model label takes the rest. Keep both factors >= 1:
          when the unfrozen items' factors sum below 1, flex absorbs only that fraction of the
          overflow and the wrapper clips the chip instead. */}
      <button
        type="button"
        data-testid="fallback-mode-chip"
        disabled={disabled}
        title={fallbackChipTitle(local)}
        aria-label={`${fallbackChipTitle(local)}. Change fallback mode`}
        className="group inline-flex min-h-11 md:min-h-0 min-w-[28px] shrink-[100] items-center gap-1 rounded-[var(--radius-sm)] border-none bg-transparent px-1.5 py-1 text-[length:var(--text-footnote)] transition-colors hover:bg-[var(--fill-secondary)] disabled:cursor-default disabled:opacity-60 cursor-pointer"
      >
        <ArrowRightLeftIcon aria-hidden className="size-3 shrink-0 text-[var(--text-tertiary)]" />
        {/* One truncating span, so the children marker clips with the text (never on its own) and hides with it. */}
        <span className="min-w-0 truncate text-[var(--text-tertiary)] group-hover:text-[var(--text-secondary)] transition-colors @max-[480px]/composer:hidden">
          {fallbackChipText(local)}
          {local.mode === 'fallback-children' && (
            <span
              data-testid="fallback-children-marker"
              title="Child sessions inherit this fallback"
              className="ml-1 text-[length:var(--text-caption2)] text-[var(--text-tertiary)]"
            >
              + children
            </span>
          )}
        </span>
      </button>
    </Trigger>
  )
}

/**
 * Chip beside the composer's model selector showing what happens when the session hits a
 * usage limit, with a menu to change the mode and to choose the model it falls
 * back to. Renders nothing when the gateway sends no `fallback` view. An existing chat
 * shows its chain in the inspector instead (inspector/session-fallback.tsx).
 */
export function FallbackModeChip({ sessionId, view, disabled, save }: FallbackModeChipProps) {
  const menu = useFallbackMenu({ sessionId, view, save })
  const { local } = menu
  if (!local) return null
  return <FallbackMenu menu={menu} local={local} trigger={(Trigger) => <ChipButton local={local} disabled={disabled} trigger={Trigger} />} />
}
