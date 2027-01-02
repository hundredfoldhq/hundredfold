import { useCallback, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { sessionPath } from '@/components/chat/chat-route-helpers'
import { ChatSidebar, type SidebarOrder } from '@/components/chat/chat-sidebar'
import { MobileTabBar } from '@/components/chat/mobile-tab-bar'
import { ConsolesSidebar } from '@/components/consoles/consoles-sidebar'
import type { SessionDeleteOptions } from '@/components/chat/pane-session-actions'
import { phoneStage } from '@/components/phone-stack/back-driver'
import { usePhoneScreen } from '@/components/phone-stack/phone-screen'
import { queryKeys } from '@/lib/query-keys'
import { useRegisterCommands } from '@/lib/commands'
import { newChatTabId } from '@/routes/chat/layout/core-tab-ids'
import { usePhoneApp } from './phone-context'
import { PhoneNavBar, UNDER_NAV_BAR } from './phone-nav-bar'
import { usePhoneLifecycle } from './use-phone-lifecycle'

function ChatList() {
  const { order } = usePhoneApp()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const lifecycle = usePhoneLifecycle()
  const open = useCallback((id: string) => void navigate(sessionPath(id)), [navigate])
  const newChat = useCallback(() => void navigate('/', { state: { screen: newChatTabId({ serial: 0, employee: null }) } }), [navigate])
  const contact = useCallback((name: string) => void navigate(`/?employee=${encodeURIComponent(name)}`), [navigate])
  const duplicated = useCallback(() => void qc.invalidateQueries({ queryKey: queryKeys.sessions.all }), [qc])
  const removed = useCallback((ids: string[]) => { for (const id of ids) phoneStage()?.goneView(id) }, [])
  const ordered = useCallback((next: SidebarOrder) => { order.current = next }, [order])
  return (
    <ChatSidebar
      variant="mobile"
      // Nothing is selected on a list: a chat is marked read by its own screen.
      selectedId={null}
      onSelect={open}
      onNewChat={newChat}
      onDelete={lifecycle.deleteSession}
      onArchive={lifecycle.archiveSession}
      onUnarchive={lifecycle.unarchiveSession}
      onDuplicate={duplicated}
      onContactEmployee={contact}
      onSessionsRemoved={removed}
      onOrderComputed={ordered}
    />
  )
}

function ConsoleList() {
  const { lastChat } = usePhoneApp()
  const lifecycle = usePhoneLifecycle()
  // A console opened from here is linked to the chat the reader came from.
  const chatId = useRef(lastChat.current).current
  const remove = useCallback((id: string, options: SessionDeleteOptions) => void lifecycle.deleteSession(id, options), [lifecycle.deleteSession])
  return <ConsolesSidebar phone chatId={chatId} onDelete={remove} />
}

/** The keys a list answers to. */
function ListCommands() {
  const navigate = useNavigate()
  const { order } = usePhoneApp()
  useRegisterCommands({
    'next-session': { run: () => { const first = order.current.sessionIds[0]; if (first) void navigate(sessionPath(first)) } },
    'next-employee': {
      run: () => {
        const { employeeNames, employeeSessionMap } = order.current
        const first = employeeSessionMap[employeeNames[0] ?? '']?.[0]
        if (first) void navigate(sessionPath(first))
      },
    },
  })
  return null
}

/** The chat list, or the consoles list: the bottom screen wears the bottom bar, a pushed one the header. */
export function ListScreen({ consoles }: { consoles: boolean }) {
  const screen = usePhoneScreen()!
  const pushed = screen.depth > 0
  return (
    <div data-shell="sheet" className="flex h-full min-h-0 flex-col">
      {pushed ? <PhoneNavBar title={null} compose={false} /> : null}
      <div className={pushed ? `flex min-h-0 flex-1 flex-col ${UNDER_NAV_BAR}` : 'flex min-h-0 flex-1 flex-col'}>
        {/* Under a header the safe area is the header's. */}
        <div className={pushed ? 'min-h-0 flex-1 overflow-hidden [--safe-top:0px]' : 'min-h-0 flex-1 overflow-hidden'}>
          {consoles ? <ConsoleList /> : <ChatList />}
        </div>
      </div>
      {pushed ? null : <MobileTabBar swaps showing={consoles ? 'consoles' : undefined} />}
      {screen.top ? <ListCommands /> : null}
    </div>
  )
}
