import { createContext, createElement, useContext, type AnchorHTMLAttributes, type MouseEvent, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { hostNavigator } from './host-bridge'
import { appPath } from '../types'

/**
 * What an app's page knows of where it is drawn: which app, and the path below `/apps/<id>` its full view is at. The
 * view provides it; `AppLink` and `useAppPath` read it. `openTab` runs outside a render, so each app is handed its own
 * (`createPageApi`).
 */
export interface AppViewContextValue {
  appId: string
  /** The path below the app's address; `/` at the top. */
  path: string
}

const AppViewContext = createContext<AppViewContextValue | null>(null)

export function AppViewProvider({ value, children }: { value: AppViewContextValue; children: ReactNode }) {
  return createElement(AppViewContext.Provider, { value }, children)
}

export function useAppViewContext(): AppViewContextValue | null {
  return useContext(AppViewContext)
}

/** In the full view: the path below `/apps/<id>`, `/` at the top. */
export function useAppPath(): string {
  return useContext(AppViewContext)?.path ?? '/'
}

/** Opens or focuses the app's tab at `path`: the workspace turns the address into the tab. */
function openAppTab(appId: string, path?: string): void {
  const navigate = hostNavigator()
  if (!navigate) {
    console.warn(`[apps] ${appId} asked to open its tab before the dashboard had mounted`)
    return
  }
  navigate(appPath(appId, path))
}

function plainPrimaryClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
}

type AppLinkProps = AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }

/** The `AppLink` and `openTab` of one app. `AppLink` takes the app from the view it is drawn in when it can. */
export function createPageApi(appId: string) {
  function AppLink({ to, onClick, children, ...rest }: AppLinkProps) {
    const inView = useContext(AppViewContext)
    const id = inView?.appId ?? appId
    return createElement(
      'a',
      {
        ...rest,
        // A link by default; a class of the app's own, or a `Button asChild` around it, takes its place.
        className: cn('app-link', rest.className),
        href: appPath(id, to),
        onClick: (event: MouseEvent<HTMLAnchorElement>) => {
          onClick?.(event)
          if (event.defaultPrevented || !plainPrimaryClick(event) || (rest.target && rest.target !== '_self')) return
          event.preventDefault()
          openAppTab(id, to)
        },
      },
      children,
    )
  }
  return { AppLink, openTab: (path?: string) => openAppTab(appId, path) }
}
