import { AppView } from './app-view'

/**
 * The workspace sidebar of an app with a panel: what the rail's item shows in the column, in place of the chat list.
 * The app's `Panel` is drawn here and nothing of its code is fetched until the rail item is first pressed (FR-037).
 */
export function AppPanelSidebar({ appId }: { appId: string }) {
  return (
    <div className="flex h-full min-h-0 flex-col overflow-y-auto p-3" data-testid="app-panel" data-app-panel={appId} data-scrollable>
      <AppView appId={appId} part="panel" />
    </div>
  )
}
