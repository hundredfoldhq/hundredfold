import { Copy, Minus, Square, X } from '@/components/ui/icon'
import { buttonVariants } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { currentWindowControls } from './window-chrome'
import { dragRegionProps } from './window-chrome'
import { useWindowChrome } from './window-chrome-state'

/**
 * A caption button: HeroUI's ghost icon button, as wide as the OS's are (44px) and as tall as the top row, its glyph in
 * the middle. All three, close included, answer the pointer with the same slight lift off the canvas.
 */
const CAPTION_BUTTON = cn(
  buttonVariants({ variant: 'ghost', size: 'icon' }),
  'h-[var(--window-controls-row-height)] w-11 min-w-11 rounded-none border-0 text-[var(--text-secondary)] hover:text-[var(--text-primary)] [&_svg]:size-[15px]',
  '[--button-bg-hover:var(--window-control-hover)] [--button-bg-pressed:var(--window-control-hover)]',
  // Inside the button: drawn outside it, the window's edges would cut the focus ring off.
  'focus-visible:ring-inset focus-visible:ring-offset-0',
)

/**
 * Minimise, maximise or restore, and close, at the window's top right where the page draws its own title bar
 * (Windows and Linux). Fixed to the window, over the rightmost pane's top row, which reserves their width
 * (`--window-controls-inset`, window-chrome.css). It is the one place the controls are drawn, so every screen has
 * them, the pairing screen included. The maximise glyph follows the window's real state.
 */
export function WindowControls() {
  const { kind, maximized } = useWindowChrome()
  const controls = currentWindowControls()
  if (kind !== 'custom-controls' || !controls) return null
  const run = (action: () => Promise<void>) => () => { void action().catch((error: unknown) => console.error('[window-controls]', error)) }
  return (
    <div role="group" aria-label="Window controls" data-window-controls {...dragRegionProps(kind)} className="fixed right-0 top-0 z-[1000] flex h-[var(--window-controls-row-height)] items-stretch">
      <WindowControlsCutout row={WIDE_ROW} />
      <WindowControlsCutout row={NARROW_ROW} />
      <button type="button" aria-label="Minimize" title="Minimize" data-window-control="minimize" className={CAPTION_BUTTON} onClick={run(controls.minimize)}>
        <Minus aria-hidden />
      </button>
      <button
        type="button"
        aria-label={maximized ? 'Restore' : 'Maximize'}
        title={maximized ? 'Restore' : 'Maximize'}
        data-window-control="maximize"
        data-maximized={maximized ? '' : undefined}
        className={CAPTION_BUTTON}
        onClick={run(controls.toggleMaximize)}
      >
        {maximized ? <Copy aria-hidden /> : <Square aria-hidden />}
      </button>
      <button type="button" aria-label="Close" title="Close" data-window-control="close" className={CAPTION_BUTTON} onClick={run(controls.close)}>
        <X aria-hidden />
      </button>
    </div>
  )
}

/*
 * The cutout the controls sit in, notched out of the top-right pane on wide windows and out of the card below 701px
 * (window-chrome.css shows the one that fits). Drawn from the window's top-right corner, 156 wide: the controls' 132px,
 * the 8px gutter before them and a 16px corner further left. It is as tall as the controls' row and a 16px corner
 * further down: on a wide window the row is the 42px top row, so it ends with the panes' 34px bars; below 701px it is
 * 56px, the 8px inset and the phone's 48px nav bar, so it ends with the card's header. The pane's top edge is at y 8 and
 * its right edge at x 148.
 *
 * The fill is the window's canvas: over the controls and the gutter, rounded 8px where the row meets the cutout, and
 * over the two pane corners it leaves, which it rounds to the pane's 16px. The stroke is the pane's 1px ring carried
 * round the cutout, half a pixel out from the pane's edge as the pane's own ring is.
 */
const WIDE_ROW = 42
const NARROW_ROW = 56

