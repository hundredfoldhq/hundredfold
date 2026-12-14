import { createContext, useContext, type ReactNode } from 'react'

const InTabContext = createContext(false)

/**
 * Marks a page body drawn inside a tab. The page keeps its own wrapper (`PageLayout`), which inside a tab draws
 * no frame of its own: the rail, the status bar and the tab bar are the workspace's, drawn once around every
 * pane, so a page shown as a tab brings only its body.
 */
export function InTab({ children }: { children: ReactNode }) {
  return <InTabContext.Provider value>{children}</InTabContext.Provider>
}

export function useInTab(): boolean {
  return useContext(InTabContext)
}
