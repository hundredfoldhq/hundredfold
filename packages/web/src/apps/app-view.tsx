import { useEffect, useState, type ComponentType, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { ContribBoundary } from '@/contrib/boundary'
import { TriangleAlert } from '@/components/ui/icon'
import { appDirectoryLoaded, useAppRow } from './directory'
import { loadAppModule, type AppModule } from './loader'
import { AppViewProvider } from './sdk/page'
import { sharedStoreFor } from './shared-store'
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
      (module) => current && setLoaded({ build, module }),
      (error: unknown) => current && setLoaded({ build, error: error instanceof Error ? error.message : String(error) }),
    )
    return () => {
      current = false
    }
  }, [appId, build, runnable])
  return loaded
}

function componentOf(module: AppModule, part: AppPart): ComponentType | null {
  const pick = (name: string) => (typeof module[name] === 'function' ? (module[name] as ComponentType) : null)
  // An app with a panel and no full view has the panel in a tab, and on a phone.
  return part === 'panel' ? pick('Panel') : pick('default') ?? pick('Panel')
}

export function AppView({ appId, part, path = '/' }: { appId: string; part: AppPart; path?: string }) {
  const { isLoading } = useApps()
  const row = useAppRow(appId)
  const runnable = !!row && row.enabled && row.status === 'ok'
  const loaded = useAppModule(appId, row?.build, runnable)

  // Open while the view is: the store keeps its copy between views, but only an open socket keeps the copy current.
  useEffect(() => (runnable ? sharedStoreFor(appId).acquire() : undefined), [appId, runnable])

  if (!row) {
    return appDirectoryLoaded() || !isLoading
      ? <Notice testId="app-missing" title="This app is not installed">There is no app called {appId} in this instance.</Notice>
      : <Notice testId="app-loading" title="Loading…" />
  }
  if (!row.enabled) {
    return <Notice testId="app-disabled" title={`${row.name || appId} is off`}><Link className="underline" to="/settings/apps">Turn it on in Settings</Link></Notice>
  }
  if (row.status === 'error') {
    return <Notice testId="app-error" tone="error" title={`${row.name || appId} could not load`}>{row.error ?? 'The gateway reported an error loading this app.'}</Notice>
  }
  if (!loaded) return <Notice testId="app-loading" title="Loading…" />
  if (loaded.error || !loaded.module) {
    return <Notice testId="app-error" tone="error" title={`${row.name || appId} could not load`}>{loaded.error}</Notice>
  }
  const View = componentOf(loaded.module, part)
  if (!View) {
    return <Notice testId="app-no-view" title={`${row.name || appId} has no ${part === 'panel' ? 'panel' : 'full view'}`} />
  }
  return (
    <AppViewProvider value={{ appId, path }}>
      {/* Keyed by the build, so an edit remounts the app's component rather than patching a tree built by old code. */}
      <ContribBoundary key={`${appId}@${loaded.build ?? ''}`} id={appId} variant="pane">
        <View />
      </ContribBoundary>
    </AppViewProvider>
  )
}
