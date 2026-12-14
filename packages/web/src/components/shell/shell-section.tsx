import { createContext, useContext } from 'react'

/** The Chats section: the rail's Chat item, whose sidebar is the chat list. */
export const CHATS_SECTION = '/'

/** The Consoles section: the rail's Consoles item, whose sidebar is the consoles list. It has no address of its
 *  own (no path is ever this), so no link or reload lands on it: only the rail picks it. */
export const CONSOLES_SECTION = 'consoles'

/**
 * The section the rail has selected (plan D10): Chats, Consoles, or a page, named by its rail address. It decides
 * which sidebar the workspace shows (the chat list for Chats, the consoles list for Consoles, none for a page) and
 * which rail item reads as current. It is the shell's state, not the layout's: picking Chats or Consoles changes
 * only the sidebar, and picking a page opens or focuses that page's tab, where it was left.
 */
export interface ShellSection {
  section: string
  /** Whether the consoles list is open in the Consoles section: its own fold, apart from the chat list's. */
  consolesOpen?: boolean
  setConsolesOpen?(open: boolean): void
  /** The rail picked `section`. */
  pick(section: string): void
  /** Where the rail item for `href` goes: the page's tab as it was left when it is open, else `href`. */
  addressOf(href: string): string
}

const ShellSectionContext = createContext<ShellSection | null>(null)

export const ShellSectionProvider = ShellSectionContext.Provider

/** The workspace's section, or null outside the workspace (a page at its own address), where the address decides. */
export function useShellSection(): ShellSection | null {
  return useContext(ShellSectionContext)
}

/** The section an address belongs to: Chats for the chat route, else the page named by its first segment. */
export function sectionForPath(pathname: string): string {
  const head = pathname.replace(/^\/+/, '').split('/')[0] ?? ''
  return head ? `/${head}` : CHATS_SECTION
}
