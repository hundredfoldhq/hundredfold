import { createContext, useContext } from 'react'

/** Every tab's inner state, keyed by tab id (layout v2 `tabState`): what a page tab drawn in a pane reads its
 *  section, job or filters from, whether or not it is the tab in front. The workspace provides it. */
export const TabStateContext = createContext<Readonly<Record<string, unknown>>>({})

export function useTabState(tabId: string): unknown {
  return useContext(TabStateContext)[tabId]
}
