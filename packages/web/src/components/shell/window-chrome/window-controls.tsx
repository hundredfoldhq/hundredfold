import { Copy, Minus, Square, X } from '@/components/ui/icon'
import { buttonVariants } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { currentWindowControls } from './window-chrome'
import { dragRegionProps } from './window-chrome'
import { useWindowChrome } from './window-chrome-state'

/** A caption button: HeroUI's ghost icon button, as wide as the OS's are (44px) and as tall as the top row. */
const CAPTION_BUTTON = cn(
  buttonVariants({ variant: 'ghost', size: 'icon' }),
  'h-[var(--window-top-row-height)] w-11 min-w-11 rounded-none border-0 text-[var(--text-secondary)] hover:text-[var(--text-primary)] [&_svg]:size-[15px]',
)
/** Close turns red under the pointer and on keyboard focus as on Windows, with white glyph for contrast. */
const CLOSE_BUTTON = cn(CAPTION_BUTTON, 'hover:!bg-[#e81123] hover:!text-white focus-visible:!bg-[#e81123] focus-visible:!text-white')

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
    <div role="group" aria-label="Window controls" data-window-controls className="fixed right-0 top-0 z-[1000] flex h-[var(--window-top-row-height)] items-stretch">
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
      <button type="button" aria-label="Close" title="Close" data-window-control="close" className={CLOSE_BUTTON} onClick={run(controls.close)}>
        <X aria-hidden />
      </button>
    </div>
  )
}

/**
 * The top of a screen that has no top row of its own (the pairing screen): an empty strip that moves the window,
 * clear of the window controls. The workspace never mounts it: its sidebar header and pane strips are the drag
 * space, and a strip over them would swallow their presses.
 */
export function WindowDragStrip() {
  const { kind } = useWindowChrome()
  if (kind === null) return null
  return <div aria-hidden data-window-drag-strip {...dragRegionProps(kind)} className="fixed inset-x-0 top-0 z-[1] h-[var(--window-top-row-height)]" style={{ right: 'var(--window-controls-inset-right)' }} />
}
