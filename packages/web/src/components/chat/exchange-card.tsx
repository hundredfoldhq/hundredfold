import { useEffect, useRef, useState, type CSSProperties, type ReactNode, type Ref } from 'react'
import { Badge } from '@/components/ui/badge'
import { EmployeeAvatar } from '@/components/ui/employee-avatar'
import { AlertTriangle, ArrowUpRight, ChevronDown, Clock, ExternalLink, MessageSquare, Redo2 } from '@/components/ui/icon'
import { stripMarkdown } from '@/lib/strip-markdown'
import type { LiveBlockArrival } from '@/lib/blocks'
import { clockTime } from './comms-callout'
import { exchangeState, relayIsLong, type Exchange, type ExchangeHalf, type ExchangeState } from './exchange'
import { useOpenSession } from './file-open-context'
import { formatMessage } from './message-markdown'
import { validTimestamp } from './message-timestamps'
import { SessionLink, useSessionName } from './session-link'
import { THREAD_CARD_RULE, ThreadCardBand, threadCardClass } from './thread-card-frame'
import type { CommsPeekData } from './thread-peek'
import { usePersistentExpansion } from './transcript-expansion'

/**
 * A message between this chat and another one, or a message and its answer: the
 * other chat and the state on a header band, then one line, or both in full.
 * It is one surface, its rows split by hairlines.
 */

// A clipped body shows about six lines and fades out, as a collapsed user paste does.
const CLIPPED_STYLE: CSSProperties = {
  maxHeight: '8.5em',
  overflow: 'hidden',
  maskImage: 'linear-gradient(to bottom, #000 calc(100% - 2.2em), transparent 100%)',
  WebkitMaskImage: 'linear-gradient(to bottom, #000 calc(100% - 2.2em), transparent 100%)',
}

const RULE = THREAD_CARD_RULE
const FOCUS = 'outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--accent)]'
const BARE = `cursor-pointer border-none bg-transparent font-[inherit] ${FOCUS}`

const PILLS: Record<ExchangeState, { label: string; variant: 'success' | 'warning' | 'destructive' | 'default'; icon: ReactNode }> = {
  replied: { label: 'Replied', variant: 'success', icon: <Redo2 size={12} aria-hidden="true" className="-scale-x-100" /> },
  waiting: { label: 'Waiting', variant: 'warning', icon: <Clock size={12} aria-hidden="true" /> },
  failed: { label: 'Failed', variant: 'destructive', icon: <AlertTriangle size={12} aria-hidden="true" /> },
  message: { label: 'Message', variant: 'default', icon: <MessageSquare size={12} aria-hidden="true" /> },
}

/** Sent goes up and out, received comes down and in; a failure is its own mark. */
function HalfIcon({ half }: { half: ExchangeHalf }) {
  const Icon = half.failed ? AlertTriangle : ArrowUpRight
  return <Icon size={14} aria-hidden="true" data-direction={half.direction} className={`shrink-0 ${half.direction === 'in' && !half.failed ? 'rotate-180' : ''}`} />
}

/** Who said a half, in the words of its place in the exchange. */
function captionOf(half: ExchangeHalf, place: 'asked' | 'answer' | 'alone', name: string): string {
  if (half.direction === 'out') {
    if (half.failed) return "Couldn't send"
    return place === 'answer' ? 'You replied' : 'You asked'
  }
  if (half.failed) return `${name} couldn't finish`
  if (place === 'asked') return `${name} asked`
  if (place === 'alone' && half.kind === 'relay') return `${name} wrote`
  return `${name} replied`
}

/** The first line of a message, without Markdown marks. */
export function firstLine(text: string): string {
  const line = stripMarkdown(text).split('\n').find((row) => row.trim() && !row.trim().startsWith('```')) ?? ''
  return line.replace(/^\s*(?:[-*+>]|\d+\.)\s+/, '').trim()
}

function HeaderTimes({ halves }: Pick<Exchange, 'halves'>) {
  const timed = halves.filter((half) => validTimestamp(half.timestamp) !== null)
  const times = timed.map((half) => clockTime(half.timestamp))
  // "2:01" and "2:42 PM" rather than the period twice.
  if (times.length === 2 && times[0].slice(-3) === times[1].slice(-3)) times[0] = times[0].slice(0, -3)
  return (
    <span className="ml-auto inline-flex shrink-0 items-center gap-2.5 text-[length:var(--text-caption1)] text-[var(--text-secondary)] [font-variant-numeric:tabular-nums]">
      {timed.map((half, index) => {
        const label = half.direction === 'in' ? 'Received' : half.failed ? 'Not sent' : 'Sent'
        return (
          <span key={half.key} title={label} className="inline-flex items-center gap-1 whitespace-nowrap">
            <ArrowUpRight size={12} aria-hidden="true" className={half.direction === 'in' ? 'rotate-180' : ''} />
            <span className="sr-only">{label}</span>
            {times[index]}
          </span>
        )
      })}
    </span>
  )
}

