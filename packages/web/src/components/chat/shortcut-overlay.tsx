
import { useCallback, useEffect, useRef, useState } from 'react'
import { X } from '@/components/ui/icon'
import { COMMAND_CATEGORY_ORDER, formatKeybinding, type AvailableCommand } from '@/lib/commands'

interface ShortcutOverlayProps {
  /** The commands that are live now; those with no key on this host are left out. */
  commands: AvailableCommand[]
  onClose: () => void
}

export function ShortcutOverlay({ commands, onClose }: ShortcutOverlayProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [isClosing, setIsClosing] = useState(false)

  const handleClose = useCallback(() => {
    setIsClosing(true)
    setTimeout(() => onClose(), 150)
  }, [onClose])

  useEffect(() => {
    function handleMouseDown(e: MouseEvent) {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        handleClose()
      }
    }
    document.addEventListener('mousedown', handleMouseDown)
    return () => document.removeEventListener('mousedown', handleMouseDown)
  }, [handleClose])

  const keyed = commands.filter(command => command.keybindings.length > 0)
  const grouped = COMMAND_CATEGORY_ORDER
    .map(cat => ({
      category: cat,
      items: keyed.filter(command => command.meta.category === cat),
    }))
    .filter(g => g.items.length > 0)

  return (
    <div
      ref={ref}
      role="complementary"
      aria-label="Keyboard shortcuts"
      className={`fixed bottom-4 right-4 z-40 w-[340px] max-w-[calc(100vw-2rem)] overflow-hidden rounded-[var(--radius-lg)] bg-overlay shadow-overlay transition-opacity duration-150 ${isClosing ? 'opacity-0' : 'animate-fade-in'}`}
    >
      <div className="flex items-center justify-between px-3 py-2.5 border-b border-[var(--separator)]">
        <span className="text-subheadline font-semibold text-foreground">Keyboard Shortcuts</span>
        <button
          onClick={handleClose}
          className="rounded p-0.5 text-muted-foreground transition-colors hover:text-foreground"
          aria-label="Close"
        >
          <X className="size-3.5" />
        </button>
      </div>

      <div tabIndex={0} role="group" aria-label="Shortcuts" className="px-3 py-2 max-h-[60vh] overflow-y-auto">
        {grouped.map((group, gi) => (
          <div key={group.category} className={gi > 0 ? 'mt-3' : ''}>
            <div className="mb-1.5 text-caption2 font-medium uppercase tracking-wider text-muted-foreground">
              {group.category}
            </div>
            <div className="space-y-1">
              {group.items.map(({ meta, keybindings }) => (
                <div key={meta.id} className="flex items-start justify-between gap-3 py-0.5">
                  <span className="pt-0.5 text-caption1 text-muted-foreground">{meta.title}</span>
                  <span className="flex flex-wrap justify-end gap-1">
                    {keybindings.map(binding => (
                      <kbd key={formatKeybinding(binding)} className="inline-flex min-w-[24px] items-center justify-center whitespace-nowrap rounded bg-[var(--fill-tertiary)] px-1.5 py-0.5 font-mono text-caption1 font-medium text-foreground">
                        {formatKeybinding(binding)}
                      </kbd>
                    ))}
                  </span>
                </div>
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
