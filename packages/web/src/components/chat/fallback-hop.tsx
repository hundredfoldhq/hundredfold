import { useState } from 'react'
import { fallbackLinkLabel, type FallbackHop, type FallbackHopNoticeMeta, type FallbackHopReason } from '@hundredfold/fallback-chain-wire'
import { ArrowRightLeftIcon } from '@/components/ui/icon'
import { DisclosureLine } from './disclosure-line'
import { NoticeLine } from './notice-row'
import { formatReset, skipText } from '@/lib/fallback-format'
import type { Message } from '@/lib/conversations'

/**
 * A fallback hop in the transcript: the gateway writes a notification whose
 * `meta.fallbackHop` is the hop, and it reads as one quiet line, with the links it
 * passed over behind a toggle.
 */

const REASON_TEXT: Record<FallbackHopReason, string> = {
  'rate-limit': 'usage limit',
  quota: 'quota used up',
  billing: 'out of credit',
  'retry-exhausted': 'provider retries ran out',
  'invalid-model': 'model not served',
  auth: 'signed out',
}

function text(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

/** The hop a notification carries, or null when it carries none or a malformed one. */
export function parseFallbackHop(message: Message): FallbackHop | null {
  if (message.role !== 'notification') return null
  const hop = (message.meta as Partial<FallbackHopNoticeMeta> | undefined)?.fallbackHop as Partial<FallbackHop> | undefined
  if (!hop || typeof hop !== 'object') return null
  if (!text(hop.from) || !text(hop.fromLabel) || !text(hop.reason)) return null
  return { ...(hop as FallbackHop), skipped: skippedOf(hop.skipped) }
}

/** The passed-over links a hop names, keeping only well-formed ones: a malformed list must not take the transcript down. */
function skippedOf(value: unknown): FallbackHop['skipped'] {
  if (!Array.isArray(value)) return undefined
  const items = value.filter((item): item is { key: string; reason: NonNullable<FallbackHop['skipped']>[number]['reason'] } =>
    typeof item === 'object' && item !== null && text((item as { key?: unknown }).key) && text((item as { reason?: unknown }).reason))
  return items.length > 0 ? items : undefined
}

/** A link key (`engine|profile|model`) as the label a row would carry. */
export function labelOfLinkKey(key: string): string {
  const [engine = '', profile = '', model = ''] = key.split('|')
  return fallbackLinkLabel({ engine, ...(profile ? { profile } : {}), ...(model ? { model } : {}) })
}

/** "Fell back from A to B: usage limit, resets 16:00", or the chain running out. */
export function hopSentence(hop: FallbackHop): string {
  const reset = formatReset(hop.resetsAt)
  const why = `${REASON_TEXT[hop.reason] ?? hop.reason}${reset ? `, resets ${reset}` : ''}`
  if (hop.to === null || !hop.toLabel) return `Fallback chain ran out at ${hop.fromLabel}: ${why}. Waiting for this session's own target to reset.`
  return `Fell back from ${hop.fromLabel} to ${hop.toLabel}: ${why}`
}

/** The links passed over on the way, each with why. */
function PassedOver({ skipped }: { skipped: NonNullable<FallbackHop['skipped']> }) {
  return (
    <ul data-fallback-hop-skipped className="m-0 mt-[var(--space-1)] list-none p-0">
      {skipped.map((link) => (
        <li key={link.key} className="text-[var(--text-tertiary)]">
          Passed over {labelOfLinkKey(link.key)}: {skipText(link.reason, link.detail)}
        </li>
      ))}
    </ul>
  )
}

export function FallbackHopCard({ hop }: { hop: FallbackHop }) {
  const [open, setOpen] = useState(false)
  const skipped = hop.skipped ?? []
  return (
    <div className="assistant-msg-row mb-[var(--space-1)] min-w-0">
      <NoticeLine icon={ArrowRightLeftIcon} data-fallback-hop={hop.to === null ? 'ran-out' : 'moved'}>
        {hopSentence(hop)}
        {skipped.length > 0 && (
          <DisclosureLine open={open} onClick={() => setOpen((v) => !v)} className="-my-1.5 ml-0 align-middle">
            {skipped.length === 1 ? '1 passed over' : `${skipped.length} passed over`}
          </DisclosureLine>
        )}
        {open && skipped.length > 0 && <PassedOver skipped={skipped} />}
      </NoticeLine>
    </div>
  )
}
