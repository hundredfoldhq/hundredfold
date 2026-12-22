import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import type { GatewayEvent, GatewayEventMap } from '@hundredfold/gateway-events'
import { useGateway } from '@/hooks/use-gateway'
import { hostNotificationSink } from './sdk/host-bridge'
import { refreshAllAppIcons, refreshAppIcon } from './app-icon'
import { APPS_KEY } from './use-apps'

/** `ctx.host.notify` from an app's code reaches the same surface as the page's own `host.notify`. */
export function deliverAppNotice({ appId, message, level }: GatewayEventMap['app:notice']): void {
  if (!message) return
  const sink = hostNotificationSink()
  if (!sink) {
    console.warn(`[apps] no notification surface is mounted; dropping ${level} from ${String(appId)}: ${message}`)
    return
  }
  try {
    sink({ title: message, level })
  } catch (error) {
    console.error(`[apps] the notification surface threw on ${level} from ${String(appId)}: ${message}`, error)
  }
}

/**
 * Renders nothing. On `apps:changed` (a scan, a build, enable, disable or an error) the list is read again, and every
 * view reads its row from it: one whose `build` changed imports the new build and remounts. A reconnect reads it and
 * the icons again, because an event that fired while the socket was down is one nobody will resend.
 */
export function AppsBridge() {
  const { connected, subscribe } = useGateway()
  const queryClient = useQueryClient()

  useEffect(() => {
    if (connected) void queryClient.invalidateQueries({ queryKey: APPS_KEY }).then(refreshAllAppIcons)
  }, [connected, queryClient])

  useEffect(
    () =>
      subscribe((frame: GatewayEvent) => {
        if (frame.event === 'apps:changed') {
          const { id } = frame.payload
          // The icons after the list: an app just turned off must not have its file asked for.
          void queryClient.invalidateQueries({ queryKey: APPS_KEY }).then(() => (id ? refreshAppIcon(id) : refreshAllAppIcons()))
        } else if (frame.event === 'app:notice') {
          deliverAppNotice(frame.payload)
        }
      }),
    [subscribe, queryClient],
  )

  return null
}
