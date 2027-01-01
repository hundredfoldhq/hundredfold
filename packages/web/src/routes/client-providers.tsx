
import { lazy, Suspense, useEffect, type ReactNode } from "react"
import { QueryClientProvider, useQueryClient } from '@tanstack/react-query'
import { queryClient } from '@/lib/query-client'
import { ThemeProvider } from "@/routes/providers"
import { SettingsProvider, DocumentTitle } from "@/routes/settings-provider"
import { useQueryInvalidation } from '@/hooks/use-query-invalidation'
import { prefetchSessions } from '@/hooks/use-sessions'
import { usePhoneNotices } from '@/hooks/use-phone-notices'
import { BrandFavicon } from '@/components/brand-favicon'
import { GatewayProvider } from '@/hooks/use-gateway'
import { AuthGate, AuthProvider, useAuth } from "@/routes/auth-provider"
import { TimeZoneProvider } from "@/hooks/use-time-zone"
import { RouteLoading } from "@/components/route-loading"
import { opensOnCalendar } from "@/components/shell/shell-section"
import { warmCalendar } from "@/hooks/use-calendar-warm"
import { calendarEnabledRead } from "@/routes/todos/task-page/schedule/use-calendar-enabled"
import { TodoPrefixContext } from "@/components/chat/todo-prefix-context"
import { useTodoPrefixes } from "@/hooks/use-todo-prefixes"
import { Notices } from "@/components/ui/notices"
import { LiveCallHost } from "@/components/voice/live-call-bar"
import { AskHost } from "@/components/ask-host"
import { CascadeCloseHost } from "@/routes/todos/cascade-close-host"
import { PrivateBoardMoveHost } from "@/routes/todos/private-board-move-host"
import { AgentEmojiProvider } from "@/components/ui/agent-emoji"
import { PageHostBridge } from "@/apps/sdk/page-host-bridge"
import { AppsBridge } from "@/apps/apps-bridge"
import { AppPaletteCommands } from "@/apps/palette-commands"

// A board member's whole app, loaded only for one: the operator's bundle never carries it.
const MemberRoot = lazy(() => import("@/routes/member/member-root"))

// A held Enter or Space never answers what focus moved to under it, on any screen. Fetched at once, off the first load.
void import("@/lib/held-key").then((held) => held.guardHeldKeys()).catch(() => {})

export function QueryInvalidationBridge() {
  useQueryInvalidation()
  return null
}

/** Keeps the phone's own calendar notifications in step with the calendar (the mobile shell only; nothing elsewhere). */
export function PhoneNoticesBridge() {
  usePhoneNotices()
  return null
}

/** Asks for what the page opens on as soon as the reader is known, ahead of the dozen reads the workspace makes once its code has
 *  come: the calendar where it is drawn, whether it is on at all, which a Todo's page waits for, and the sessions list, which the chat list shows and no tab is restored without. The
 *  gateway answers one at a time, in the order it is asked: the list is by far its longest answer, so it goes after the small
 *  reads this same commit makes, and not in front of them. */
export function FirstReadsBridge() {
  const qc = useQueryClient()
  useEffect(() => {
    if (opensOnCalendar(window.location.pathname)) warmCalendar()
    void qc.prefetchQuery(calendarEnabledRead)
    const list = setTimeout(() => void prefetchSessions(qc))
    return () => clearTimeout(list)
  }, [qc])
  return null
}

/** Which 3-letter prefixes name a live board, app-wide: a Todo id reads as a
 *  mention in a chat message, a Todo body, and a comment alike, so the answer
 *  cannot belong to one route. */
export function TodoMentionPrefixes({ children }: { children: ReactNode }) {
  const prefixes = useTodoPrefixes()
  return <TodoPrefixContext.Provider value={prefixes}>{children}</TodoPrefixContext.Provider>
}

function OperatorProviders({ children }: { children: ReactNode }) {
  return (
    <SettingsProvider>
      <AgentEmojiProvider>
        <GatewayProvider>
          {/* First, so that the calendar's reads are ahead of every other. */}
          <FirstReadsBridge />
          <TodoMentionPrefixes>{children}</TodoMentionPrefixes>
          <DocumentTitle />
          <BrandFavicon />
          <QueryInvalidationBridge />
          <PhoneNoticesBridge />
          {/* Before the host bridge, so the sink is registered by the
              time a frame can route into it. */}
          <Notices />
          <AskHost />
          {/* Here rather than in a page: a voice call carries on as the reader moves about. */}
          <LiveCallHost />
          <CascadeCloseHost />
          <PrivateBoardMoveHost />
          <PageHostBridge />
          <AppsBridge />
          <AppPaletteCommands />
        </GatewayProvider>
      </AgentEmojiProvider>
    </SettingsProvider>
  )
}

/** A signed-in board member gets their own app, not the operator's routes under a different guard:
 *  nothing of the operator's shell (its nav, apps, settings) is mounted for them. */
function SignedIn({ children }: { children: ReactNode }) {
  const { principal } = useAuth()
  if (principal?.kind === "member") {
    return (
      <Suspense fallback={<RouteLoading />}>
        <MemberRoot />
      </Suspense>
    )
  }
  return <OperatorProviders>{children}</OperatorProviders>
}

export function ClientProviders({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        <AuthProvider>
          <AuthGate>
            <TimeZoneProvider>
              <SignedIn>{children}</SignedIn>
            </TimeZoneProvider>
          </AuthGate>
        </AuthProvider>
      </ThemeProvider>
    </QueryClientProvider>
  )
}
