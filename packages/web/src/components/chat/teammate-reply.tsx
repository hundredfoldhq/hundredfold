import { InlineSessionMessage } from './inline-session-message'
import type { Message } from '@/lib/conversations'

export interface TeammateReplyData {
  kind: 'reply' | 'error'
  employee: string
  employeeDisplay: string
  childSessionId?: string
  preview: string
  /** Gateway contract (meta.fullMessage): the child's full final message,
   *  persisted with the notification. When present the report panel renders it
   *  directly — no fetch, and it survives child-session deletion. */
  fullMessage?: string
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function titleCase(value: string): string {
  return value.split(/[-_\s]+/).filter(Boolean).map((part) => part[0]?.toUpperCase() + part.slice(1)).join(' ')
}

function previewAfterHeader(content: string): string {
  const newline = content.indexOf('\n')
  return newline >= 0 ? content.slice(newline + 1).trim() : ''
}

export function parseTeammateReply(message: Message): TeammateReplyData | null {
  if (message.role !== 'notification') return null
  const meta = record(message.meta)
  if (meta?.kind === 'child-reply' || meta?.kind === 'child-error') {
    const employee = typeof meta.employee === 'string' && meta.employee.trim() ? meta.employee.trim() : ''
    const childSessionId = typeof meta.childSessionId === 'string' && meta.childSessionId.trim()
      ? meta.childSessionId.trim()
      : undefined
    if (employee && childSessionId) {
      const employeeDisplay = typeof meta.employeeDisplay === 'string' && meta.employeeDisplay.trim()
        ? meta.employeeDisplay.trim()
        : titleCase(employee)
      const fullMessage = typeof meta.fullMessage === 'string' && meta.fullMessage.trim()
        ? meta.fullMessage
        : undefined
      return {
        kind: meta.kind === 'child-reply' ? 'reply' : 'error',
        employee,
        employeeDisplay,
        childSessionId,
        preview: previewAfterHeader(message.content),
        ...(fullMessage ? { fullMessage } : {}),
      }
    }
  }

  const reply = message.content.match(/^📩 ([^\n]+) replied\n([\s\S]*)$/)
  if (reply) {
    const employeeDisplay = reply[1].trim()
    return { kind: 'reply', employee: employeeDisplay, employeeDisplay, preview: reply[2].trim() }
  }
  const error = message.content.match(/^⚠️ ([^\n]+) couldn't finish(?:\n([\s\S]*))?$/)
  if (error) {
    const employeeDisplay = error[1].trim()
    return { kind: 'error', employee: employeeDisplay, employeeDisplay, preview: (error[2] || '').trim() }
  }
  return null
}

/* ── Full-reply fetch (consumed by the report panel) ────── */

// The gateway clips the callback banner to a one-line 220-char preview
// (callbacks.ts _clean). The child's actual final message is still fetchable,
// so when the report panel opens for a legacy callback (no meta.fullMessage)
// we look it up and swap it in. Keyed by message id: fetched once per card,
// never for collapsed rows.
export const fullReplyCache = new Map<string, string | null>()

/** Mirror of the gateway's `_clean` word-boundary clip — used to recognise
 *  which child message a given preview was cut from. */
export function cleanLikeGateway(text: string, max = 220): string {
  const oneLine = text.replace(/\s+/g, ' ').trim()
  if (oneLine.length <= max) return oneLine
  const cut = oneLine.slice(0, max)
  const lastSpace = cut.lastIndexOf(' ')
  return (lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd() + '…'
}

/* ── Component ──────────────────────────────────────────── */

interface TeammateReplyProps {
  data: TeammateReplyData
  timestamp: number
  messageId: string
  arriving?: boolean
  arrivalDelayMs?: number
}

/** A child session's reply or failure, inline in the thread: its name (a link to the child),
 *  then what it said. The child's full final message when the gateway persisted it, else the banner's preview. */
export function TeammateReply({ data, timestamp, messageId, arriving, arrivalDelayMs }: TeammateReplyProps) {
  const error = data.kind === 'error'
  const text = data.fullMessage || data.preview || (error ? "Couldn't finish" : '')
  return (
    <InlineSessionMessage
      sessionId={data.childSessionId}
      displayName={data.employeeDisplay}
      employee={data.employee}
      text={text}
      timestamp={timestamp}
      messageId={messageId}
      state={data.kind}
      error={error}
      ariaLabel={(name, time) => `${name} ${error ? "couldn't finish" : 'replied'}, ${time}`}
      arriving={arriving}
      arrivalDelayMs={arrivalDelayMs}
    />
  )
}
