import type { CSSProperties } from 'react'
import { EmployeeChip } from '@/components/ui/employee-chip'
import { clockTime } from './comms-callout'
import { formatMessage } from './message-markdown'
import { SessionLink, useSessionName } from './session-link'
import { usePersistentExpansion } from './transcript-expansion'
import type { Message } from '@/lib/conversations'

/**
 * Agent-to-agent relay (send_to_session), rendered inline in the transcript:
 * the sender's name (a link to its session) over the message itself, left-aligned
 * with the rest of the thread, hop badge when the chain runs deeper than one hop.
 * Nothing is behind a click to read a short message; a long one is clipped behind
 * a Show more control and the row stays where it is either way.
 *
 * Preferred source is the structured gateway contract
 * (meta.kind === "agent-relay": fromSessionId/fromLabel/fromEmployee/hops/
 * maxHops/fullMessage) — it carries the sender's session for the thread link
 * and the un-clipped body. Transcripts persisted before that contract only
 * have the `📨 From <sender>[ [hop n/m]]: <text>` banner, so the text parse
 * stays as the legacy fallback.
 */

export interface AgentRelayData {
  fromLabel: string
  fromDisplay: string
  fromSessionId?: string
  hops?: number
  maxHops?: number
  text: string
}

function titleCase(value: string): string {
  return value.split(/[-_\s]+/).filter(Boolean).map((part) => part[0]?.toUpperCase() + part.slice(1)).join(' ')
}

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
}

function relayData(fromLabel: string, hop: string | undefined, maxHop: string | undefined, text: string): AgentRelayData {
  return {
    fromLabel,
    fromDisplay: titleCase(fromLabel),
    hops: hop ? Number(hop) : undefined,
    maxHops: maxHop ? Number(maxHop) : undefined,
    text: text.trim(),
  }
}

export function parseAgentRelay(message: Message): AgentRelayData | null {
  if (message.role !== 'notification') return null

  // Structured gateway contract first.
  const meta = record(message.meta)
  if (meta?.kind === 'agent-relay') {
    const fromLabel = typeof meta.fromLabel === 'string' && meta.fromLabel.trim() ? meta.fromLabel.trim() : ''
    const fullMessage = typeof meta.fullMessage === 'string' && meta.fullMessage.trim() ? meta.fullMessage.trim() : ''
    if (fromLabel && fullMessage) {
      const fromEmployee = typeof meta.fromEmployee === 'string' && meta.fromEmployee.trim() ? meta.fromEmployee.trim() : ''
      const fromSessionId = typeof meta.fromSessionId === 'string' && meta.fromSessionId.trim() ? meta.fromSessionId.trim() : undefined
      return {
        fromLabel: fromEmployee || fromLabel,
        fromDisplay: titleCase(fromEmployee || fromLabel),
        ...(fromSessionId ? { fromSessionId } : {}),
        hops: typeof meta.hops === 'number' ? meta.hops : undefined,
        maxHops: typeof meta.maxHops === 'number' ? meta.maxHops : undefined,
        text: fullMessage,
      }
    }
  }

  // Human-facing banner (session-comm-guards.ts displayMessage).
  const banner = message.content.match(/^📨 From ([^\n:]+?)(?: \[hop (\d+)\/(\d+)\])?: ([\s\S]+)$/)
  if (banner) return relayData(banner[1].trim(), banner[2], banner[3], banner[4])

  // Engine-prompt form — shown when a transcript persisted the prompt instead
  // of the banner. The trailing reply-hint instruction is not part of the message.
  const prompt = message.content.match(/^📨 Message from session [\w-]+ \(([^)]+)\)(?: \[hop (\d+)\/(\d+)\])?:\n\n([\s\S]+)$/)
  if (prompt) {
    const body = prompt[4].split(/\n\nTo reply: send_to_session/)[0]
    return relayData(prompt[1].trim(), prompt[2], prompt[3], body)
  }
  return null
}

/** A message longer than this (characters or lines) is clipped behind Show more. */
export const RELAY_COLLAPSE_CHARS = 480
export const RELAY_COLLAPSE_LINES = 6

export function relayIsLong(text: string): boolean {
  return text.length > RELAY_COLLAPSE_CHARS || text.split('\n').length > RELAY_COLLAPSE_LINES
}

