import { useRef, useState } from 'react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { layoutFor } from '../grid-layout'
import { groupsOf, type SplitLayout } from './split-layout'
import { snapOptions, type SnapId, type SnapOption } from './layout-snap'
import { viewportCap } from './use-split-working-set'

/**
 * The layout menu at the end of the focused pane's strip (T505, FR-034): split right, split down, or
 * 2 × 2, in the shared menu primitive. What the pane can hold is read when the menu opens, from the pane
 * as drawn: an option that would take a pane under the 360px minimum (or the minimum height), or make more
 * panes than the window shows, is shown disabled, with the reason under it.
 */

/** The glyph of a layout: a pane outline divided as the option divides it. */
function LayoutGlyph({ snap, size = 'md' }: { snap: SnapId | 'grid'; size?: 'sm' | 'md' }) {
  const box = size === 'sm' ? 'h-3 w-3.5 gap-[1.5px] p-0' : 'h-[18px] w-6 gap-[2px] p-0'
  const cells = snap === 'split-right' ? 'grid-cols-2' : snap === 'split-down' ? 'grid-rows-2' : 'grid-cols-2 grid-rows-2'
  const count = snap === 'split-right' || snap === 'split-down' ? 2 : 4
  return (
    <span aria-hidden className={`grid shrink-0 ${cells} ${box}`}>
      {Array.from({ length: count }, (_, index) => (
        <span key={index} className="rounded-[2px] border border-current opacity-90" />
      ))}
    </span>
  )
}

/** The pane the strip sits in, and the grid around it, as drawn. */
interface PaneMeasure {
  box: { width: number; height: number }
  gap: number
  columns: number
}

function measure(trigger: HTMLElement | null, layout: SplitLayout): PaneMeasure | null {
  const pane = trigger?.closest<HTMLElement>('[data-chat-grid-pane]')
  const grid = trigger?.closest<HTMLElement>('[data-testid="chat-grid"]')
  if (!pane || !grid) return null
  const rect = pane.getBoundingClientRect()
  const gap = Number.parseFloat(getComputedStyle(grid).getPropertyValue('--space-2')) || 0
  const drawn = Number(grid.dataset.columns)
  const columns = Number.isFinite(drawn) && drawn > 0 ? drawn : layoutFor(groupsOf(layout).length, window.innerWidth, window.innerHeight).columns
  return { box: { width: rect.width, height: rect.height }, gap, columns }
}

export interface LayoutMenuProps {
  layout: SplitLayout
  groupId: string
  /** Snaps the pane; `columns` is the auto grid's, so an unarranged layout is arranged as drawn first. */
  onSnap: (snap: SnapId, columns: number) => void
}

export function LayoutMenu({ layout, groupId, onSnap }: LayoutMenuProps) {
  // The trigger's own ref is the menu's (it anchors the popup), so the pane is found from a wrapper around it.
  const anchorRef = useRef<HTMLSpanElement>(null)
  const [options, setOptions] = useState<{ list: SnapOption[]; columns: number } | null>(null)
  const onOpenChange = (open: boolean) => {
    if (!open) return setOptions(null)
    const pane = measure(anchorRef.current, layout)
    // Outside a measured grid (a test, a pane mid-mount) nothing is known to fit: every option says so.
    setOptions({
      list: snapOptions(layout, groupId, pane?.box ?? { width: 0, height: 0 }, pane?.gap ?? 0, viewportCap()),
      columns: pane?.columns ?? 1,
    })
  }
  return (
    <span ref={anchorRef} className="flex shrink-0 items-center">
      <DropdownMenu open={options !== null} onOpenChange={onOpenChange}>
        <DropdownMenuTrigger
          data-pane-focus-preserving
          data-testid="layout-menu-trigger"
          aria-label="Layout: split and snap"
          title="Layout"
          className="grid size-7 shrink-0 place-items-center self-center rounded-[var(--radius-sm)] text-[var(--text-secondary)] transition-colors duration-[var(--duration-fast)] hover:bg-[var(--fill-secondary)] hover:text-[var(--text-primary)] data-[menu-open]:bg-[var(--fill-secondary)] data-[menu-open]:text-[var(--text-primary)]"
        >
          <LayoutGlyph snap="grid" size="sm" />
        </DropdownMenuTrigger>
        <DropdownMenuContent side="bottom" align="end" sideOffset={6} aria-label="Layout" className="w-[260px]">
          <DropdownMenuLabel>Layout</DropdownMenuLabel>
          {(options?.list ?? []).map((option) => (
            <DropdownMenuItem
              key={option.id}
              disabled={option.disabled}
              textValue={option.label}
              data-snap={option.id}
              onClick={() => onSnap(option.id, options?.columns ?? 1)}
            >
              <LayoutGlyph snap={option.id} />
              <span className="flex min-w-0 flex-col">
                <span>{option.label}</span>
                {option.reason ? <span data-snap-reason className="text-[length:var(--text-caption1)] leading-4 text-[var(--text-tertiary)]">{option.reason}</span> : null}
              </span>
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
  )
}
