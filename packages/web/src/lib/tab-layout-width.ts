import { useEffect, useState } from 'react'
import { currentWindowChromeKind } from '@/components/shell/window-chrome/window-chrome'

/** The narrowest browser window the chat page lays out tabs in: below it the page is its mobile layout, which has no
 *  tab strip. A tablet held upright is under it and keeps the mobile layout. */
export const TAB_LAYOUT_MIN_WIDTH = 1024
/** The same in the desktop app, whose window has a mouse and is made narrow on purpose: only a phone's width is a phone
 *  there. globals.css moves the `md` and `lg` variants to this width with it. */
export const DESKTOP_APP_TAB_LAYOUT_MIN_WIDTH = 701

/** The one rule for "this width can hold a tab", read by the chat viewport and by whatever offers a tab to be opened. */
export function tabLayoutMinWidth(): number {
  return currentWindowChromeKind() === null ? TAB_LAYOUT_MIN_WIDTH : DESKTOP_APP_TAB_LAYOUT_MIN_WIDTH
}

export function isTabLayoutWidth(width: number): boolean {
  return width >= tabLayoutMinWidth()
}

/** Where Tailwind's `md` starts: 768px in a browser, and in the desktop app the width its panes start at. */
export function mdMinWidth(): number {
  return Math.min(768, tabLayoutMinWidth())
}

/** Whether the window can hold a tab right now (follows resizes). No `window` (SSR) reads as wide. */
export function useCanHoldTab(): boolean {
  const read = () => typeof window === 'undefined' || isTabLayoutWidth(window.innerWidth)
  const [can, setCan] = useState(read)
  useEffect(() => {
    const update = () => setCan(read())
    update()
    window.addEventListener('resize', update)
    return () => window.removeEventListener('resize', update)
  }, [])
  return can
}
