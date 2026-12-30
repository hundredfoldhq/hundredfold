import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { PageLayout } from '@/components/page-layout'
import { LargeTitleHeader } from '@/components/shell/large-title-header'
import { PageScaffold } from '@/components/shell/page-scaffold'
import { Button } from '@/components/ui/button'
import { ChevronLeft } from '@/components/ui/icon'
import { appsApi } from '@/apps/api'
import type { AppRow, AppWebhook } from '@/apps/types'
import { APPS_KEY } from '@/apps/use-apps'
import { copyText } from '@/platform'
import { WebhookHistory } from './webhook-history'
import { Banner } from '@/components/ui/banner'
import { InlineMessage } from '@/components/ui/inline-message'

/**
 * Settings › Apps › an app's webhooks (FR-038, FR-039): each address, which holds its secret and so is drawn masked
 * until asked for, a way to copy it or replace it, and the calls it has had.
 */

const NOTE = 'text-[length:var(--text-caption1)] leading-[1.4] text-[var(--text-tertiary)]'

/** The address with its secret, the last step of the path, covered. */
export function maskedAddress(url: string): string {
  return url.replace(/[^/]+$/, '••••••••••••')
}

function Address({ hook }: { hook: AppWebhook }) {
  const [shown, setShown] = useState(false)
  const [copied, setCopied] = useState<'copied' | 'failed' | null>(null)
  const copy = async () => {
    const outcome = await copyText(hook.url)
    const done = outcome.status === 'performed'
    setCopied(done ? 'copied' : 'failed')
    // Nothing to copy with: the address is shown, to be selected by hand.
    if (!done) setShown(true)
  }
  return (
    <div className="flex flex-col gap-2">
      <code data-testid={`webhook-address-${hook.name}`} className="block select-all break-all rounded-[var(--radius-md)] bg-[var(--fill-tertiary)] px-3 py-2 font-[family-name:var(--font-code)] text-[length:var(--text-caption1)] text-[var(--text-primary)]">
        {shown ? hook.url : maskedAddress(hook.url)}
      </code>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="secondary" size="sm" aria-label={`Copy the ${hook.name} address`} onClick={() => void copy()}>Copy</Button>
        <Button variant="ghost" size="sm" aria-pressed={shown} aria-label={`${shown ? 'Hide' : 'Reveal'} the ${hook.name} address`} onClick={() => setShown(!shown)}>{shown ? 'Hide' : 'Reveal'}</Button>
        <InlineMessage level={copied === 'failed' ? 'error' : 'info'} role="status" size="caption" as="span">{copied === 'copied' ? 'Copied' : copied === 'failed' ? 'Could not copy. Select the address instead.' : ''}</InlineMessage>
      </div>
    </div>
  )
}

function Rotate({ appId, name }: { appId: string; name: string }) {
  const queryClient = useQueryClient()
  const [asking, setAsking] = useState(false)
  const rotate = useMutation({
    mutationFn: () => appsApi.rotateWebhook(appId, name),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: [...APPS_KEY, 'webhooks', appId] }),
  })
  if (!asking) {
    return (
      <div className="flex flex-col gap-1">
        <Button variant="ghost" size="sm" className="self-start text-[var(--text-secondary)]" aria-label={`Replace the ${name} address`} onClick={() => setAsking(true)}>
          New address…
        </Button>
        {rotate.isSuccess ? <InlineMessage level="success" size="caption" as="span" className="leading-[1.4]">New address made. The old one no longer works.</InlineMessage> : null}
        {rotate.error ? <InlineMessage level="error" size="caption" as="span">{rotate.error.message}</InlineMessage> : null}
      </div>
    )
  }
  return (
    <div data-testid={`webhook-rotate-${name}`} className="flex flex-col gap-2">
      <span className="text-[length:var(--text-footnote)] text-[var(--text-primary)]">Make a new address for {name}? The old address stops working at once.</span>
      <span className="flex flex-wrap gap-2">
        <Button variant="destructive" size="sm" disabled={rotate.isPending} onClick={() => { setAsking(false); rotate.mutate() }}>Make new address</Button>
        <Button variant="ghost" size="sm" onClick={() => setAsking(false)}>Cancel</Button>
      </span>
    </div>
  )
}

function Webhook({ appId, hook }: { appId: string; hook: AppWebhook }) {
  return (
    <section data-testid={`webhook-${hook.name}`} className="flex flex-col gap-3 rounded-[var(--radius-lg)] bg-surface-secondary p-4">
      <div>
        <h2 className="break-all text-[length:var(--text-subheadline)] font-semibold text-[var(--text-primary)]">{hook.name}</h2>
        {hook.help ? <p className={NOTE}>{hook.help}</p> : null}
      </div>
      {/* A new address starts covered, with nothing said of the one before. */}
      <Address key={hook.url} hook={hook} />
      <Rotate appId={appId} name={hook.name} />
      <WebhookHistory appId={appId} name={hook.name} />
    </section>
  )
}

export function WebhooksScreen({ app, onBack }: { app: AppRow; onBack: () => void }) {
  // The addresses are secrets: not kept once the screen is left.
  const query = useQuery({ queryKey: [...APPS_KEY, 'webhooks', app.id], queryFn: () => appsApi.webhooks(app.id), gcTime: 0, retry: false })
  const name = app.name || app.id
  return (
    <PageLayout>
      <PageScaffold contentWidth="840px" header={<LargeTitleHeader title="Webhooks" subtitle={name} />}>
        <div className="flex flex-col gap-3">
          <Button variant="ghost" size="sm" className="self-start" onClick={onBack}>
            <ChevronLeft size={14} aria-hidden />
            All apps
          </Button>
          {app.enabled ? null : <p className={NOTE}>{name} is off, so these addresses answer “not found” until it is turned on.</p>}
          {query.isLoading ? <p className={NOTE}>Loading…</p> : null}
          {query.error ? <Banner level="error">{query.error.message}</Banner> : null}
          {query.data?.length === 0 ? <p className={NOTE}>{name} has no webhooks.</p> : null}
          {query.data?.map((hook) => <Webhook key={hook.name} appId={app.id} hook={hook} />)}
          <p className={NOTE}>Anyone who has an address can call it. Keep it to the service that should.</p>
        </div>
      </PageScaffold>
    </PageLayout>
  )
}
