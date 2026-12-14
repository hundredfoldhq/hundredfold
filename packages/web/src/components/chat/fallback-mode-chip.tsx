import { useRef, useState } from 'react'
import { ArrowRightLeftIcon } from '@/components/ui/icon'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent } from '@/components/ui/dropdown-menu'
import { Popover, PopoverTrigger, PopoverContent } from '@/components/ui/popover'
import { FallbackTargetPicker } from './fallback-target-picker'
import { FallbackModeMenu } from './fallback-mode-menu'
import { FallbackChildrenDialog } from './fallback-children-dialog'
import { useFallbackMode, type FallbackSave, type FallbackSubscribe } from './use-fallback-view'
import {
  fallbackChipText,
  fallbackChipTitle,
  type FallbackTargetChoice,
  type SessionFallbackView,
} from './fallback-mode-model'

interface FallbackModeChipProps {
  sessionId: string
  /** `session.fallback` from GET /api/sessions/:id; absent on an older gateway. */
  view: SessionFallbackView | null | undefined
  disabled?: boolean
  /** Gateway event subscription; a `session:updated` for this session re-reads its fallback view. */
  subscribe?: FallbackSubscribe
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

const SURFACE = 'w-72 max-w-[calc(100vw-2rem)] rounded-[var(--radius-lg)] p-1.5'

type Asked = { kind: 'mode'; value: string } | { kind: 'target'; choice: FallbackTargetChoice | null }

/**
 * The question a change on a session with child sessions asks first. `askMode` / `askTarget` take over a
 * change (closing the menu) and return true when there are children to ask about; `answer` then sends it to
 * this session alone or to the ones beneath it too. A refusal, or a child that could not be written, reopens
 * the menu, where the reason is shown.
 */
function useChildrenAsk(
  children: number,
  mode: string | undefined,
  send: { pick: (value: string, applyToChildren?: boolean) => Promise<boolean>; pickTarget: (choice: FallbackTargetChoice | null, applyToChildren?: boolean) => Promise<boolean> },
  menu: { close: () => void; reopen: () => void; restoreFocus: () => void },
) {
  const [ask, setAsk] = useState<Asked | null>(null)
  const take = (asked: Asked) => { menu.close(); setAsk(asked); return true }
  const answer = (applyToChildren: boolean) => {
    const asked = ask
    setAsk(null)
    if (!asked) return
    const sent = asked.kind === 'mode' ? send.pick(asked.value, applyToChildren) : send.pickTarget(asked.choice, applyToChildren)
    void sent.then((ok) => { if (!ok) menu.reopen() })
  }
  return {
    ask,
    answer,
    cancel: () => { setAsk(null); menu.restoreFocus() },
    askMode: (value: string) => children > 0 && value !== mode && take({ kind: 'mode', value }),
    askTarget: (choice: FallbackTargetChoice | null) => children > 0 && take({ kind: 'target', choice }),
  }
}

/**
 * Chip beside the model selector showing what happens when the session hits a
 * usage limit, with a menu to change the mode and to choose the model it falls
 * back to. Renders nothing when the gateway sends no `fallback` view.
 */
export function FallbackModeChip({ sessionId, view, disabled, subscribe, save }: FallbackModeChipProps) {
  const { local, error, pick, pickTarget } = useFallbackMode(sessionId, view, subscribe, save)
  // A change made on a session that already has child sessions asks whether they take it too (none of them
  // inherit it once spawned). The new-chat screen has no session yet, so nothing beneath it.
  const children = save ? 0 : local?.childSessions ?? 0
  // The menu is the mode list, or the model picker the "Choose fallback model…" row opens in its place.
  const [open, setOpen] = useState(false)
  const [panel, setPanel] = useState<'mode' | 'pick'>('mode')
  // The picker is a popover and the mode list a menu, each with its own trigger element: once the picker has gone,
  // the mode list's trigger is the one to hand focus to.
  const frame = useRef<HTMLSpanElement>(null)
  const focusChip = () => setTimeout(() => frame.current?.querySelector('button')?.focus(), 0)
  const closeAll = () => {
    const hadPicker = panel === 'pick'
    setOpen(false)
    setPanel('mode')
    if (hadPicker) focusChip()
  }
  // A target change closes the menu once the server has taken it; a refusal goes back to the list, which shows why.
  const childAsk = useChildrenAsk(children, local?.mode, { pick, pickTarget }, { close: closeAll, restoreFocus: focusChip, reopen: () => { setPanel('mode'); setOpen(true) } })
  const applyTarget = (choice: FallbackTargetChoice | null) => {
    if (childAsk.askTarget(choice)) return
    void pickTarget(choice).then((ok) => { if (ok) closeAll(); else setPanel('mode') })
  }
  if (!local) return null

  return (
    <>
    <span ref={frame} className="contents">
    {open && panel === 'pick' ? (
      // The model picker holds a search combobox, which a menu may not: it is a popover over the same chip.
      <Popover open onOpenChange={(next) => { if (!next) closeAll() }}>
        <ChipButton local={local} disabled={disabled} trigger={PopoverTrigger} />
        <PopoverContent aria-label="Fallback model" side="top" align="start" sideOffset={8} collisionPadding={16} className={`max-h-[70vh] overflow-y-auto ${SURFACE}`}>
          <FallbackTargetPicker view={local} onBack={() => setPanel('mode')} onChoose={applyTarget} />
        </PopoverContent>
      </Popover>
    ) : (
      <DropdownMenu open={open} onOpenChange={(next) => { setOpen(next); if (next) setPanel('mode') }}>
        <ChipButton local={local} disabled={disabled} trigger={DropdownMenuTrigger} />
        <DropdownMenuContent side="top" align="start" sideOffset={8} collisionPadding={16} className={SURFACE}>
          <FallbackModeMenu local={local} error={error} onPick={(value) => { if (!childAsk.askMode(value)) void pick(value) }} onChooseModel={() => setPanel('pick')} onUseConfig={() => applyTarget(null)} />
        </DropdownMenuContent>
      </DropdownMenu>
    )}
    </span>
    {childAsk.ask && <FallbackChildrenDialog count={children} onChoose={childAsk.answer} onCancel={childAsk.cancel} />}
    </>
  )
}
