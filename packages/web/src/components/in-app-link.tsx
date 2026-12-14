import type { CSSProperties, ReactNode } from "react"
import { useOpenGatewayFile } from "@/components/chat/file-open-context"
import { useOptionalNavigate } from "@/hooks/use-optional-navigate"
import { externalLinkTarget, wantsBrowserTab } from "@/lib/app-shell"
import { gatewayFileRef } from "@/lib/gateway-file"
import { appRouteHref } from "@/lib/in-app-href"

/**
 * A link in rendered text (a Todo body, a comment, a chat message). Where it points decides what a plain click does:
 *
 * - a gateway file (an attachment, a published file): the app's viewer, in a tab beside the chat or full screen;
 * - one of the app's own pages: the router, in this window, not a browser tab;
 * - anything else: a new browser tab, or the system browser in the native shell (see `externalLinkTarget`).
 *
 * Each keeps its real `href`, so a modified or middle click, a copy of the address and assistive tech all work.
 */
export function InAppLink({ href, className, style, rel, children }: {
  href: string
  className?: string
  style?: CSSProperties
  rel?: string
  children: ReactNode
}) {
  const openFile = useOpenGatewayFile()
  const navigate = useOptionalNavigate()
  const label = typeof children === "string" ? children : undefined
  const file = gatewayFileRef(href, label)
  const route = file ? null : appRouteHref(href)

  if (file) {
    return (
      <a href={href} target="_blank" rel="noopener noreferrer" className={className} style={style} onClick={(event) => { openFile(file, event) }}>
        {children}
      </a>
    )
  }
  if (route) {
    return (
      <a
        href={route}
        className={className}
        style={style}
        onClick={(event) => {
          if (!navigate || wantsBrowserTab(event)) return
          event.preventDefault()
          navigate(route)
        }}
      >
        {children}
      </a>
    )
  }
  return (
    <a href={href} target={externalLinkTarget()} rel={rel ?? "noopener noreferrer"} className={className} style={style}>
      {children}
    </a>
  )
}
