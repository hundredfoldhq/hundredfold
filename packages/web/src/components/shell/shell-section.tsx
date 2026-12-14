import { createContext, useContext } from 'react'

/** The Chats section: the rail's Chat item, whose sidebar is the chat list. */
export const CHATS_SECTION = '/'

/** The Consoles section: the rail's Consoles item, whose sidebar is the consoles list. It has no address of its
 *  own (no path is ever this), so no link or reload lands on it: only the rail picks it. */
export const CONSOLES_SECTION = 'consoles'

/**
 * The section the rail has selected (plan D10): Chats or Consoles, the two rail items with a sidebar of their own.
 * It decides which sidebar the workspace shows (the chat list or the consoles list) and which of the two rail items
 * reads as current. It is the shell's state, not the layout's: picking Chats or Consoles changes only the sidebar.
 * A page in the rail (Todos, Org, ...) is no section: opening one only opens or focuses that page's tab, so the
 * sidebar and the current item stay where they were and nothing shifts.
 */
export interface ShellSection {
  section: string
  /** Whether the consoles list is open in the Consoles section: its own fold, apart from the chat list's. */
  consolesOpen?: boolean
  setConsolesOpen?(open: boolean): void
  /** The rail picked `section`: Chats or Consoles. */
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

const LAST_SIDEBAR_KEY = 'hundredfold-shell-sidebar'

/** The sidebar section last shown, kept across reloads: the one a link or reload on a page address opens on. Chats
 *  when none was kept, or the kept value is not a sidebar section. */
export function lastSidebarSection(): string {
  try {
    return localStorage.getItem(LAST_SIDEBAR_KEY) === CONSOLES_SECTION ? CONSOLES_SECTION : CHATS_SECTION
  } catch { return CHATS_SECTION }
}

export function rememberSidebarSection(section: string): void {
  try { localStorage.setItem(LAST_SIDEBAR_KEY, section) } catch { /* private mode: the next load opens on Chats */ }
}

/** The section the workspace opens on at `pathname`. The chat address is Chats; any other address is a page, which
 *  has no sidebar of its own, so it opens on the last sidebar used. */
export function sectionForPath(pathname: string): string {
  return pathname.replace(/^\/+/, '').split('/')[0] ? lastSidebarSection() : CHATS_SECTION
}
