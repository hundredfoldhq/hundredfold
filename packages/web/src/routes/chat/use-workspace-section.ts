import { useCallback, useMemo, useState } from 'react'
import type { Location } from 'react-router-dom'
import { AREAS } from '@/contrib/types'
import { useContributions } from '@/contrib/use-contributions'
import { CHATS_SECTION, CONSOLES_SECTION, sectionForPath, type ShellSection } from '@/components/shell/shell-section'
import { tabPath } from '@/components/shell/tabs/registry'
import { routeTabFor } from '@/components/shell/tabs/route-location'
import { groupOfSession, type SplitLayout } from './layout/split-layout'

/**
 * The workspace's rail section (plan D10, shell-section.tsx). It starts as the section of the address the page
 * opened on (or Consoles, when the rail outside the workspace sent the reader here for it) and then moves only
 * when the rail picks one: a link, Back or a focus elsewhere leaves it where it is. Picking Chats shows the chat
 * list (`showChats`); picking Consoles shows the consoles list, whose fold is kept here.
 */
export function useWorkspaceSection(location: Location, layout: SplitLayout, showChats: () => void): ShellSection {
  const [section, setSection] = useState(() => (consolesAsked(location.state) ? CONSOLES_SECTION : sectionForPath(location.pathname)))
  const [consolesOpen, setConsolesOpen] = useState(true)
  const contributed = useContributions(AREAS.routes)
  const pick = useCallback((next: string) => {
    setSection(next)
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
 * The workspace's sidebar toggle: the rail's top button and the toggle-chat-list shortcuts. In Chats it folds or
 * opens the chat list (`toggleChats`); in Consoles it folds or opens the consoles list and the section stays; from a
 * page, which has no sidebar, it goes back to Chats.
 */
export function toggleWorkspaceSidebar(shell: ShellSection, toggleChats: () => void): void {
  if (shell.section === CHATS_SECTION) return toggleChats()
  if (shell.section === CONSOLES_SECTION) return shell.setConsolesOpen?.(shell.consolesOpen === false)
  shell.pick(CHATS_SECTION)
}

function consolesAsked(state: unknown): boolean {
  return (state as { section?: unknown } | null)?.section === CONSOLES_SECTION
}