// A clipped body shows about six lines and fades out, as a collapsed user paste does.
const CLIPPED_STYLE: CSSProperties = {
  maxHeight: '8.5em',
  overflow: 'hidden',
  maskImage: 'linear-gradient(to bottom, #000 calc(100% - 2.2em), transparent 100%)',
  WebkitMaskImage: 'linear-gradient(to bottom, #000 calc(100% - 2.2em), transparent 100%)',
}

interface AgentRelayProps {
  data: AgentRelayData
  timestamp: number
  messageId: string
  arriving?: boolean
  arrivalDelayMs?: number
}

function RelaySender({ data }: { data: AgentRelayData }) {
  const nameClass = 'text-[length:var(--text-caption1)] font-[var(--weight-medium)] text-[var(--text-secondary)]'
  if (!data.fromSessionId) return <span className={`shrink-0 ${nameClass}`}>{data.fromDisplay}</span>
  return <SessionLink sessionId={data.fromSessionId} fallbackLabel={data.fromDisplay} className={nameClass} />
}

function RelayBody({ id, text, long, expanded, onToggle }: { id: string; text: string; long: boolean; expanded: boolean; onToggle: () => void }) {
  const clipped = long && !expanded
  return (
    <div className="min-w-0 pl-[26px]">
      <div
        id={id}
        data-relay-body={clipped ? 'clipped' : 'full'}
        className="min-w-0 text-[length:var(--text-footnote)] leading-[var(--leading-relaxed)] text-[var(--text-secondary)] [overflow-wrap:anywhere]"
        style={clipped ? CLIPPED_STYLE : undefined}
      >
        {formatMessage(text)}
      </div>
      {long && (
        <button
          type="button"
          data-pane-focus-preserving
          aria-expanded={expanded}
          aria-controls={id}
          onClick={onToggle}
          className="mt-0.5 cursor-pointer rounded-[4px] border-none bg-transparent p-0 font-[inherit] text-[length:var(--text-caption1)] font-[var(--weight-medium)] text-[var(--accent)] outline-none hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
        >
          {expanded ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  )
}

export function AgentRelay({ data, timestamp, messageId, arriving, arrivalDelayMs }: AgentRelayProps) {
  const time = clockTime(timestamp)
  const [expanded, setExpanded] = usePersistentExpansion(`relay:${messageId}`, false)
  const sender = useSessionName(data.fromSessionId, data.fromDisplay)
  const wrapStyle = arriving && arrivalDelayMs
    ? ({ '--arrive-delay': `${arrivalDelayMs}ms` } as CSSProperties)
    : undefined

  return (
    <div
      className={`min-w-0 ${arriving ? 'comm-arrive' : ''}`}
      style={wrapStyle}
      data-comms-state="relay"
      data-comms-interactive={false}
      data-source-message-id={messageId}
    >
      <div className="comm-row -ml-1.5 flex flex-col gap-[var(--space-1)] rounded-[8px] py-[var(--space-1)] pl-1.5 pr-2" role="group" aria-label={`Message from ${data.fromSessionId ? sender.label : data.fromDisplay}, ${time}`}>
        <div className="flex min-h-6 min-w-0 items-center gap-[var(--space-2)]">
          <EmployeeChip employee={sender.employee || data.fromLabel} displayName={data.fromDisplay} size={18} showName={false} className="comm-chip shrink-0" />
          <RelaySender data={data} />
          {data.hops && data.hops > 1 && (
            <span className="shrink-0 rounded-[var(--radius-sm)] bg-[var(--fill-secondary)] px-1.5 py-px text-[length:var(--text-caption2)] font-[var(--weight-medium)] text-[var(--text-tertiary)]">
              {`hop ${data.hops}`}
            </span>
          )}
          <span aria-hidden="true" className="ml-auto shrink-0 text-[length:var(--text-caption2)] text-[var(--text-quaternary)] opacity-70 [font-variant-numeric:tabular-nums]">
            {time}
          </span>
        </div>
        <RelayBody id={`relay-body-${messageId}`} text={data.text} long={relayIsLong(data.text)} expanded={expanded} onToggle={() => setExpanded(!expanded)} />
      </div>
    </div>
  )
}
