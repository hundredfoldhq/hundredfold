import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { GatewayEvent } from '@hundredfold/gateway-events'
import { useGateway } from '@/hooks/use-gateway'
import { hostNotificationSink } from './sdk/host-bridge'
import { refreshAllAppIcons, refreshAppIcon } from './app-icon'
import { APPS_KEY } from './use-apps'

/**
 * What the gateway says of apps (research R13). The two events are written out here by name because they live in the
 * gateway-events package's payload table, which this view reads loosely: a frame it does not know is not an error.
 */
export const APPS_CHANGED = 'apps:changed'
export const APP_NOTICE = 'app:notice'

type AppFrame = { event: string; payload?: unknown }

const LEVELS = new Set(['info', 'warning', 'error'])

/** `ctx.host.notify` from an app's code reaches the same surface a plugin's did. */
export function deliverAppNotice(payload: unknown): void {
  const { appId, message, level } = (payload ?? {}) as { appId?: unknown; message?: unknown; level?: unknown }
  if (typeof message !== 'string' || !message) return
  const sink = hostNotificationSink()
  const noticeLevel = typeof level === 'string' && LEVELS.has(level) ? (level as 'info' | 'warning' | 'error') : 'info'
  if (!sink) {
    console.warn(`[apps] no notification surface is mounted; dropping ${noticeLevel} from ${String(appId)}: ${message}`)
    return
  }
  try {
    sink({ title: message, level: noticeLevel })
  } catch (error) {
    console.error(`[apps] the notification surface threw on ${noticeLevel} from ${String(appId)}: ${message}`, error)
  }
}

/**
 * Renders nothing. On `apps:changed` (a scan, a build, enable, disable or an error) the list is read again, and every
 * view reads its row from it: one whose `build` changed imports the new build and remounts. A reconnect reads it too,
 * because an event that fired while the socket was down is one nobody will resend.
 */
export function AppsBridge() {
  const { connected, subscribe } = useGateway()
  const queryClient = useQueryClient()

  useEffect(() => {
    if (connected) void queryClient.invalidateQueries({ queryKey: APPS_KEY })
  }, [connected, queryClient])

  useEffect(
    () =>
      subscribe((frame: GatewayEvent) => {
        const { event, payload } = frame as unknown as AppFrame
        if (event === APPS_CHANGED) {
          const id = (payload as { id?: unknown } | undefined)?.id
          if (typeof id === 'string') refreshAppIcon(id)
          else refreshAllAppIcons()
          void queryClient.invalidateQueries({ queryKey: APPS_KEY })
        } else if (event === APP_NOTICE) {
          deliverAppNotice(payload)
        }
      }),
    [subscribe, queryClient],
  )

  return null
}
