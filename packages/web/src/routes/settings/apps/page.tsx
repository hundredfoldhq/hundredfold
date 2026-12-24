import { useEffect, useRef } from 'react'
import { useLocation, useNavigate, useSearchParams } from 'react-router-dom'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { PageLayout } from '@/components/page-layout'
import { LargeTitleHeader } from '@/components/shell/large-title-header'
import { PageScaffold } from '@/components/shell/page-scaffold'
import { appsApi } from '@/apps/api'
import { APPS_KEY, useApps } from '@/apps/use-apps'
import type { AppRow } from '@/apps/types'
import { AppSettingsRow } from './app-row'
import { useAroundAppsWrite } from './config-write'
import { WebhooksScreen } from './webhooks-screen'

/**
 * Settings › Apps (FR-036, FR-037): every app in the instance's apps folder, on or off or failing, with why, what runs
 * in its background, the switch, its folder, its settings form and its data. Disabled and broken apps are listed: both
 * are states to act on, not absences.
 */
function ActionError({ error }: { error: Error }) {
  return <div role="alert" data-testid="apps-action-error" className="mb-4 rounded-[var(--radius-lg)] bg-danger-soft px-4 py-3 text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]">{error.message}</div>
}

type Handlers = { onToggle: (id: string, enabled: boolean) => void; onReveal: (id: string) => void; onDeleteData: (id: string) => void; onWebhooks: (id: string) => void }

function AppList({ rows, handlers }: { rows: AppRow[]; handlers: Handlers }) {
  if (rows.length === 0) {
    return (
      <div data-testid="apps-empty" className="rounded-[var(--radius-xl)] bg-surface-secondary px-6 py-12 text-center">
        <h3 className="text-[length:var(--text-title3)] font-bold text-[var(--text-primary)]">No apps yet</h3>
        <p className="mx-auto mt-2 max-w-[340px] text-[length:var(--text-subheadline)] leading-relaxed text-[var(--text-tertiary)]">
          Put an app folder in the <code className="font-[family-name:var(--font-code)]">apps</code> folder of this workspace and it appears here.
        </p>
      </div>
    )
  }
  return (
    <div className="overflow-hidden rounded-[var(--radius-lg)] bg-surface-secondary" data-testid="apps-list">
      {rows.map((app) => (
        <AppSettingsRow
          key={app.id}
          app={app}
          onToggle={(enabled) => handlers.onToggle(app.id, enabled)}
          onReveal={() => handlers.onReveal(app.id)}
          onDeleteData={() => handlers.onDeleteData(app.id)}
          onWebhooks={() => handlers.onWebhooks(app.id)}
        />
      ))}
    </div>
  )
}

function LoadFailure({ error }: { error: unknown }) {
  return <div role="alert" className="rounded-[var(--radius-lg)] bg-danger-soft p-4 text-[length:var(--text-subheadline)] text-[var(--danger-soft-foreground)]">{error instanceof Error ? error.message : 'Failed to load apps'}</div>
}

function useAppActions(onWebhooks: (id: string) => void) {
  const queryClient = useQueryClient()
  const aroundWrite = useAroundAppsWrite()
  const refresh = () => queryClient.invalidateQueries({ queryKey: APPS_KEY })
  const toggle = useMutation({ mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => aroundWrite(() => appsApi.setEnabled(id, enabled)), onSettled: refresh })
  const reveal = useMutation({ mutationFn: (id: string) => appsApi.reveal(id) })
  const deleteData = useMutation({ mutationFn: (id: string) => appsApi.deleteData(id), onSettled: refresh })
  const handlers: Handlers = {
    onToggle: (id, enabled) => toggle.mutate({ id, enabled }),
    onReveal: (id) => reveal.mutate(id),
    onDeleteData: (id) => deleteData.mutate(id),
    onWebhooks,
  }
  return { handlers, failure: [toggle.error, reveal.error, deleteData.error].find(Boolean) as Error | undefined }
}

function ListBody({ apps, isLoading, error, handlers }: { apps: AppRow[] | undefined; isLoading: boolean; error: unknown; handlers: Handlers }) {
  if (isLoading) return <p data-testid="apps-loading" className="px-2 text-[length:var(--text-subheadline)] text-[var(--text-tertiary)]">Loading…</p>
  if (apps) return <AppList rows={apps} handlers={handlers} />
  return error ? <LoadFailure error={error} /> : null
}

/** Whether the history entry showing was pushed by the list. Read from the browser's history: inside a workspace tab
 *  the page's own location carries no state. */
const pushedByList = () => (window.history.state as { usr?: { fromAppList?: boolean } } | null)?.usr?.fromAppList === true

/**
 * The app whose webhooks are up, in place of the list, is named by the address (`/settings/apps?webhooks=<id>`), so
 * Back returns to the list and a reload stays put. Only the app's id goes there, never an address with its secret.
 */
function useWebhooksScreen() {
  const [params] = useSearchParams()
  const { pathname } = useLocation()
  const navigate = useNavigate()
  const webhooksOf = params.get('webhooks')
  /** Going back is under way: a second press would leave the list too. */
  const leaving = useRef(false)
  useEffect(() => { leaving.current = false }, [webhooksOf])
  return {
    webhooksOf,
    openWebhooks: (id: string) => void navigate({ pathname, search: `?${new URLSearchParams({ webhooks: id })}` }, { state: { fromAppList: true } }),
    closeWebhooks: () => {
      if (leaving.current) return
      leaving.current = true
      // Leaving the way we came keeps Back from reopening the screen; a link has no list behind it.
      if (pushedByList()) void navigate(-1)
      else void navigate({ pathname }, { replace: true })
    },
  }
}

export default function AppsSettingsPage() {
  const { apps, isLoading, error } = useApps()
  const { webhooksOf, openWebhooks, closeWebhooks } = useWebhooksScreen()
  const { handlers, failure } = useAppActions(openWebhooks)
  const rows = apps ?? []
  const open = rows.find((app) => app.id === webhooksOf)
  const subtitle = apps ? `${rows.length} installed · ${rows.filter((app) => app.enabled).length} on` : 'Everything in this workspace’s apps folder'

  if (open) return <WebhooksScreen key={open.id} app={open} onBack={closeWebhooks} />

  return (
    <PageLayout>
      <PageScaffold contentWidth="840px" header={<LargeTitleHeader title="Apps" subtitle={subtitle} />}>
        <div>
          {failure ? <ActionError error={failure} /> : null}
          <ListBody apps={apps} isLoading={isLoading} error={error} handlers={handlers} />
          <p className="mt-4 px-2 text-[length:var(--text-caption1)] leading-relaxed text-[var(--text-tertiary)]">
            An app runs with the authority the dashboard and the gateway have. Turn on only the ones you wrote or trust.
          </p>
        </div>
      </PageScaffold>
    </PageLayout>
  )
}
