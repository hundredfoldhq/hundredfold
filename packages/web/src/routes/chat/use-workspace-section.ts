import { useCallback, useMemo, useState } from 'react'
import type { Location } from 'react-router-dom'
import { parseCustomAppTabId } from '@/apps/app-tabs'
import { appIdOfNavId } from '@/apps/nav-items'
import { useApps } from '@/apps/use-apps'
import { CALENDAR_SECTION, CHATS_SECTION, CONSOLES_SECTION, NOTES_SECTION, isAppSection, rememberSidebarSection, sectionAsked, sectionForPath, type ShellSection } from '@/components/shell/shell-section'
import { tabPath } from '@/components/shell/tabs/registry'
import { useFeatures, type Features } from '@/hooks/use-features'
import { routeTabFor } from '@/components/shell/tabs/route-location'
import { appTabFor } from './layout/app-tab-instances'
import { groupOfSession, type SplitLayout } from './layout/split-layout'

/** Whether `section` belongs to a feature this instance has switched off. */
function isSwitchedOff(section: string, features: Features | undefined): boolean {
  if (section === CALENDAR_SECTION) return features?.calendarEnabled === false
  return section === NOTES_SECTION && features?.notesEnabled === false
}

/**
 * The workspace's rail section (plan D10, shell-section.tsx). It starts as Chats for the chat address, as the last
 * sidebar used for a page address (Notes for a Notes address; or as Consoles, Calendar or Notes, when the rail
 * outside the workspace sent the reader here for it) and then moves only when the rail picks a section: a page, a link, Back or a focus elsewhere leaves it
 * where it is. Picking Chats shows the chat list (`showChats`); picking Consoles, Calendar, Notes or an app with a panel
 * shows that sidebar, whose fold is kept here. Only a pick is kept (never the section an address opened on), so a page
 * address opens on the sidebar last picked, however the chat address was opened in between. The Calendar or Notes
 * section, kept or asked for on an instance whose calendar or Notes is off, reads as Chats.
 */
export function useWorkspaceSection(location: Location, layout: SplitLayout, showChats: () => void): ShellSection {
  const [picked, setSection] = useState(() => {
    const asked = sectionAsked(location.state)
    if (!asked) return sectionForPath(location.pathname)
    rememberSidebarSection(asked)
    return asked
  })
  const [consolesOpen, setConsolesOpen] = useState(true)
  const [calendarOpen, setCalendarOpen] = useState(true)
  const [notesOpen, setNotesOpen] = useState(true)
  // Each app's panel keeps its own fold, as the other sections do.
  const [closedPanels, setClosedPanels] = useState<readonly string[]>([])
  const { data: features } = useFeatures()
  const { apps } = useApps()
  // An app section, kept or asked for, whose app is gone, off, or has no panel, reads as Chats; before the list is read it stays.
  const appGone = isAppSection(picked) && !!apps && !apps.some((row) => row.id === appIdOfNavId(picked) && row.enabled && row.hasPanel)
  const section = isSwitchedOff(picked, features) || appGone ? CHATS_SECTION : picked
  const pick = useCallback((next: string) => {
    setSection(next)
    rememberSidebarSection(next)
    if (next === CHATS_SECTION) showChats()
    if (next === CONSOLES_SECTION) setConsolesOpen(true)
    if (next === CALENDAR_SECTION) setCalendarOpen(true)
    if (next === NOTES_SECTION) setNotesOpen(true)
    if (isAppSection(next)) setClosedPanels((closed) => closed.filter((id) => id !== next))
  }, [showChats])
  const addressOf = useCallback((href: string) => {
    const tab = routeTabFor({ pathname: href, search: '' })
    if (!tab) return href
    const app = parseCustomAppTabId(tab.tabId)
    const tabId = app ? appTabFor(layout, app.appId) : tab.tabId
    if (!tabId || !groupOfSession(layout, tabId)) return href
    return tabPath(tabId, layout.tabState[tabId]) ?? href
  }, [layout])
  const appPanelOpen = !closedPanels.includes(section)
  const setAppPanelOpen = useCallback((open: boolean) => {
    setClosedPanels((closed) => (open ? closed.filter((id) => id !== section) : closed.includes(section) ? closed : [...closed, section]))
  }, [section])
  return useMemo(() => ({ section, pick, addressOf, consolesOpen, setConsolesOpen, calendarOpen, setCalendarOpen, notesOpen, setNotesOpen, appPanelOpen, setAppPanelOpen }), [addressOf, appPanelOpen, calendarOpen, consolesOpen, notesOpen, pick, section, setAppPanelOpen])
}

/**
 * The workspace's sidebar toggle: the rail's top button and the toggle-chat-list shortcuts. It folds or opens the
 * sidebar the section shows, from a page as well: in Chats the chat list (`toggleChats`), in Consoles the consoles
 * list, in Calendar the calendar's, in Notes the note list, and the section stays.
 */
export function toggleWorkspaceSidebar(shell: ShellSection, toggleChats: () => void): void {
  if (shell.section === CONSOLES_SECTION) return shell.setConsolesOpen?.(shell.consolesOpen === false)
  if (shell.section === CALENDAR_SECTION) return shell.setCalendarOpen?.(shell.calendarOpen === false)
  if (shell.section === NOTES_SECTION) return shell.setNotesOpen?.(shell.notesOpen === false)
  if (isAppSection(shell.section)) return shell.setAppPanelOpen?.(shell.appPanelOpen === false)
  toggleChats()
}
