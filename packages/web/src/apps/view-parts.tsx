import { Suspense, type ComponentType, type ReactNode } from 'react'
import { ContribBoundary } from '@/contrib/boundary'
import { TriangleAlert } from '@/components/ui/icon'
import type { AppModule } from './rewrite'
import { AppViewProvider } from './sdk/page'

/** What an app's view is drawn from, shared by the dashboard's view and an installed app's frame. */
export type AppPart = 'page' | 'panel'

export function Notice({ title, children, tone = 'neutral', testId }: { title: string; children?: ReactNode; tone?: 'neutral' | 'error'; testId: string }) {
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} data-testid={testId} className="flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center text-[length:var(--text-subheadline)] text-[var(--text-secondary)]">
      {tone === 'error' ? <TriangleAlert size={20} className="text-[var(--system-red)]" aria-hidden /> : null}
      <div className="font-[var(--weight-medium)] text-[var(--text-primary)]">{title}</div>
      {children ? <div className="max-w-[48ch] whitespace-pre-wrap break-words">{children}</div> : null}
    </div>
  )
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

export function AppBody({ appId, part, path, loaded, name }: { appId: string; part: AppPart; path: string; loaded: { build?: string; module?: AppModule }; name: string }) {
  const View = loaded.module ? componentOf(loaded.module, part) : null
  if (!View) return <Notice testId="app-no-view" title={`${name} has no ${part === 'panel' ? 'panel' : 'full view'}`} />
  return (
    <AppViewProvider value={{ appId, path }}>
      {/* Keyed by the build, so an edit remounts the app's component rather than patching a tree built by old code. */}
      <ContribBoundary key={`${appId}@${loaded.build ?? ''}`} id={appId}>
        <Suspense fallback={<Notice testId="app-loading" title="Loading…" />}>
          <View />
        </Suspense>
      </ContribBoundary>
    </AppViewProvider>
  )
}

/** A palette command's function, by the id the app's row lists it under. */
export function findCommand(module: AppModule, commandId: string): () => unknown {
  const commands = Array.isArray(module.commands) ? (module.commands as Array<{ id?: unknown; run?: unknown }>) : []
  const run = commands.find((command) => command?.id === commandId)?.run
  if (typeof run !== 'function') throw new Error(`it has no command "${commandId}"`)
  return run as () => unknown
}
