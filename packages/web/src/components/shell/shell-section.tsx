import { createContext, useContext } from 'react'

/** The Chats section: the rail's Chat item, whose sidebar is the chat list. */
export const CHATS_SECTION = '/'

/** The Consoles section: the rail's Consoles item, whose sidebar is the consoles list. It has no address of its
 *  own (no path is ever this), so no link or reload lands on it: only the rail picks it. */
export const CONSOLES_SECTION = 'consoles'

/** The Calendar section: the rail's Calendar item, whose sidebar is the calendar's. Picked from the rail alone,
 *  as Consoles is; the calendar's own tab has an address (`/calendar`), the section does not. */
export const CALENDAR_SECTION = 'calendar'

/** The Notes section: the rail's Notes item, whose sidebar is the folders and the note list. Its address
 *  (`/notes`) belongs to the Notes tab; each note has a tab of its own. */
export const NOTES_SECTION = 'notes'

/**
 * The section the rail has selected (plan D10): Chats, Consoles, Calendar or Notes, the rail items with a sidebar of
 * their own. It decides which sidebar the workspace shows and which of those rail items reads as current. It is the
 * shell's state, not the layout's: picking one changes only the sidebar.
 * A page in the rail (Todos, Org, ...) is no section: opening one only opens or focuses that page's tab, so the
 * sidebar and the current item stay where they were and nothing shifts.
 */
export interface ShellSection {
  section: string
  /** Whether the consoles list is open in the Consoles section: its own fold, apart from the chat list's. */
  consolesOpen?: boolean
  setConsolesOpen?(open: boolean): void
  /** Whether the calendar sidebar is open in the Calendar section: its own fold too. */
  calendarOpen?: boolean
  setCalendarOpen?(open: boolean): void
  /** Whether the notes list is open in the Notes section: its own fold too. */
  notesOpen?: boolean
  setNotesOpen?(open: boolean): void
  /** Whether the app's panel is open in an app section (`app:<id>`): its own fold, kept per app. */
  appPanelOpen?: boolean
  setAppPanelOpen?(open: boolean): void
  /** The rail picked `section`: Chats, Consoles, Calendar, Notes or an app with a panel. */
  pick(section: string): void
  /** Where the rail item for `href` goes: the page's tab as it was left when it is open, else `href`. */
  addressOf(href: string): string
}

/** A custom app with a panel is a section too, named by its navigation id: `app:<id>`. */
export function isAppSection(section: string): boolean {
  return section.startsWith('app:') && section.length > 'app:'.length
}

const ShellSectionContext = createContext<ShellSection | null>(null)

export const ShellSectionProvider = ShellSectionContext.Provider

/** The workspace's section, or null outside the workspace (a page at its own address), where the address decides. */
export function useShellSection(): ShellSection | null {
  return useContext(ShellSectionContext)
}

/** Whether `section`'s own sidebar is showing right now: the rail is on that section and the sidebar is not folded.
 *  `chatsOpen` is the chat list's fold, which the workspace keeps. */
export function sectionSidebarShowing(shell: ShellSection, section: string, chatsOpen: boolean): boolean {
  if (shell.section !== section) return false
  if (section === CONSOLES_SECTION) return shell.consolesOpen !== false
  if (section === CALENDAR_SECTION) return shell.calendarOpen !== false
  if (section === NOTES_SECTION) return shell.notesOpen !== false
  if (isAppSection(section)) return shell.appPanelOpen !== false
  return chatsOpen
}

/** A press on a rail item that owns a sidebar (Chats, Consoles, Calendar, Notes, an app's panel). It folds the sidebar when that item's is
 *  already showing, through `toggleSidebar` (the workspace's one toggle, the shortcut's too); otherwise it picks the
 *  section, which opens its sidebar, so a folded one unfolds and another item's is switched to and kept open. */
export function activateRailSection(shell: ShellSection, section: string, chatsOpen: boolean, toggleSidebar: (() => void) | undefined): void {
  if (toggleSidebar && sectionSidebarShowing(shell, section, chatsOpen)) toggleSidebar()
  else shell.pick(section)
}

/** A section with a sidebar other than the chat list's. */
function isOwnSidebarSection(section: unknown): section is string {
  return section === CONSOLES_SECTION || section === CALENDAR_SECTION || section === NOTES_SECTION || (typeof section === 'string' && isAppSection(section))
}

/** The section a link's history state asks the workspace to open on: the rail's Consoles, Calendar or Notes item,
 *  pressed on a page outside the workspace (or More's Consoles row). */
export function sectionAsked(state: unknown): string | null {
  const section = (state as { section?: unknown } | null)?.section
  return isOwnSidebarSection(section) ? section : null
}

const LAST_SIDEBAR_KEY = 'hundredfold-shell-sidebar'

/** The sidebar section last shown, kept across reloads: the one a link or reload on a page address opens on. Chats
 *  when none was kept, or the kept value is not a sidebar section. */
export function lastSidebarSection(): string {
  try {
    const kept = localStorage.getItem(LAST_SIDEBAR_KEY)
    return isOwnSidebarSection(kept) ? kept : CHATS_SECTION
  } catch { return CHATS_SECTION }
}

export function rememberSidebarSection(section: string): void {
  try { localStorage.setItem(LAST_SIDEBAR_KEY, section) } catch { /* private mode: the next load opens on Chats */ }
}

/** The section the workspace opens on at `pathname`. The chat address is Chats and a Notes address is Notes, whose
 *  list is how its tab is browsed; any other address is a page, which has no sidebar of its own, so it opens on the
 *  last sidebar used. */
export function sectionForPath(pathname: string): string {
  const root = pathname.replace(/^\/+/, '').split('/')[0]
  if (!root) return CHATS_SECTION
  return root === NOTES_SECTION ? NOTES_SECTION : lastSidebarSection()
}

/** Whether the page at `pathname` draws the calendar as it opens: its tab, or its sidebar beside another page. */
export const opensOnCalendar = (pathname: string): boolean => pathname === '/calendar' || sectionForPath(pathname) === CALENDAR_SECTION
