import { createContext, useContext } from 'react'

/** Every tab's inner state, keyed by tab id (layout v2 `tabState`): what a page tab drawn in a pane reads its
 *  section, job or filters from, whether or not it is the tab in front. The workspace provides it. */
export const TabStateContext = createContext<Readonly<Record<string, unknown>>>({})

export function useTabState(tabId: string): unknown {
  return useContext(TabStateContext)[tabId]
}

/** What a tab drawn in a pane needs of the workspace beyond its state: which tab is in front, and a way to
 *  set its own state without moving the window (app-tab-view.tsx). The workspace provides it. */
export interface TabHost {
  focusedTabId: string | null
  setTabState: (tabId: string, state: unknown) => void
  /** Puts a tab and its pane in front (app-doc-view.tsx). */
  show?: (tabId: string) => void
  /** Keeps a preview tab: what is drawn in it was worked in. */
  keep?: (tabId: string) => void
  /** Opens a tab in a pane beside the one in front. One already open is shown where it is. */
  beside?: (tabId: string) => void
}

export const TabHostContext = createContext<TabHost | null>(null)
