import { useContext, type KeyboardEvent, type PointerEvent } from 'react'
import { InTab } from '@/components/shell/in-tab'
import { TabHostContext, useTabState } from '@/components/shell/tabs/tab-state'
import { AppView } from './app-view'
import { parseCustomAppTabId } from './app-tabs'

/**
 * A custom app's full view as a tab body: the tab's state is the path below the app's address.
 *
 * An app may have several tabs open, and its links and `openTab` name only the app, so they go to the tab in front. A
 * pane takes focus as a click bubbles, after what was pressed has run: the tab comes in front on the press instead, so
 * that what is pressed in it moves it, and not another tab of the app.
 */
export default function AppDocView({ tabId }: { tabId: string }) {
  const ref = parseCustomAppTabId(tabId)
  const state = useTabState(tabId) as { path?: unknown } | undefined
  const host = useContext(TabHostContext)
  if (!ref) return null
  const path = typeof state?.path === 'string' && state.path.startsWith('/') ? state.path : '/'
  const comeForward = () => {
    if (host && host.focusedTabId !== tabId) host.show?.(tabId)
  }
  const onPointerDown = (event: PointerEvent) => { if (event.button === 0) comeForward() }
  const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Enter' || event.key === ' ') comeForward() }
  return (
    <InTab>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4" data-scrollable data-app-view={ref.appId} onPointerDownCapture={onPointerDown} onKeyDownCapture={onKeyDown}>
        <AppView appId={ref.appId} part="page" path={path} />
      </div>
    </InTab>
  )
}
