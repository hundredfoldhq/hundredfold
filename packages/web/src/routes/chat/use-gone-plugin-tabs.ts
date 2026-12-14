import { useEffect, useSyncExternalStore } from 'react'
import { useContributions } from '@/contrib/use-contributions'
import { AREAS } from '@/contrib/types'
import { goneContributionTabs } from '@/components/shell/tabs/route-location'
import { diskPluginsSettled, subscribeDiskPluginsSettled } from '@/plugins/disk-plugins'
import { groupsOf, type SplitLayout } from './layout/split-layout'

/**
 * Closes the tab of a plugin page whose plugin is gone, once the plugins have loaded: before then a stored
 * plugin tab is only waiting for its plugin, and keeps its place (spec edge cases).
 */
export function useDropGonePluginTabs(layout: SplitLayout, close: (tabId: string) => void): void {
  const contributed = useContributions(AREAS.routes)
  const settled = useSyncExternalStore(subscribeDiskPluginsSettled, diskPluginsSettled, () => true)
  useEffect(() => {
    if (!settled) return
    const tabs = groupsOf(layout).flatMap((group) => group.tabs)
    for (const tabId of goneContributionTabs(tabs, contributed)) close(tabId)
  }, [settled, layout, contributed, close])
}