function HalfRow({ half, caption }: { half: ExchangeHalf; caption: string }) {
  const [expanded, setExpanded] = usePersistentExpansion(`exchange-text:${half.key}`, false)
  const long = relayIsLong(half.text)
  const clipped = long && !expanded
  const id = `exchange-text-${half.key}`
  const tone = half.failed ? 'text-[var(--system-red)]' : 'text-[var(--text-primary)]'
  return (
    <div data-exchange-half={half.direction} className={`flex min-w-0 gap-2.5 border-t px-3.5 py-2.5 first:border-t-0 ${RULE}`}>
      <span className={`flex h-5 items-center ${half.failed ? tone : 'text-[var(--text-secondary)]'}`}><HalfIcon half={half} /></span>
      <div className="min-w-0 flex-1">
        <div className={`flex min-h-5 flex-wrap items-center gap-x-1.5 text-[length:var(--text-caption1)] font-[var(--weight-semibold)] ${tone}`}>
          <span className="min-w-0 [overflow-wrap:anywhere]">{caption}</span>
          {validTimestamp(half.timestamp) !== null && (
            <span className="whitespace-nowrap font-[var(--weight-regular)] text-[var(--text-secondary)]">· {clockTime(half.timestamp)}</span>
          )}
        </div>
        {half.text && (
          <div
            id={id}
            data-relay-body={clipped ? 'clipped' : 'full'}
            className={`mt-0.5 min-w-0 text-[length:var(--text-footnote)] leading-[var(--leading-relaxed)] [overflow-wrap:anywhere] ${tone}`}
            style={clipped ? CLIPPED_STYLE : undefined}
          >
            {formatMessage(half.text)}
          </div>
        )}
        {long && (
          <button
            type="button"
            data-pane-focus-preserving
            aria-expanded={expanded}
            aria-controls={id}
            onClick={() => setExpanded(!expanded)}
            className={`mt-0.5 rounded p-0 text-[length:var(--text-caption1)] font-[var(--weight-medium)] text-[var(--accent)] hover:underline ${BARE}`}
          >
            {expanded ? 'Show less' : 'Show more'}
          </button>
        )}
      </div>
    </div>
  )
}

/** The other chat, as a tab: face, title (a link to it), and a way to open it as a tab beside this one. */
function PeerTab({ peer, failed, onOpen }: { peer: Peer; failed: boolean; onOpen: () => void }) {
  const openable = Boolean(peer.id) && !peer.gone
  return (
    <span className={`inline-flex h-8 min-w-0 max-w-[min(100%,24rem)] items-center gap-1.5 rounded-[var(--radius-sm)] border bg-[var(--surface)] pl-1.5 text-[length:var(--text-footnote)] font-[var(--weight-medium)] text-[var(--text-primary)] shadow-[var(--shadow-subtle)] ${RULE} ${openable ? '' : 'pr-2'}`}>
      <EmployeeAvatar name={peer.employee || peer.name} size={20} fontSize={12} className="bg-[var(--fill-secondary)]" />
      {peer.id
        ? <SessionLink sessionId={peer.id} fallbackLabel={peer.fallbackName} className="no-underline! hover:underline!" />
        : <span className="min-w-0 truncate">{peer.label}</span>}
      {failed && <AlertTriangle size={12} aria-hidden="true" className="shrink-0 text-[var(--system-red)]" />}
      {openable && (
        <button type="button" aria-label={`Open ${peer.label} in a tab`} onClick={onOpen} className={`flex h-full w-7 shrink-0 items-center justify-center rounded-[var(--radius-sm)] p-0 text-[var(--text-secondary)] hover:text-[var(--text-primary)] ${BARE}`}>
          <ExternalLink size={12} aria-hidden="true" />
        </button>
      )}
    </span>
  )
}

