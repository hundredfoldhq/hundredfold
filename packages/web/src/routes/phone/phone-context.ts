import { createContext, useContext, type MutableRefObject } from 'react'
import type { SidebarOrder } from '@/components/chat/chat-sidebar'
import type { ReadPositions } from '@/routes/chat/read-positions'

/** What the phone's screens share for as long as the app is drawn. */
export interface PhoneAppState {
  /** Where the reader left each chat, for a screen that is built again. */
  readPositions: ReadPositions
  /** The chat last in front: a console opened from the list is linked to it. */
  lastChat: MutableRefObject<string | null>
  /** The order the chat list draws its chats in, for the next and previous commands. */
  order: MutableRefObject<SidebarOrder>
}

export const PhoneAppContext = createContext<PhoneAppState | null>(null)

export function usePhoneApp(): PhoneAppState {
  const app = useContext(PhoneAppContext)
  if (!app) throw new Error('A phone screen is drawn outside PhoneApp')
  return app
}
