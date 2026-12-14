import { useCallback, useMemo, useState } from 'react'
import type { Location } from 'react-router-dom'
import { AREAS } from '@/contrib/types'
import { useContributions } from '@/contrib/use-contributions'
import { CHATS_SECTION, sectionForPath, type ShellSection } from '@/components/shell/shell-section'
import { tabPath } from '@/components/shell/tabs/registry'
import { routeTabFor } from '@/components/shell/tabs/route-location'
import { groupOfSession, type SplitLayout } from './layout/split-layout'

/**
 * The workspace's rail section (plan D10, shell-section.tsx). It starts as the section of the address the page
 * opened on and then moves only when the rail picks one: a link, Back or a focus elsewhere leaves it where it is.
 * Picking Chats shows the chat list (`showChats`).
 */
export function useWorkspaceSection(location: Location, layout: SplitLayout, showChats: () => void): ShellSection {
  const [section, setSection] = useState(() => sectionForPath(location.pathname))
  const contributed = useContributions(AREAS.routes)
  const pick = useCallback((next: string) => {
    setSection(next)
    if (next === CHATS_SECTION) showChats()
  }, [showChats])
  const addressOf = useCallback((href: string) => {
    const tab = routeTabFor({ pathname: href, search: '' }, contributed)
    if (!tab || !groupOfSession(layout, tab.tabId)) return href
    return tabPath(tab.tabId, layout.tabState[tab.tabId]) ?? href
  }, [contributed, layout])
  return useMemo(() => ({ section, pick, addressOf }), [addressOf, pick, section])
}
