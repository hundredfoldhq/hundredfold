import { useEffect, useState, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { gatewayTransport } from '@/lib/gateway-transport'
import { openExternal } from '@/platform'
import { appPath } from './types'
import { appDirectoryLoaded, useAppRow } from './directory'
import { loadAppModule, type AppModule } from './loader'
import { appsBlockedHere, appsRunInFrame } from './native-block'
import { FramedAppView } from './frame/framed-app-view'
import { sharedStoreFor } from './shared-store'
import type { AppRow } from './types'
import { useApps } from './use-apps'
import { AppBody, Notice, type AppPart } from './view-parts'

/**
 * An app's page or panel, drawn from its row and its browser half.
 *
 * The browser half is fetched when this first mounts for a build (FR-037) and not before, so an app nobody opens costs
 * a row in a list. When the row's `build` changes (an edit), the new build is imported in the background and the view
 * remounts on it; the shared data it reads lives in the store, so the remounted view comes back with its state (SC-002).
 * A throw in the app's component stays in its boundary, with a Retry; an app whose row went to `error` shows its error
 * in the same place.
 */
export type { AppPart }

interface Loaded {
  appId: string
  build: string | undefined
  module?: AppModule
  error?: string
}

/** The module for `build`, fetched once opened. The module of the build before stays up until the new one is in. */
function useAppModule(appId: string, build: string | undefined, runnable: boolean): Loaded | null {
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  useEffect(() => {
    if (!runnable) return
    let current = true
    loadAppModule(appId, build).then(
      (module) => current && setLoaded({ appId, build, module }),
      (error: unknown) => current && setLoaded({ appId, build, error: error instanceof Error ? error.message : String(error) }),
    )
    return () => {
      current = false
    }
  }, [appId, build, runnable])
  // A view that moved to another app must not draw the last one's module under it while its own is fetched.
  return loaded?.appId === appId ? loaded : null
}

/** What stands in for the view while there is none to draw: the row says the app is off, failed, or is not there. */
function standIn(appId: string, row: AppRow | undefined, waiting: boolean): ReactNode | null {
  if (!row) {
    return waiting
      ? <Notice testId="app-loading" title="Loading…" />
      : <Notice testId="app-missing" title="This app is not installed">There is no app called {appId} in this instance.</Notice>
  }
  const name = row.name || appId
  if (!row.enabled) {
    return <Notice testId="app-disabled" title={`${name} is off`}><Link className="underline" to="/settings/apps">Turn it on in Settings</Link></Notice>
  }
  if (row.status === 'error') {
    return <Notice testId="app-error" tone="error" title={`${name} could not load`}>{row.error ?? 'The gateway reported an error loading this app.'}</Notice>
  }
  return null
}

function loadedStandIn(name: string, loaded: Loaded | null): ReactNode | null {
  if (!loaded) return <Notice testId="app-loading" title="Loading…" />
  if (loaded.error || !loaded.module) return <Notice testId="app-error" tone="error" title={`${name} could not load`}>{loaded.error}</Notice>
  return null
}

function NativeShellNotice({ appId, path }: { appId: string; path: string }) {
  return (
    <Notice testId="app-native-shell" title="Apps don't run in the installed app yet.">
      <Button variant="secondary" onClick={() => void openExternal(gatewayTransport().httpUrl(appPath(appId, path)))}>Open in the browser</Button>
    </Notice>
  )
}

/** The row for an app, and the module of the build it names once the app is on and loaded. */
function useAppRuntime(appId: string) {
  const row = useAppRow(appId)
  // In an installed app the app's code and its data live in the frame, so the dashboard loads and holds neither.
  const runnable = !!row && row.enabled && row.status === 'ok' && !appsBlockedHere() && !appsRunInFrame()
  const loaded = useAppModule(appId, row?.build, runnable)
  // Open while the view is: the store keeps its copy between views, but only an open socket keeps the copy current.
  useEffect(() => (runnable ? sharedStoreFor(appId).acquire() : undefined), [appId, runnable])
  return { row, loaded }
}

/** The installed app's answer, or null in a browser: the app's own frame, or the way to a browser where there is none. */
function nativeView(view: { appId: string; part: AppPart; path: string; build: string | undefined; name: string }): ReactNode | null {
  if (appsBlockedHere()) return <NativeShellNotice appId={view.appId} path={view.path} />
  return appsRunInFrame() ? <FramedAppView {...view} /> : null
}

export function AppView({ appId, part, path = '/' }: { appId: string; part: AppPart; path?: string }) {
  const { isLoading } = useApps()
  const { row, loaded } = useAppRuntime(appId)
  const name = row?.name || appId
  const notice = standIn(appId, row, isLoading && !appDirectoryLoaded())
  if (notice) return notice
  const native = nativeView({ appId, part, path, build: row?.build, name })
  if (native) return native
  const pending = loadedStandIn(name, loaded)
  if (pending || !loaded) return pending
  return <AppBody appId={appId} part={part} path={path} loaded={loaded} name={name} />
}
