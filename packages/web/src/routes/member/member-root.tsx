import { Suspense } from "react"
import { SettingsProvider, DocumentTitle } from "@/routes/settings-provider"
import { GatewayProvider } from "@/hooks/use-gateway"
import { PhoneNoticesBridge, QueryInvalidationBridge, TodoMentionPrefixes } from "@/routes/client-providers"
import { Notices } from "@/components/ui/notices"
import { AskHost } from "@/components/ask-host"
import { CascadeCloseHost } from "@/routes/todos/cascade-close-host"
import { PrivateBoardMoveHost } from "@/routes/todos/private-board-move-host"
import { RouteLoading } from "@/components/route-loading"
import { AgentEmojiProvider } from "@/components/ui/agent-emoji"
import { MemberRoutes } from "./member-routes"
import { useMemberAccess } from "./use-member-access"

function MemberAccessBridge() {
  useMemberAccess()
  return null
}

/** A board member's app. Only what the shared board and Todo surfaces need to run: settings (their
 *  display preferences), the live socket (which the gateway filters to their boards) and the cache
 *  bridge that turns its frames into refetches. No apps, no operator chrome. */
export default function MemberRoot() {
  return (
    <SettingsProvider>
      <AgentEmojiProvider>
        <GatewayProvider>
          <TodoMentionPrefixes>
            <Suspense fallback={<RouteLoading />}>
              <MemberRoutes />
            </Suspense>
          </TodoMentionPrefixes>
          <DocumentTitle />
          <QueryInvalidationBridge />
          <MemberAccessBridge />
          <PhoneNoticesBridge />
          <Notices />
          <AskHost />
          <CascadeCloseHost />
          <PrivateBoardMoveHost />
        </GatewayProvider>
      </AgentEmojiProvider>
    </SettingsProvider>
  )
}
