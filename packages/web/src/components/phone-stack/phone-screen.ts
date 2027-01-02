/* The screen a component is drawn in. On its own so that what only asks about it does not load the stack. */
import { createContext, useContext } from 'react'

/** What a screen knows of its place in the stack. */
export interface PhoneScreen {
  /** Nothing covers it. */
  top: boolean
  /** How many screens are under it; 0 is the bottom screen, which has no back control. */
  depth: number
  back: () => void
  /** What back leads to. */
  backLabel: string
  /** What the screen showed was deleted. */
  gone: () => void
}

export const PhoneScreenContext = createContext<PhoneScreen | null>(null)

/** Whether the screen's header carries the back control, so that a page draws none of its own. */
export function useHeaderHasBack(): boolean {
  return (useContext(PhoneScreenContext)?.depth ?? 0) > 0
}

/** The screen this is drawn in, or null outside the phone's stack. */
export function usePhoneScreen(): PhoneScreen | null {
  return useContext(PhoneScreenContext)
}
