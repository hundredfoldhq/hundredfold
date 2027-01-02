import { useCallback, useEffect, useMemo, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import type { GatewayEvent } from '@hundredfold/gateway-events'
import type { SidebarOrder } from '@/components/chat/chat-sidebar'
import { preloadCommonViews } from '@/components/chat/doc-view'
import { PageLayout } from '@/components/page-layout'
import { phoneBackDriver, phoneStage } from '@/components/phone-stack/back-driver'
import { PhoneStack } from '@/components/phone-stack/phone-stack'
import { screenTitle } from '@/components/phone-stack/screen-title'
import type { Screen } from '@/components/phone-stack/stack'
import { useIdlePreload } from '@/components/ui/lazy-overlay'
import { useGateway } from '@/hooks/use-gateway'
import { invalidateLiveSessionSnapshot } from '@/hooks/use-live-session'
import { useNavigationFeatures } from '@/hooks/use-navigation-features'
import { useSessions } from '@/hooks/use-sessions'
import { useRegisterCommands } from '@/lib/commands'
import { switchedPages } from '@/lib/nav'
import { useNavigation } from '@/lib/use-navigation'
import { installAndroidBack } from '@/platform/android-back'
import { newChatTabId } from '@/routes/chat/layout/core-tab-ids'
import { createReadPositions } from '@/routes/chat/read-positions'
import { PhoneAppContext, type PhoneAppState } from './phone-context'
import { PhoneOpeners } from './phone-openers'
import { ScreenContent } from './screen-content'
import { usePhoneLifecycle } from './use-phone-lifecycle'

/** Android's Back drives the stage while one is on the page (specs/025-phone-screens/design.md, "Android"). */
function useAndroidBack() {
  useEffect(() => installAndroidBack({
    start: (edge) => phoneBackDriver()?.start(edge) ?? false,
    progress: (fraction, x) => phoneBackDriver()?.progress(fraction, x),
    cancel: () => phoneBackDriver()?.cancel(),
    commit: () => phoneBackDriver()?.commit() ?? false,
  }), [])
}

/** A chat deleted or archived from anywhere leaves its screens, mounted or not. */
function useSessionEvents() {
  const { subscribe } = useGateway()
  const { closeArchivedSession } = usePhoneLifecycle()
  useEffect(() => subscribe((frame: GatewayEvent) => {
    const sessionId = (frame.payload as { sessionId?: string } | undefined)?.sessionId
    if (!sessionId) return
    if (frame.event === 'session:archived') closeArchivedSession(sessionId)
    else if (frame.event === 'session:deleted') phoneStage()?.goneView(sessionId)
    else if (frame.event !== 'session:started' && frame.event !== 'session:completed' && frame.event !== 'session:stopped' && frame.event !== 'session:updated') return
    // A session that changed while no pane was mounted for it is read afresh on the next visit.
    invalidateLiveSessionSnapshot(sessionId)
  }), [closeArchivedSession, subscribe])
}

function AppEffects() {
  const navigate = useNavigate()
  useAndroidBack()
  useSessionEvents()
  useIdlePreload(preloadCommonViews)
  useRegisterCommands({
    'new-chat': { run: () => void navigate('/', { state: { screen: newChatTabId({ serial: 0, employee: null }) } }) },
  })
  return null
}

/** What a back control calls the screen it leads to: a chat by its title. */
function useScreenTitles(): (screen: Screen) => string {
  const sessions = useSessions().data
  return useCallback((screen) => {
    const title = sessions?.find((session) => String(session.id ?? '') === screen.view)?.title
    return typeof title === 'string' && title ? title : screenTitle(screen)
  }, [sessions])
}

function useAppState(): PhoneAppState {
  const lastChat = useRef<string | null>(null)
  const order = useRef<SidebarOrder>({ sessionIds: [], employeeNames: [], employeeSessionMap: {} })
  return useMemo(() => ({ readPositions: createReadPositions(), lastChat, order }), [])
}

/** The app at phone width: a stack of screens over the browser's history. */
export default function PhoneApp() {
  const features = useNavigationFeatures()
  const { mobileItems } = useNavigation(features.notesEnabled, features.calendarEnabled, switchedPages(features))
  const barItems = useMemo(() => mobileItems.map((item) => item.href), [mobileItems])
  const app = useAppState()
  const titleOf = useScreenTitles()
  return (
    <PageLayout chromeless>
      <PhoneAppContext.Provider value={app}>
        <PhoneStack barItems={barItems} titleOf={titleOf}>
          <PhoneOpeners>
            <ScreenContent />
          </PhoneOpeners>
        </PhoneStack>
        <AppEffects />
      </PhoneAppContext.Provider>
    </PageLayout>
  )
}