/** Both halves on one line, split by a thin divider; one alone is its own first line. */
function SummaryLine({ halves, name, failed }: Pick<Exchange, 'halves'> & { name: string; failed: boolean }) {
  const last = halves[halves.length - 1]
  const line = firstLine(last.title ?? last.text)
  return (
    <>
      {halves.length === 2 && (
        <span className="flex min-w-0 max-w-[50%] shrink-0 items-center gap-1.5 border-r border-[color:color-mix(in_oklab,var(--foreground)_16%,var(--surface))] pr-2.5 text-[var(--text-secondary)]">
          <HalfIcon half={halves[0]} />
          <span className="truncate">{captionOf(halves[0], 'asked', name)}</span>
        </span>
      )}
      <span className={`flex min-w-0 flex-1 items-center gap-1.5 ${failed ? 'text-[var(--system-red)]' : ''}`}>
        <HalfIcon half={last} />
        <span className="sr-only">{`${captionOf(last, halves.length === 2 ? 'answer' : 'alone', name)}: `}</span>
        <span className={`min-w-0 truncate ${line ? '' : 'text-[var(--text-secondary)]'}`}>{line || 'No message text'}</span>
      </span>
    </>
  )
}

/** The other chat: what to call it and whose face it wears. */
function usePeer(halves: Exchange['halves']) {
  // What a child or a relay calls itself is the better name, so the incoming half is asked first.
  const named = [...halves].sort((a, b) => Number(a.direction === 'out') - Number(b.direction === 'out'))
  const id = halves[0].peerId
  const fallbackName = named.find((half) => half.peerName)?.peerName ?? ''
  const session = useSessionName(id, fallbackName)
  const label = id ? session.label : fallbackName || 'Another session'
  const employee = session.employee || named.find((half) => half.employee)?.employee || ''
  return { id, fallbackName, label, name: fallbackName || label, employee, gone: session.gone }
}

type Peer = ReturnType<typeof usePeer>

/** Opens the other chat as a tab beside this one, where the page has tabs, else in place. */
function useOpenTab({ halves }: Exchange, peer: Peer, onPeek: ExchangeCardProps['onPeek']) {
  const openSession = useOpenSession()
  return () => {
    if (!peer.id) return
    if (!onPeek) return openSession(peer.id)
    const last = halves[halves.length - 1]
    onPeek({
      kind: last.kind === 'spawn' ? 'dispatch' : last.kind,
      employee: peer.employee || peer.name,
      displayName: peer.name,
      sessionId: peer.id,
      messageId: last.blockId ?? last.messageId,
      timestamp: last.timestamp,
      preview: firstLine(last.title ?? last.text),
    })
  }
}

interface HeaderProps {
  halves: Exchange['halves']
  state: ExchangeState
  peer: Peer
  open: boolean
  bodyId: string
  onToggle: () => void
  onOpenTab: () => void
  chevron: Ref<HTMLButtonElement>
}

