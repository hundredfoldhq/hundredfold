import { useEffect, useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useContributions } from '@/contrib/use-contributions'
import { AREAS } from '@/contrib/types'
import { authFetch } from '@/lib/auth'
import { parseAppTabId } from '@/components/shell/tabs/app-tabs'
import { goneContributionTabs, type InstalledPlugin } from '@/components/shell/tabs/route-location'
import { groupsOf, type SplitLayout } from './layout/split-layout'

/** The key Settings → Plugins reads the same list under (routes/settings/plugins/inventory.ts), so the two share it. */
const PLUGIN_INVENTORY_KEY = ['plugin-inventory'] as const

/** `GET /api/plugins`: every installed plugin, disabled and broken ones included. */
async function readInstalledPlugins(): Promise<InstalledPlugin[]> {
  const response = await authFetch('/api/plugins')
  if (!response.ok) throw new Error(`the gateway answered ${response.status}`)
  const body = (await response.json()) as { inventory?: InstalledPlugin[] }
  return body.inventory ?? []
}

/**
 * Closes the tab of a plugin page whose plugin is gone: one the gateway's plugin list no longer names, or names
 * disabled. Until that list has been read a stored plugin tab keeps its place, as it does while its plugin
 * loads or while its page is hidden (spec edge cases). The list is asked for only while a plugin page is open.
 */
export function useDropGonePluginTabs(layout: SplitLayout, close: (tabId: string) => void): void {
  const contributed = useContributions(AREAS.routes)
  const tabs = useMemo(() => groupsOf(layout).flatMap((group) => group.tabs), [layout])
  const holdsPluginPage = tabs.some((tabId) => parseAppTabId(tabId)?.page === 'contrib')
  const { data: installed } = useQuery({ queryKey: PLUGIN_INVENTORY_KEY, queryFn: readInstalledPlugins, enabled: holdsPluginPage })
  useEffect(() => {
    for (const tabId of goneContributionTabs(tabs, contributed, installed)) close(tabId)
  }, [tabs, contributed, installed, close])
}
