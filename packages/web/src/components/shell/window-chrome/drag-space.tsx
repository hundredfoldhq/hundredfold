import { currentWindowChromeKind, dragRegionProps } from './window-chrome'

/**
 * The space after a lone tab's label in a top row where the page draws the window's title bar. The bar is the tab,
 * draggable as one, so this is the one place in it where a press moves the window. Nothing in a browser or on a phone.
 */
export function WindowDragSpace() {
  return currentWindowChromeKind() === null ? null : <span aria-hidden data-window-drag-space {...dragRegionProps()} className="h-full min-w-2 flex-1" />
}

/** A lone tab's label grows to fill its bar, unless the space after it is the window's to move by. */
export function loneLabelGrowClass(): string {
  return currentWindowChromeKind() === null ? 'flex-1' : ''
}