/** The other chat's tab, the state, a time for each direction, and the chevron. */
function CardHeader({ halves, state, peer, open, bodyId, onToggle, onOpenTab, chevron }: HeaderProps) {
  const failed = state === 'failed'
  const pill = PILLS[state]
  return (
    <ThreadCardBand data-exchange-header tone={failed ? 'danger' : 'default'}>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1.5">
        <PeerTab peer={peer} failed={failed} onOpen={onOpenTab} />
        <Badge variant={pill.variant}>
          {pill.icon}
          <span className="chip__label">{pill.label}</span>
        </Badge>
        <HeaderTimes halves={halves} />
      </div>
      <button
        ref={chevron}
        type="button"
        data-pane-focus-preserving
        aria-expanded={open}
        aria-controls={bodyId}
        aria-label={`${open ? 'Hide' : 'Show'} the exchange with ${peer.label}`}
        onClick={onToggle}
        className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full p-0 text-[var(--text-secondary)] hover:bg-[var(--fill-secondary)] md:h-8 md:w-8 ${BARE}`}
      >
        <ChevronDown size={14} aria-hidden="true" className={open ? 'rotate-180' : ''} />
      </button>
    </ThreadCardBand>
  )
}

/** Both halves in full, or the one line that opens them. */
function CardBody({ halves, open, name, failed, onOpen }: { halves: Exchange['halves']; open: boolean; name: string; failed: boolean; onOpen: () => void }) {
  if (open) {
    const placeOf = (index: number) => halves.length === 1 ? 'alone' : index === 0 ? 'asked' : 'answer'
    return halves.map((half, index) => <HalfRow key={half.key} half={half} caption={captionOf(half, placeOf(index), name)} />)
  }
  return (
    <button
      type="button"
      data-pane-focus-preserving
      data-exchange-summary
      aria-expanded={false}
      onClick={onOpen}
      className={`flex min-h-10 w-full min-w-0 items-center gap-2.5 px-3.5 py-2 text-left text-[length:var(--text-footnote)] text-[var(--text-primary)] ${BARE}`}
    >
      <SummaryLine halves={halves} name={name} failed={failed} />
    </button>
  )
}

/** The entrance's own length, with slack: `exchange-arrival` is 220ms and `exchange-arrival-inner` 35ms + 180ms (routes/globals.css). */
const ARRIVAL_PLAY_MS = 600

/**
 * A card that arrived live grows into the thread once.
 *
 * The wrapper is a grid whose row grows from 0fr to 1fr, and a grid left standing keeps the row height it last
 * resolved in some engines (WebKit's, which the Linux desktop app runs on): narrow the pane after the card
 * arrived and its header wraps, but the row, and the card clipped to it, stay as tall as before. A card made of messages keeps its arrival in the
 * transcript for good (a card from a block has it cleared by the live session after about 420ms), so the entrance has to end itself: once it has played the wrapper drops its
 * classes, in place, and is two plain blocks. Nothing remounts, so the card keeps its focus and state.
 */
function Arriving({ arrival, children }: { arrival: ExchangeCardProps['arrival']; children: ReactNode }) {
  const [played, setPlayed] = useState(false)
  const arrived = Boolean(arrival)
  const delayMs = arrival ? Math.min(180, Math.max(0, arrival.delayMs)) : 0
  const nonce = arrival && 'nonce' in arrival ? arrival.nonce : undefined
  useEffect(() => {
    if (!arrived) return undefined
    setPlayed(false)
    const timer = window.setTimeout(() => setPlayed(true), delayMs + ARRIVAL_PLAY_MS)
    return () => window.clearTimeout(timer)
  }, [arrived, delayMs, nonce])
  if (!arrival) return children
  return (
    <div
      className={played ? undefined : 'exchange-arrival'}
      data-exchange-arrival={arrival.nonce ?? ''}
      data-exchange-arrival-played={played || undefined}
      style={played ? undefined : { '--exchange-arrival-delay': `${delayMs}ms` } as CSSProperties}
    >
      <div className={played ? undefined : 'exchange-arrival-inner'}>{children}</div>
    </div>
  )
}

interface ExchangeCardProps {
  exchange: Exchange
  onPeek?: (peek: CommsPeekData) => void
  /** Set for a card that arrived live; its delay staggers a batch. */
  arrival?: LiveBlockArrival | { delayMs: number; nonce?: number }
}

/** What a screen reader hears for the whole card. A hop past the first is said here and nowhere else. */
function cardLabel({ halves }: Exchange, peer: Peer, state: ExchangeState): string {
  const hops = Math.max(0, ...halves.map((half) => half.hops ?? 0))
  return `Exchange with ${peer.label}, ${PILLS[state].label}${hops > 1 ? `, hop ${hops}` : ''}`
}

export function ExchangeCard({ exchange, onPeek, arrival }: ExchangeCardProps) {
  const { halves } = exchange
  const state = exchangeState(exchange)
  const [open, setOpen] = usePersistentExpansion(`exchange:${halves[0].blockId ?? halves[0].key}`, false)
  const peer = usePeer(halves)
  const openTab = useOpenTab(exchange, peer, onPeek)
  const chevron = useRef<HTMLButtonElement>(null)
  // The summary line goes away as it opens the card, so the focus moves to what closes it again.
  const openFromSummary = () => {
    chevron.current?.focus({ preventScroll: true })
    setOpen(true)
  }
  const failed = state === 'failed'
  const bodyId = `exchange-body-${exchange.id}`

  return (
    <Arriving arrival={arrival}>
      <div
        role="group"
        aria-label={cardLabel(exchange, peer, state)}
        data-exchange={state}
        data-source-message-id={halves[halves.length - 1].messageId}
        className={threadCardClass(failed ? 'danger' : 'default')}
      >
        <CardHeader halves={halves} state={state} peer={peer} open={open} bodyId={bodyId} onToggle={() => setOpen(!open)} onOpenTab={openTab} chevron={chevron} />
        <div id={bodyId}>
          <CardBody halves={halves} open={open} name={peer.name} failed={failed} onOpen={openFromSummary} />
        </div>
      </div>
    </Arriving>
  )
}
