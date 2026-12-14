import { useCallback, useMemo, useState } from 'react'
import type { Location } from 'react-router-dom'
import { AREAS } from '@/contrib/types'
import { useContributions } from '@/contrib/use-contributions'
import { CHATS_SECTION, CONSOLES_SECTION, rememberSidebarSection, sectionForPath, type ShellSection } from '@/components/shell/shell-section'
import { tabPath } from '@/components/shell/tabs/registry'
import { consolesAsked } from '@/components/consoles/use-phone-consoles'
import { routeTabFor } from '@/components/shell/tabs/route-location'
import { groupOfSession, type SplitLayout } from './layout/split-layout'

/**
 * The workspace's rail section (plan D10, shell-section.tsx). It starts as Chats for the chat address, as the last
 * sidebar used for a page address (or as Consoles, when the rail outside the workspace sent the reader here for it)
 * and then moves only when the rail picks Chats or Consoles: a page, a link, Back or a focus elsewhere leaves it
 * where it is. Picking Chats shows the chat list (`showChats`); picking Consoles shows the consoles list, whose
 * fold is kept here. Only a pick is kept (never the section an address opened on), so a page address opens on the
 * sidebar last picked, however the chat address was opened in between.
 */
export function useWorkspaceSection(location: Location, layout: SplitLayout, showChats: () => void): ShellSection {
  const [section, setSection] = useState(() => {
    if (!consolesAsked(location.state)) return sectionForPath(location.pathname)
    rememberSidebarSection(CONSOLES_SECTION)
    return CONSOLES_SECTION
  })
  const [consolesOpen, setConsolesOpen] = useState(true)
  const contributed = useContributions(AREAS.routes)
  const pick = useCallback((next: string) => {
    setSection(next)
    rememberSidebarSection(next)
    if (next === CHATS_SECTION) showChats()
    if (next === CONSOLES_SECTION) setConsolesOpen(true)
  }, [showChats])
  const addressOf = useCallback((href: string) => {
    const tab = routeTabFor({ pathname: href, search: '' }, contributed)
    if (!tab || !groupOfSession(layout, tab.tabId)) return href
    return tabPath(tab.tabId, layout.tabState[tab.tabId]) ?? href
  }, [contributed, layout])
  return useMemo(() => ({ section, pick, addressOf, consolesOpen, setConsolesOpen }), [addressOf, consolesOpen, pick, section])
}

/**
 * The workspace's sidebar toggle: the rail's top button and the toggle-chat-list shortcuts. It folds or opens the
 * sidebar the section shows, from a page as well: in Chats the chat list (`toggleChats`), in Consoles the consoles
 * list, and the section stays.
 */
export function toggleWorkspaceSidebar(shell: ShellSection, toggleChats: () => void): void {
  if (shell.section === CONSOLES_SECTION) return shell.setConsolesOpen?.(shell.consolesOpen === false)
  toggleChats()
}
