import { createContext } from 'react'

/** Whether a phone draws its strip of tabs over the tab in front, and nothing else: a tab that heads itself then has that
 *  much less height to do it in (phone-workspace.tsx). */
export const UnderStripContext = createContext(false)