function cutoutPaths(row: number): { fill: string; ring: string } {
  return {
    fill: `M0 0H156V${row + 16}H148A16 16 0 0 0 132 ${row}H24A8 8 0 0 1 16 ${row - 8}V24A16 16 0 0 0 0 8Z`,
    ring: `M0 7.5A16.5 16.5 0 0 1 16.5 24V${row - 8}A7.5 7.5 0 0 0 24 ${row - 0.5}H132A16.5 16.5 0 0 1 148.5 ${row + 16}`,
  }
}

function WindowControlsCutout({ row }: { row: number }) {
  const { fill, ring } = cutoutPaths(row)
  return (
    <svg aria-hidden data-window-controls-cutout={row === NARROW_ROW ? 'narrow' : 'wide'} width="156" height={row + 16} viewBox={`0 0 156 ${row + 16}`} className="pointer-events-none absolute right-0 top-0 -z-10 hidden overflow-visible">
      <path d={fill} style={{ fill: 'var(--background)' }} />
      <path d={ring} fill="none" strokeWidth="1" style={{ stroke: 'var(--window-controls-cutout-ring)' }} />
    </svg>
  )
}

/**
 * The top of a screen that has no top row of its own: an empty strip that moves the window, clear of the window
 * controls. The pairing screen has it at every width, as tall as the top row. The workspace has it only where it is
 * narrower than 701px (`narrowOnly`), over the canvas above the card (`--window-card-top`, window-chrome.css): on
 * Windows and Linux that is the card's 8px inset, as the card's header runs up beside the controls and moves the window
 * itself; on macOS it is the row the native buttons keep over the card, which the phone headers paint at z-10, so the
 * strip sits above them (45, over the chrome and below dialogs and sheets; overlay-layers.ts). On a wide window the
 * sidebar header and pane strips are the drag space. In macOS's native fullscreen the buttons are gone and the narrow
 * headers start at the window's top again, where a strip over them would swallow presses.
 */
export function WindowDragStrip({ narrowOnly = false }: { narrowOnly?: boolean }) {
  const { kind, fullscreen } = useWindowChrome()
  if (kind === null || (narrowOnly && kind === 'macos-overlay' && fullscreen)) return null
  return <div aria-hidden data-window-drag-strip {...dragRegionProps(kind)} className={cn('fixed inset-x-0 top-0', narrowOnly ? 'z-[45] h-[var(--window-card-top)] lg:hidden' : 'z-[1] h-[var(--window-top-row-height)]')} style={{ right: 'var(--window-controls-inset-right)' }} />
}

/*
 * The cutout the macOS window buttons sit in, notched out of the top-left of whichever pane is first beside the rail
 * (the sidebar, or the sheet where it is folded), on wide windows: the buttons end 64px from the window's edge and the
 * pane starts at the rail's 56px, so they overhang it by 8px. Drawn from x 48, 58 tall, so the pane's left edge is at
 * x 8 and its top edge at y 8 (the 8px the panes are inset from the window). The wall stands a 16px gutter past the
 * buttons, at x 32; the row (y 42) ends in an 8px curve, and the pane picks up below it with another.
 *
 * The fill is the window's canvas, over the pane's own 16px corner and the part of its row that is left of the wall;
 * the wall's top is rounded to the pane's 16px, like the Windows and Linux cutout's. It also runs 8px past the pane's
 * edge, down to where the pane picks up again, as that cutout does, so the pane's shadow does not show as a line beside
 * the wall. The row's content steps over
 * by the notch's width (`--window-controls-notch`, window-chrome.css).
 */
const MACOS_CUTOUT_FILL = 'M0 0H48V8A16 16 0 0 0 32 24V34A8 8 0 0 1 24 42H16A8 8 0 0 0 8 50H0Z'

export function MacosButtonsCutout() {
  const { kind, fullscreen } = useWindowChrome()
  if (kind !== 'macos-overlay' || fullscreen) return null
  return (
    <svg aria-hidden data-window-buttons-cutout width="64" height="58" viewBox="0 0 64 58" className="pointer-events-none fixed left-12 top-0 z-[41] hidden overflow-visible lg:block">
      <path d={MACOS_CUTOUT_FILL} style={{ fill: 'var(--background)' }} />
    </svg>
  )
}
