import { Suspense, useEffect, useState, type ComponentType, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ContribBoundary } from '@/contrib/boundary'
import { Button } from '@/components/ui/button'
import { isNativeShell } from '@/lib/app-shell'
import { gatewayTransport } from '@/lib/gateway-transport'
import { openExternal } from '@/platform'
import { TriangleAlert } from '@/components/ui/icon'
import { appPath } from './types'
import { appDirectoryLoaded, useAppRow } from './directory'
import { loadAppModule, type AppModule } from './loader'
import { AppViewProvider } from './sdk/page'
import { sharedStoreFor } from './shared-store'
import type { AppRow } from './types'
import { useApps } from './use-apps'

/**
 * An app's page or panel, drawn from its row and its browser half.
 *
 * The browser half is fetched when this first mounts for a build (FR-037) and not before, so an app nobody opens costs
 * a row in a list. When the row's `build` changes (an edit), the new build is imported in the background and the view
 * remounts on it; the shared data it reads lives in the store, so the remounted view comes back with its state (SC-002).
 * A throw in the app's component stays in its boundary, with a Retry; an app whose row went to `error` shows its error
 * in the same place.
 */
export type AppPart = 'page' | 'panel'

function Notice({ title, children, tone = 'neutral', testId }: { title: string; children?: ReactNode; tone?: 'neutral' | 'error'; testId: string }) {
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} data-testid={testId} className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-[length:var(--text-subheadline)] text-[var(--text-secondary)]">
      {tone === 'error' ? <TriangleAlert size={20} className="text-[var(--system-red)]" aria-hidden /> : null}
      <div className="font-[var(--weight-medium)] text-[var(--text-primary)]">{title}</div>
      {children ? <div className="max-w-[48ch] whitespace-pre-wrap break-words">{children}</div> : null}
    </div>
  )
}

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

/** A function or class, or what `memo`, `forwardRef` and `lazy` return: an object React knows by its `$$typeof`. */
function isComponent(value: unknown): value is ComponentType {
  return typeof value === 'function' || (typeof value === 'object' && value !== null && '$$typeof' in value)
}

function componentOf(module: AppModule, part: AppPart): ComponentType | null {
  const pick = (name: string) => (isComponent(module[name]) ? (module[name] as ComponentType) : null)
  // An app with a panel and no full view has the panel in a tab, and on a phone.
  return part === 'panel' ? pick('Panel') : pick('default') ?? pick('Panel')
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

/**
 * The installed app's content policy refuses the `blob:` modules an app's page is loaded from, so a view cannot run
 * there. This is the one place that knows it: remove it, and `NATIVE_SHELL_BLOCKS_APPS`, when the shell allows app code.
 */
const NATIVE_SHELL_BLOCKS_APPS = true

function blockedHere(): boolean {
  return NATIVE_SHELL_BLOCKS_APPS && isNativeShell()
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
  const runnable = !!row && row.enabled && row.status === 'ok' && !blockedHere()
  const loaded = useAppModule(appId, row?.build, runnable)
  // Open while the view is: the store keeps its copy between views, but only an open socket keeps the copy current.
  useEffect(() => (runnable ? sharedStoreFor(appId).acquire() : undefined), [appId, runnable])
  return { row, loaded }
}

function AppBody({ appId, part, path, loaded, name }: { appId: string; part: AppPart; path: string; loaded: Loaded; name: string }) {
  const View = loaded.module ? componentOf(loaded.module, part) : null
  if (!View) return <Notice testId="app-no-view" title={`${name} has no ${part === 'panel' ? 'panel' : 'full view'}`} />
  return (
    <AppViewProvider value={{ appId, path }}>
      {/* Keyed by the build, so an edit remounts the app's component rather than patching a tree built by old code. */}
      <ContribBoundary key={`${appId}@${loaded.build ?? ''}`} id={appId} variant="pane">
        <Suspense fallback={<Notice testId="app-loading" title="Loading…" />}>
          <View />
        </Suspense>
      </ContribBoundary>
    </AppViewProvider>
  )
}

export function AppView({ appId, part, path = '/' }: { appId: string; part: AppPart; path?: string }) {
  const { isLoading } = useApps()
  const { row, loaded } = useAppRuntime(appId)
  const name = row?.name || appId
  const notice = standIn(appId, row, isLoading && !appDirectoryLoaded())
  if (notice) return notice
  if (blockedHere()) return <NativeShellNotice appId={appId} path={path} />
  const pending = loadedStandIn(name, loaded)
  if (pending || !loaded) return pending
  return <AppBody appId={appId} part={part} path={path} loaded={loaded} name={name} />
}
