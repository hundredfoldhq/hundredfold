import { useEffect, useRef, type ReactNode } from 'react'
import { PortalMark } from '@/components/brand-mark'
import { Button } from '@/components/ui/button'
import { ListChecks, Plus, RotateCcw } from '@/components/ui/icon'
import { isNativeShell } from '@/lib/app-shell'
import { commandMeta, currentHost, formatKeybinding, keybindingsFor, type CommandId } from '@/lib/commands'

/** A shortcut's label, where the key is live: the browser keeps Mod+N and Mod+Shift+T for itself (a new window, a reopened tab), so only the desktop app has them. */
function shortcutLabel(id: CommandId): ReactNode {
  if (!isNativeShell()) return null
  const meta = commandMeta(id)
  const binding = meta ? keybindingsFor(meta, currentHost())[0] : undefined
  return binding ? <kbd className="font-mono text-[length:var(--text-caption1)] opacity-70">{formatKeybinding(binding)}</kbd> : null
}

interface EmptyWorkspaceProps {
  onNewChat: () => void
  /** Brings the last closed tab back; absent when none can come back. */
  onReopen?: () => void
  onOpenTodos: () => void
}

/**
 * What a wide window shows once its last tab is closed: the mark and the three ways back in, centred in the
 * content area on the flat sheet. It names nothing else and offers nothing else, so there is no chat to mistake
 * for the one that was just closed. The first button takes focus, so the keyboard that closed the tab can open
 * the next one.
 */
export function EmptyWorkspace({ onNewChat, onReopen, onOpenTodos }: EmptyWorkspaceProps) {
  const first = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    // Not over a field the person is already typing in (the sidebar's search, a dialog).
    const active = document.activeElement
    if (!active || active === document.body) first.current?.focus({ preventScroll: true })
  }, [])
  return (
    <section
      data-empty-workspace
      aria-label="No tabs open"
      className="flex min-h-0 flex-1 flex-col items-center justify-center gap-[var(--space-6)] bg-background px-[var(--space-6)]"
    >
      <PortalMark size={56} />
      <div className="flex w-full max-w-[260px] flex-col gap-[var(--space-2)]">
        <Button ref={first} type="button" variant="default" className="w-full justify-between" onClick={onNewChat}>
          <span className="inline-flex items-center gap-2"><Plus aria-hidden size={16} />New chat</span>
          {shortcutLabel('new-tab')}
        </Button>
        {onReopen ? (
          <Button type="button" variant="secondary" className="w-full justify-between" onClick={onReopen}>
            <span className="inline-flex items-center gap-2"><RotateCcw aria-hidden size={16} />Reopen closed tab</span>
            {shortcutLabel('reopen-tab')}
          </Button>
        ) : null}
        <Button type="button" variant="secondary" className="w-full justify-start" onClick={onOpenTodos}>
          <ListChecks aria-hidden size={16} />Open Todos
        </Button>
      </div>
    </section>
  )
}
