import type { CSSProperties, ReactNode } from 'react'
import { AlertTriangle } from '@/components/ui/icon'
import { EmployeeChip } from '@/components/ui/employee-chip'
import { clockTime } from './comms-callout'
import { formatMessage } from './message-markdown'
import { SessionLink, useSessionName } from './session-link'
import { usePersistentExpansion } from './transcript-expansion'

/**
 * What another session said, drawn inline in the transcript: the sender's name
 * (a link to its session) over the message itself, left-aligned with the rest of
 * the thread. Nothing is behind a click to read a short message; a long one is
 * clipped behind a Show more control and the row stays where it is either way.
 * Relays (`send_to_session`) and callbacks (a child session's reply or failure)
 * share it.
 */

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

const NAME_CLASS = 'text-[length:var(--text-caption1)] font-[var(--weight-medium)]'

function SessionBody({ id, text, expanded, onToggle, error }: { id: string; text: string; expanded: boolean; onToggle: () => void; error?: boolean }) {
  const long = relayIsLong(text)
  const clipped = long && !expanded
  return (
    <div className="min-w-0 pl-[26px]">
      <div
        id={id}
        data-relay-body={clipped ? 'clipped' : 'full'}
        className={`min-w-0 text-[length:var(--text-footnote)] leading-[var(--leading-relaxed)] [overflow-wrap:anywhere] ${error ? 'text-[color-mix(in_srgb,var(--system-red)_55%,var(--text-tertiary))]' : 'text-[var(--text-secondary)]'}`}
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
          className="mt-0.5 cursor-pointer rounded border-none bg-transparent p-0 font-[inherit] text-[length:var(--text-caption1)] font-[var(--weight-medium)] text-[var(--accent)] outline-none hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]"
        >
          {expanded ? 'Show less' : 'Show more'}
        </button>
      )}
    </div>
  )
}

export interface InlineSessionMessageProps {
  /** The sending session; the name links to it. Without one the name is plain text. */
  sessionId?: string
  /** Shown while the session's name is not known, and when it has none. */
  displayName: string
  /** The sender's employee id, for the chip. */
  employee: string
  text: string
  timestamp: number
  messageId: string
  /** `data-comms-state` and the key the expansion is remembered under. */
  state: string
  /** A leading mark in place of the sender's chip (the outgoing row's arrow). */
  icon?: ReactNode
  /** Words before the name: "Messaged session" on the outgoing row. */
  verb?: string
  /** Aria verb: "Message from X" for a relay, "X replied" for a callback. */
  ariaLabel: (name: string, time: string) => string
  badge?: ReactNode
  error?: boolean
  arriving?: boolean
  arrivalDelayMs?: number
}

type HeaderProps = Pick<InlineSessionMessageProps, 'sessionId' | 'displayName' | 'employee' | 'icon' | 'verb' | 'badge' | 'error'> & { time: string }

function SessionHeader({ sessionId, displayName, employee, icon, verb, badge, error, time }: HeaderProps) {
  const nameClass = `${NAME_CLASS} ${error ? 'text-[var(--system-red)]' : 'text-[var(--text-secondary)]'}`
  return (
    <div className="flex min-h-6 min-w-0 items-center gap-[var(--space-2)]">
      {icon ?? <EmployeeChip employee={employee} displayName={displayName} size={18} showName={false} className="comm-chip shrink-0" />}
      {verb && <span className={`shrink-0 ${nameClass}`}>{verb}</span>}
      {sessionId
        ? <SessionLink sessionId={sessionId} fallbackLabel={displayName} className={nameClass} />
        : <span className={`shrink-0 ${nameClass}`}>{displayName}</span>}
      {error && <AlertTriangle size={12} aria-hidden="true" className="shrink-0 text-[var(--system-red)]" />}
      {badge}
      <span aria-hidden="true" className="ml-auto shrink-0 text-[length:var(--text-caption2)] text-[var(--text-tertiary)] [font-variant-numeric:tabular-nums]">
        {time}
      </span>
    </div>
  )
}

export function InlineSessionMessage({
  sessionId, displayName, employee, text, timestamp, messageId, state, ariaLabel, icon, verb, badge, error, arriving, arrivalDelayMs,
}: InlineSessionMessageProps) {
  const time = clockTime(timestamp)
  const [expanded, setExpanded] = usePersistentExpansion(`${state}:${messageId}`, false)
  const sender = useSessionName(sessionId, displayName)
  const wrapStyle = arriving && arrivalDelayMs
    ? ({ '--arrive-delay': `${arrivalDelayMs}ms` } as CSSProperties)
    : undefined

  return (
    <div
      className={`min-w-0 ${arriving ? 'comm-arrive' : ''}`}
      style={wrapStyle}
      data-comms-state={state}
      data-source-message-id={messageId}
    >
      <div className="comm-row -ml-1.5 flex flex-col gap-[var(--space-1)] rounded-[var(--radius-sm)] py-[var(--space-1)] pl-1.5 pr-2" role="group" aria-label={ariaLabel(sessionId ? sender.label : displayName, time)}>
        <SessionHeader sessionId={sessionId} displayName={displayName} employee={sender.employee || employee} icon={icon} verb={verb} badge={badge} error={error} time={time} />
        {text && <SessionBody id={`${state}-body-${messageId}`} text={text} expanded={expanded} onToggle={() => setExpanded(!expanded)} error={error} />}
      </div>
    </div>
  )
}
