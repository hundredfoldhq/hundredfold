import { useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { ChevronDown, ChevronRight, FolderOpen, Trash2 } from '@/components/ui/icon'
import { appIconComponent } from '@/apps/app-icon'
import { appsApi } from '@/apps/api'
import { APPS_KEY } from '@/apps/use-apps'
import type { AppRow as Row, AppSettings } from '@/apps/types'
import { ToggleSwitch } from '../shared'
import { AppSettingsForm } from './settings-form'
import { Banner } from '@/components/ui/banner'
import { InlineMessage } from '@/components/ui/inline-message'

const STATUS: Record<Row['status'], { label: string; className: string }> = {
  ok: { label: 'Running', className: 'bg-success-soft text-[var(--success-soft-foreground)]' },
  disabled: { label: 'Off', className: 'bg-surface text-[var(--text-tertiary)]' },
  error: { label: 'Error', className: 'bg-danger-soft text-[var(--danger-soft-foreground)]' },
}

const BACKGROUND: Record<NonNullable<Row['background']>['state'], string> = {
  running: 'Background task running',
  stopped: 'Background task stopped',
  crashed: 'Background task crashed',
  'given-up': 'Background task gave up after repeated crashes',
}

function Pill({ status, id }: { status: Row['status']; id: string }) {
  const { label, className } = STATUS[status]
  return (
    <span data-testid={`app-status-${id}`} className={`inline-flex h-[24px] flex-none items-center rounded-full px-2 text-[length:var(--text-caption2)] font-semibold ${className}`}>
      {label}
    </span>
  )
}

function Identity({ app }: { app: Row }) {
  const Icon = appIconComponent(app)
  const background = app.background
  return (
    <span className="flex min-w-0 flex-1 basis-[200px] items-start gap-3">
      <span className="mt-0.5 grid size-7 flex-none place-items-center rounded-[var(--radius-sm)] bg-[var(--fill-primary)] text-[var(--text-secondary)]">
        <Icon size={17} aria-hidden />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-[var(--space-1)]">
        <span className="flex min-w-0 items-center gap-2">
          <span className="truncate text-[length:var(--text-subheadline)] font-medium leading-[1.3] text-[var(--text-primary)]">{app.name || app.id}</span>
          <Pill status={app.status} id={app.id} />
        </span>
        <span className="flex min-w-0 items-center gap-[var(--space-2)] text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
          {app.version ? <><span className="tabular-nums">v{app.version}</span><span aria-hidden>·</span></> : null}
          <span className="truncate">{app.id}</span>
          {background ? <><span aria-hidden>·</span><span data-testid={`app-background-${app.id}`}>{BACKGROUND[background.state]}</span></> : null}
        </span>
        {app.error ? <InlineMessage level="error" size="caption" as="span" data-testid={`app-error-${app.id}`} className="whitespace-pre-wrap leading-[1.4]">{app.error}</InlineMessage> : null}
        {background?.error ? <InlineMessage level="error" size="caption" as="span" className="leading-[1.4]">{background.error}</InlineMessage> : null}
        {app.warnings.map((warning) => (
          <span key={warning} data-testid={`app-warning-${app.id}`} className="text-[length:var(--text-caption1)] leading-[1.4] text-[var(--text-secondary)]">{warning}</span>
        ))}
      </span>
    </span>
  )
}

function Settings({ app }: { app: Row }) {
  const queryClient = useQueryClient()
  const key = [...APPS_KEY, 'settings', app.id]
  const query = useQuery({ queryKey: key, queryFn: () => appsApi.settings(app.id) })
  if (query.isLoading) return <p className="px-4 py-3 text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">Loading settings…</p>
  if (query.isError || !query.data) return <Banner level="error" className="mx-4 my-3">{query.error instanceof Error ? query.error.message : 'Could not read the settings.'}</Banner>
  return (
    <div className="px-4">
      <AppSettingsForm
        appId={app.id}
        settings={query.data}
        onSaved={(next: AppSettings) => queryClient.setQueryData(key, next)}
      />
    </div>
  )
}

function DeleteData({ name, onDeleteData }: { name: string; onDeleteData: () => void }) {
  const [confirming, setConfirming] = useState(false)
  return (
    <div className="flex justify-end px-4 pb-2">
      {confirming ? (
        <span className="flex items-center gap-2 text-[length:var(--text-caption1)] text-[var(--text-secondary)]">
          Delete everything {name} stored?
          <Button variant="secondary" size="sm" onClick={() => { setConfirming(false); onDeleteData() }}>Delete data</Button>
          <Button variant="ghost" size="sm" onClick={() => setConfirming(false)}>Cancel</Button>
        </span>
      ) : (
        <Button variant="ghost" size="sm" aria-label={`Delete the data of ${name}`} onClick={() => setConfirming(true)} className="min-h-0 text-[var(--text-tertiary)]">
          <Trash2 size={13} aria-hidden />
          Delete data
        </Button>
      )}
    </div>
  )
}

/** One app: its state and why, what runs in the background, the switch, its folder, its settings and its data. */
export function AppSettingsRow({ app, onToggle, onReveal, onDeleteData, onWebhooks }: {
  app: Row
  onWebhooks: () => void
  onToggle: (enabled: boolean) => void
  onReveal: () => void
  onDeleteData: () => void
}) {
  const [open, setOpen] = useState(false)
  const Chevron = open ? ChevronDown : ChevronRight
  const name = app.name || app.id
  return (
    <div data-testid={`app-row-${app.id}`} className="border-t border-[var(--separator)] first:border-t-0">
      <div className="flex min-h-[56px] flex-wrap items-center gap-x-3 gap-y-2 px-4 py-2 transition-colors hover:bg-surface-tertiary">
        <Identity app={app} />
        <span className="flex flex-none items-center gap-1">
          {app.webhooks.length > 0 ? (
            <Button variant="ghost" size="sm" aria-label={`Show the webhooks of ${name}`} onClick={onWebhooks} className="min-h-0 text-[var(--text-secondary)]">
              Webhooks
              <ChevronRight size={14} aria-hidden />
            </Button>
          ) : null}
          {app.hasSettings ? (
            <Button variant="ghost" size="sm" aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} the settings of ${name}`} onClick={() => setOpen(!open)} className="min-h-0 text-[var(--text-secondary)]">
              <Chevron size={14} aria-hidden />
              Settings
            </Button>
          ) : null}
          <Button variant="ghost" size="icon-sm" aria-label={`Open the ${name} folder`} onClick={onReveal} className="size-[36px] min-h-0 text-[var(--text-tertiary)]">
            <FolderOpen size={15} aria-hidden />
          </Button>
          <span className="flex w-[44px] flex-none justify-end">
            {/* An app that failed to load can still be turned off; one that is off can be turned on to see why. */}
            <ToggleSwitch checked={app.enabled} onChange={onToggle} ariaLabel={app.enabled ? `Turn off ${name}` : `Turn on ${name}`} />
          </span>
        </span>
      </div>
      {open && app.hasSettings ? <Settings app={app} /> : null}
      <DeleteData name={name} onDeleteData={onDeleteData} />
    </div>
  )
}
