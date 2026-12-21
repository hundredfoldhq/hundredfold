import { useMutation, useQueryClient } from '@tanstack/react-query'
import { PageLayout } from '@/components/page-layout'
import { LargeTitleHeader } from '@/components/shell/large-title-header'
import { PageScaffold } from '@/components/shell/page-scaffold'
import { appsApi } from '@/apps/api'
import { APPS_KEY, useApps } from '@/apps/use-apps'
import { AppSettingsRow } from './app-row'

/**
 * Settings › Apps (FR-036, FR-037): every app in the instance's apps folder, on or off or failing, with why, what runs
 * in its background, the switch, its folder, its settings form and its data. Disabled and broken apps are listed: both
 * are states to act on, not absences.
 */
function ActionError({ error }: { error: Error }) {
  return <div role="alert" data-testid="apps-action-error" className="mb-4 rounded-[var(--radius-lg)] bg-danger-soft px-4 py-3 text-[length:var(--text-footnote)] text-[var(--danger-soft-foreground)]">{error.message}</div>
}

export default function AppsSettingsPage() {
  const { apps, isLoading, error } = useApps()
  const queryClient = useQueryClient()
  const refresh = () => queryClient.invalidateQueries({ queryKey: APPS_KEY })
  const toggle = useMutation({ mutationFn: ({ id, enabled }: { id: string; enabled: boolean }) => appsApi.setEnabled(id, enabled), onSettled: refresh })
  const reveal = useMutation({ mutationFn: (id: string) => appsApi.reveal(id) })
  const deleteData = useMutation({ mutationFn: (id: string) => appsApi.deleteData(id), onSettled: refresh })
  const failure = [toggle.error, reveal.error, deleteData.error].find(Boolean) as Error | undefined
  const rows = apps ?? []

  return (
    <PageLayout>
      <PageScaffold
        contentWidth="840px"
        header={
          <LargeTitleHeader
            title="Apps"
            subtitle={apps ? `${rows.length} installed · ${rows.filter((app) => app.enabled).length} on` : 'Everything in this workspace’s apps folder'}
          />
        }
      >
        <div>
          {failure ? <ActionError error={failure} /> : null}
          {isLoading ? (
            <p data-testid="apps-loading" className="px-2 text-[length:var(--text-subheadline)] text-[var(--text-tertiary)]">Loading…</p>
          ) : error && !apps ? (
            <div role="alert" className="rounded-[var(--radius-lg)] bg-danger-soft p-4 text-[length:var(--text-subheadline)] text-[var(--danger-soft-foreground)]">{error instanceof Error ? error.message : 'Failed to load apps'}</div>
          ) : rows.length === 0 ? (
            <div data-testid="apps-empty" className="rounded-[var(--radius-xl)] bg-surface-secondary px-6 py-12 text-center">
              <h3 className="text-[length:var(--text-title3)] font-bold text-[var(--text-primary)]">No apps yet</h3>
              <p className="mx-auto mt-2 max-w-[340px] text-[length:var(--text-subheadline)] leading-relaxed text-[var(--text-tertiary)]">
                Put an app folder in the <code className="font-[family-name:var(--font-code)]">apps</code> folder of this workspace and it appears here.
              </p>
            </div>
          ) : (
            <div className="overflow-hidden rounded-[var(--radius-lg)] bg-surface-secondary" data-testid="apps-list">
              {rows.map((app) => (
                <AppSettingsRow
                  key={app.id}
                  app={app}
                  onToggle={(enabled) => toggle.mutate({ id: app.id, enabled })}
                  onReveal={() => reveal.mutate(app.id)}
                  onDeleteData={() => deleteData.mutate(app.id)}
                />
              ))}
            </div>
          )}
          <p className="mt-4 px-2 text-[length:var(--text-caption1)] leading-relaxed text-[var(--text-tertiary)]">
            An app runs with the authority the dashboard and the gateway have. Turn on only the ones you wrote or trust.
          </p>
        </div>
      </PageScaffold>
    </PageLayout>
  )
}
