import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Button } from '@/components/ui/button'
import { ChevronDown, ChevronRight } from '@/components/ui/icon'
import { appsApi } from '@/apps/api'
import type { WebhookCallSummary } from '@/apps/types'
import { APPS_KEY } from '@/apps/use-apps'
import { InlineMessage } from '@/components/ui/inline-message'

/** The calls one webhook has had, newest first, and one of them in full. What a caller sent is only ever text here. */

const NOTE = 'text-[length:var(--text-caption1)] leading-[1.4] text-[var(--text-tertiary)]'

function Block({ label, text }: { label: string; text: string }) {
  return (
    <div>
      <div className="text-[length:var(--text-caption1)] font-semibold text-[var(--text-tertiary)]">{label}</div>
      <pre tabIndex={0} aria-label={label} className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap break-all rounded-[var(--radius-md)] bg-[var(--fill-tertiary)] px-3 py-2 font-[family-name:var(--font-code)] text-[length:var(--text-caption1)] text-[var(--text-primary)]">{text || '(empty)'}</pre>
    </div>
  )
}

const lines = (record: Record<string, string>) => Object.entries(record).map(([key, value]) => `${key}: ${value}`).join('\n')

function Call({ appId, name, id }: { appId: string; name: string; id: string }) {
  const query = useQuery({ queryKey: [...APPS_KEY, 'webhook-call', appId, name, id], queryFn: () => appsApi.webhookCall(appId, name, id), gcTime: 0, retry: false })
  if (query.error) return <InlineMessage level="error" size="caption">{query.error.message}</InlineMessage>
  const call = query.data
  if (!call) return <p className={NOTE}>Loading…</p>
  return (
    <div data-testid="webhook-call" className="flex flex-col gap-2 pb-2">
      {call.error ? <Block label="Error" text={call.error} /> : null}
      <Block label={call.bodyTruncated ? 'Body (cut: only the start is kept)' : 'Body'} text={call.body} />
      <Block label="Query" text={lines(call.query)} />
      <Block label="Headers" text={lines(call.headers)} />
    </div>
  )
}

function Row({ call, open, onToggle }: { call: WebhookCallSummary; open: boolean; onToggle: () => void }) {
  const Chevron = open ? ChevronDown : ChevronRight
  return (
    <button
      type="button"
      aria-expanded={open}
      onClick={onToggle}
      className="flex min-h-[44px] w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-[var(--radius-md)] px-2 py-1 text-left text-[length:var(--text-caption1)] text-[var(--text-secondary)] hover:bg-[var(--fill-secondary)]"
    >
      <Chevron size={14} aria-hidden />
      <span className="font-semibold text-[var(--text-primary)]">{call.method}</span>
      <span className={call.status >= 400 ? 'text-[var(--danger-soft-foreground)]' : ''}>{call.status}</span>
      <span className="tabular-nums">{new Date(call.at).toLocaleString()}</span>
      <span className="tabular-nums">{call.durationMs} ms</span>
    </button>
  )
}

function Calls({ appId, name }: { appId: string; name: string }) {
  const [openId, setOpenId] = useState<string | null>(null)
  const query = useQuery({ queryKey: [...APPS_KEY, 'webhook-calls', appId, name], queryFn: () => appsApi.webhookCalls(appId, name), retry: false })
  return (
    <div data-testid={`webhook-history-${name}`} className="flex flex-col gap-1">
      {query.isLoading ? <p className={NOTE}>Loading…</p> : null}
      {query.error ? <InlineMessage level="error" size="caption">{query.error.message}</InlineMessage> : null}
      {query.data?.length === 0 ? <p className={NOTE}>No calls in the last 14 days.</p> : null}
      {query.data?.map((call) => (
        <div key={call.id}>
          <Row call={call} open={openId === call.id} onToggle={() => setOpenId(openId === call.id ? null : call.id)} />
          {openId === call.id ? <Call appId={appId} name={name} id={call.id} /> : null}
        </div>
      ))}
      <Button variant="ghost" size="sm" className="self-start" onClick={() => void query.refetch()} disabled={query.isFetching}>Refresh</Button>
    </div>
  )
}

export function WebhookHistory({ appId, name }: { appId: string; name: string }) {
  const [open, setOpen] = useState(false)
  const Chevron = open ? ChevronDown : ChevronRight
  return (
    <div className="flex flex-col gap-1 border-t border-[var(--separator)] pt-2">
      <Button variant="ghost" size="sm" className="self-start" aria-expanded={open} aria-label={`${open ? 'Hide' : 'Show'} the calls of ${name}`} onClick={() => setOpen(!open)}>
        <Chevron size={14} aria-hidden />
        History
      </Button>
      {open ? <Calls appId={appId} name={name} /> : null}
    </div>
  )
}
