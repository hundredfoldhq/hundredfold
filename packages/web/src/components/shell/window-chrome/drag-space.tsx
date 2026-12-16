import { currentWindowChromeKind, dragRegionProps } from './window-chrome'

/**
 * The space after the label of a pane with no tab strip (the "Open chat" picker, the route's own composer), in a top
 * row where the page draws the window's title bar: a press there moves the window, as on a strip's empty space.
 * Nothing in a browser or on a phone.
 */
export function WindowDragSpace() {
  return currentWindowChromeKind() === null ? null : <span aria-hidden data-window-drag-space {...dragRegionProps()} className="h-full min-w-2 flex-1" />
}

/** A strip-less pane's label grows to fill its bar, unless the space after it is the window's to move by. */
export function loneLabelGrowClass(): string {
  return currentWindowChromeKind() === null ? 'flex-1' : ''
}
