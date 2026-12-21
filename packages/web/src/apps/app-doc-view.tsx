import { InTab } from '@/components/shell/in-tab'
import { useTabState } from '@/components/shell/tabs/tab-state'
import { AppView } from './app-view'
import { parseCustomAppTabId } from './app-tabs'

/** A custom app's full view as a tab body: the tab's state is the path below the app's address. */
export default function AppDocView({ tabId }: { tabId: string }) {
  const ref = parseCustomAppTabId(tabId)
  const state = useTabState(tabId) as { path?: unknown } | undefined
  if (!ref) return null
  const path = typeof state?.path === 'string' && state.path.startsWith('/') ? state.path : '/'
  return (
    <InTab>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4" data-scrollable data-app-view={ref.appId}>
        <AppView appId={ref.appId} part="page" path={path} />
      </div>
    </InTab>
  )
}
