import { useEffect, useRef, useState, type ReactNode } from 'react'
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent } from '@/components/ui/dropdown-menu'
import { Popover, PopoverTrigger } from '@/components/ui/popover'
import { PickerSurface } from './picker-surface'
import { FallbackTargetPicker } from './fallback-target-picker'
import { FallbackModeMenu } from './fallback-mode-menu'
import { FallbackChildrenDialog } from './fallback-children-dialog'
import { useFallbackMode, type FallbackSave } from './use-fallback-view'
import type { FallbackTargetChoice, SessionFallbackView } from './fallback-mode-model'

/**
 * The fallback menu behind a trigger of the caller's: the mode list, the model picker its "Choose fallback model…"
 * row opens in its place, and the question a change asks on a session with child sessions. The composer's chip and
 * the context inspector's Fallback block each draw their own trigger over it.
 */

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
  menu: { close: () => void; reopen: () => void },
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
    cancel: () => setAsk(null),
    askMode: (value: string) => children > 0 && value !== mode && take({ kind: 'mode', value }),
    askTarget: (choice: FallbackTargetChoice | null) => children > 0 && take({ kind: 'target', choice }),
  }
}

/**
 * Where focus goes when the menu's surfaces close. The picker is a popover (a phone's sheet) and the mode list a menu,
 * each with its own trigger element: once the picker has gone, the mode list's trigger is the one to hand focus to
 * (`focusTriggerOnceClosed`). It waits for the commit that takes the picker away: until then a phone's sheet keeps
 * everything behind it inert, and a `focus()` there does nothing. The
 * children question's dialog returns focus to where it was when it opened, which after the picker is nowhere, since
 * the picker's trigger went with it: once the dialog has gone, answered or cancelled, focus left on the body goes to
 * the trigger (`rescueFocus`), while a menu reopened to show a refusal keeps it.
 */
function useTriggerFocus(picking: boolean) {
  const frame = useRef<HTMLSpanElement>(null)
  const owed = useRef(false)
  const focusTrigger = () => frame.current?.querySelector('button')?.focus()
  // React has run the cleanups of what a commit removed, the sheet's among them, by the time its effects run.
  useEffect(() => {
    if (picking || !owed.current) return
    owed.current = false
    focusTrigger()
  }, [picking])
  const focusTriggerOnceClosed = () => { owed.current = true }
  const rescueFocus = () => { if (!document.activeElement || document.activeElement === document.body) focusTrigger() }
  return { frame, focusTriggerOnceClosed, rescueFocus }
}

/** The menu's state and changes, for `FallbackMenu` to draw. `local` is null when the gateway sends no `fallback` view. */
export function useFallbackMenu({ sessionId, view, save }: {
  sessionId: string
  /** `session.fallback` from GET /api/sessions/:id; absent on an older gateway. */
  view: SessionFallbackView | null | undefined
  /** Takes a change instead of the session's PUT: the new-chat screen, where no session exists yet. */
  save?: FallbackSave
}) {
  const { local, error, pick, pickTarget } = useFallbackMode(sessionId, view, save)
  // A change made on a session that already has child sessions asks whether they take it too (none of them
  // inherit it once spawned). The new-chat screen has no session yet, so nothing beneath it.
  const children = save ? 0 : local?.childSessions ?? 0
  // The menu is the mode list, or the model picker the "Choose fallback model…" row opens in its place.
  const [open, setOpen] = useState(false)
  const [panel, setPanel] = useState<'mode' | 'pick'>('mode')
  const focus = useTriggerFocus(open && panel === 'pick')
  const close = () => { setOpen(false); setPanel('mode') }
  const reopen = () => { setPanel('mode'); setOpen(true) }
  const closeAll = () => {
    if (panel === 'pick') focus.focusTriggerOnceClosed()
    close()
  }
  // The question takes over from the menu quietly: focus belongs in the dialog until it closes.
  const childAsk = useChildrenAsk(children, local?.mode, { pick, pickTarget }, { close, reopen })
  // A target change closes the menu once the server has taken it; a refusal goes back to the list, which shows why.
  // The control that asked may go with the change (the inspector's Remove override), so focus is not left on nothing.
  const applyTarget = (choice: FallbackTargetChoice | null) => {
    if (childAsk.askTarget(choice)) return
    void pickTarget(choice).then((ok) => { if (ok) { closeAll(); setTimeout(focus.rescueFocus, 0) } else reopen() })
  }
  return {
    local, error, children, open, setOpen, panel, setPanel, focus, closeAll, childAsk, applyTarget,
    applyMode: (value: string) => { if (!childAsk.askMode(value)) void pick(value) },
  }
}

export type FallbackMenuState = ReturnType<typeof useFallbackMenu>

/** The menu over `trigger`, which is drawn inside whichever trigger (the list's or the picker's) is up. */
export function FallbackMenu({ menu, local, trigger }: { menu: FallbackMenuState; local: SessionFallbackView; trigger: (Trigger: typeof DropdownMenuTrigger | typeof PopoverTrigger) => ReactNode }) {
  const { open, panel, focus, childAsk } = menu
  return (
    <>
      <span ref={focus.frame} className="contents">
        {open && panel === 'pick' ? (
          // The model picker holds a search combobox, which a menu may not: it is a popover over the same trigger, or a phone's sheet.
          <Popover open onOpenChange={(next) => { if (!next) menu.closeAll() }}>
            {trigger(PopoverTrigger)}
            <PickerSurface label="Fallback model" open onClose={menu.closeAll} side="top" align="start" collisionPadding={16} className={SURFACE}>
              <FallbackTargetPicker view={local} onBack={() => menu.setPanel('mode')} onChoose={menu.applyTarget} />
            </PickerSurface>
          </Popover>
        ) : (
          <DropdownMenu open={open} onOpenChange={(next) => { menu.setOpen(next); if (next) menu.setPanel('mode') }}>
            {trigger(DropdownMenuTrigger)}
            <DropdownMenuContent side="top" align="start" sideOffset={8} collisionPadding={16} className={SURFACE}>
              <FallbackModeMenu local={local} error={menu.error} onPick={menu.applyMode} onChooseModel={() => menu.setPanel('pick')} onUseConfig={() => menu.applyTarget(null)} />
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </span>
      <FallbackChildrenDialog open={childAsk.ask !== null} count={menu.children} onChoose={childAsk.answer} onCancel={childAsk.cancel} onExited={focus.rescueFocus} />
    </>
  )
}
