import { useEffect, useId, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { ChevronRight, DollarSign, Gauge, ListTodo, Paperclip, PanelRightOpen, Plug, Users, Clock, Bot, FileText, Image as ImageIcon } from '@/components/ui/icon'
import { ChildSessionsList, useSessionChildren } from '@/components/chat/session-detach-panel'
import { useOpenGatewayFile, useOpenTodo } from '@/components/chat/file-open-context'
import { FileLinkSessionContext } from '@/components/chat/file-link-session-context'
import { useCompactFlow } from '@/components/chat/session-status/use-compact-flow'
import { ContextWindowBody, hasContextWindow, type CompactFlow } from './context-window'
import { StatusCircle } from '@/routes/todos/state-glyph'
import { STATUS_LABEL } from '@/lib/todos'
import type { WorkItemStatusWire } from '@/lib/api'
import { todoPath } from '@/lib/todo-id'
import { engineDisplayName } from '@/lib/engine-names'
import { gatewayFileRef, viewHref } from '@/lib/gateway-file'
import { cn } from '@/lib/utils'
import { formatWhen } from '@/lib/schedule-time'
import { requestScheduledEdit } from '@/components/chat/scheduled-edit-request'
import { useSessionInspector, type ScheduledSend, type InspectorAttachment, type InspectorTodo, type SessionInspectorWire } from './inspector-api'
import { takeInspectorReveal, useInspectorReveal, type InspectorSection } from './inspector-store'

/**
 * The chat's context inspector (spec 014 US4): everything about the session that is not the
 * conversation, beside it. Each section shows what the gateway has, or is not drawn at all; nothing
 * is filled in. Its data comes from three reads: the inspector route, `context-usage` (the meter and
 * Compact now) and `children` (teammates). Switching the model uses the composer's own chooser,
 * passed in as `modelControl`, so a switch runs exactly as it did from the composer.
 */

export interface ChatInspectorProps {
  sessionId: string
  /** The pane's turn flag: a running turn blocks a manual compact. */
  loading: boolean
  status?: string | null
  lastContextTokens?: number | null
  liveContextTokens?: number | null
  /** The model and effort chooser (Switch). */
  modelControl: ReactNode
  /** The usage-limit fallback control. */
  fallbackControl: ReactNode
  onClose: () => void
  /** `column` beside the chat; `overlay` over a narrow pane's right side; `sheet` in a phone's sheet. */
  layout: 'column' | 'overlay' | 'sheet'
  /** Space kept clear at the top for a header floating over the pane. */
  topInset?: string
  /** The compact flow when something beside the inspector shows it too (the phone's context line); else its own. */
  compactFlow?: CompactFlow
}

const LABEL = 'text-[var(--text-tertiary)]'
const VALUE = 'min-w-0 text-[var(--text-secondary)]'

function isStatus(status: string): status is WorkItemStatusWire {
  return Object.prototype.hasOwnProperty.call(STATUS_LABEL, status)
}

export function ChatInspector(props: ChatInspectorProps) {
  const { sessionId, layout, onClose, topInset } = props
  const { data } = useSessionInspector(sessionId)
  const children = useSessionChildren(sessionId)
  const reveal = useInspectorReveal(sessionId)
  return (
    <aside
      aria-label="Context inspector"
      data-chat-inspector={layout}
      data-pane-focus-preserving
      className={cn(
        'flex min-h-0 flex-col text-[length:var(--text-footnote)]',
        layout === 'column' && 'w-[288px] shrink-0 border-l border-[var(--separator)] bg-surface',
        layout === 'overlay' && 'absolute inset-y-0 right-0 z-[8] w-[min(320px,100%)] bg-overlay shadow-overlay',
        // In the sheet the box draws the surface; the inspector fills what is left under its title and scrolls (D19).
        layout === 'sheet' && 'w-full flex-1',
      )}
      style={topInset ? { paddingTop: topInset } : undefined}
    >
      {layout !== 'sheet' && (
        <header className="flex h-11 shrink-0 items-center gap-2 border-b border-[var(--separator)] pl-4 pr-1.5">
          <h2 className="text-[length:var(--text-subheadline)] font-[var(--weight-semibold)] text-[var(--text-primary)]">Context</h2>
          <Button variant="ghost" size="icon-sm" className="ml-auto" aria-label="Hide the context inspector" title="Hide the context inspector" onClick={onClose}>
            <PanelRightOpen aria-hidden />
          </Button>
        </header>
      )}
      <FileLinkSessionContext.Provider value={sessionId}>
        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-3 pt-1">
          <TodosSection data={data} reveal={reveal} sessionId={sessionId} />
          <ModelSection data={data} {...props} reveal={reveal} />
          <ContextSection {...props} reveal={reveal} />
          {children.hasChildren && (
            <Section id="teammates" title="Teammates" icon={<Users aria-hidden />} count={children.byId.size} sessionId={sessionId} reveal={reveal}>
              <ChildSessionsList sessionId={sessionId} state={children} />
            </Section>
          )}
          <AttachmentsSection attachments={data?.attachments ?? []} sessionId={sessionId} reveal={reveal} />
          <ToolsSection data={data} sessionId={sessionId} reveal={reveal} />
          <SpendSection data={data} sessionId={sessionId} reveal={reveal} />
          <ScheduledSection data={data} sessionId={sessionId} reveal={reveal} onPick={layout === 'column' ? undefined : onClose} />
        </div>
      </FileLinkSessionContext.Provider>
    </aside>
  )
}

type Reveal = ReturnType<typeof useInspectorReveal>

interface SectionProps {
  id: InspectorSection
  title: string
  icon: ReactNode
  count?: number
  defaultOpen?: boolean
  sessionId: string
  reveal: Reveal
  children: ReactNode
}

/** A collapsible section. A reveal naming it opens it and scrolls it into view, once. */
function Section({ id, title, icon, count, defaultOpen = false, sessionId, reveal, children }: SectionProps) {
  const [open, setOpen] = useState(defaultOpen)
  const bodyId = useId()
  const ref = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!reveal || reveal.section !== id) return
    setOpen(true)
    ref.current?.scrollIntoView?.({ block: 'nearest' })
    takeInspectorReveal(sessionId, reveal.seq)
  }, [reveal, id, sessionId])
  return (
    <section ref={ref} aria-label={title} data-inspector-section={id} className="border-b border-[var(--separator)] last:border-b-0">
      {/* The row's own padding keeps its rounded highlight off the dividers above and below. */}
      <h3 className="m-0 py-1.5">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={() => setOpen((was) => !was)}
          className="flex min-h-11 w-full items-center gap-2 rounded-[var(--radius-md)] px-2 text-left text-[length:var(--text-footnote)] font-[var(--weight-semibold)] text-[var(--text-secondary)] transition-colors hover:bg-[var(--fill-secondary)] hover:text-[var(--text-primary)] md:min-h-9 [&_svg]:size-4 [&_svg]:shrink-0"
        >
          <span className="text-[var(--text-tertiary)]">{icon}</span>
          <span className="flex-1">{title}</span>
          {count !== undefined && count > 0 && <span className={cn(LABEL, 'tabular-nums font-[var(--weight-regular)]')}>{count}</span>}
          <ChevronRight aria-hidden className={cn('text-[var(--text-tertiary)] transition-transform', open && 'rotate-90')} />
        </button>
      </h3>
      {open && <div id={bodyId} className="px-2 pb-3 pt-0.5">{children}</div>}
    </section>
  )
}

/* ── Todos ─────────────────────────────────────────────── */

function TodosSection({ data, sessionId, reveal }: { data?: SessionInspectorWire; sessionId: string; reveal: Reveal }) {
  if (!data) return null
  const { main, others } = data.todos
  if (!main && others.length === 0) return null
  return (
    <Section id="todos" title="Todos" icon={<ListTodo aria-hidden />} count={(main ? 1 : 0) + others.length} defaultOpen sessionId={sessionId} reveal={reveal}>
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {main && <li><TodoRow todo={main} main sessionId={sessionId} /></li>}
        {others.map((todo) => <li key={todo.id}><TodoRow todo={todo} sessionId={sessionId} /></li>)}
      </ul>
    </Section>
  )
}

function useTodoOpen(id: string, sessionId: string) {
  const openTodo = useOpenTodo()
  return (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    if (openTodo?.(id, sessionId)) {
      event.preventDefault()
      event.stopPropagation()
    }
  }
}

function TodoRow({ todo, main = false, sessionId }: { todo: InspectorTodo; main?: boolean; sessionId: string }) {
  const onClick = useTodoOpen(todo.id, sessionId)
  const known = isStatus(todo.status)
  const statusLabel = known ? STATUS_LABEL[todo.status as WorkItemStatusWire] : todo.status
  return (
    <Link
      to={todoPath(todo.id)}
      onClick={onClick}
      title={`${todo.id} · ${todo.title}`}
      data-inspector-todo={todo.id}
      className="flex min-h-11 items-start gap-2 rounded-[var(--radius-md)] px-2 py-1.5 text-[var(--text-primary)] no-underline transition-colors hover:bg-[var(--fill-secondary)] md:min-h-0"
    >
      {known ? <StatusCircle status={todo.status as WorkItemStatusWire} size={14} className="mt-0.5 shrink-0" decorative /> : null}
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-center gap-1.5">
          <span className="font-[family-name:var(--font-mono)] text-[length:var(--text-caption1)] text-[var(--text-secondary)]">{todo.id}</span>
          {main && <span className="rounded-[var(--radius-sm)] bg-[var(--accent-fill)] px-1.5 text-[length:var(--text-caption2)] font-[var(--weight-semibold)] text-[var(--accent-soft-foreground)]">Main</span>}
          <span className="ml-auto shrink-0 text-[length:var(--text-caption2)] text-[var(--text-tertiary)]">{statusLabel}</span>
        </span>
        <span className={cn('min-w-0 text-[length:var(--text-footnote)]', main ? 'line-clamp-2' : 'truncate text-[var(--text-secondary)]')}>{todo.title}</span>
      </span>
    </Link>
  )
}

/* ── Model ─────────────────────────────────────────────── */

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-8 items-center justify-between gap-3">
      <dt className={LABEL}>{label}</dt>
      <dd className={cn(VALUE, 'm-0 flex min-w-0 justify-end')}>{children}</dd>
    </div>
  )
}

function ModelSection({ data, modelControl, fallbackControl, sessionId, reveal }: { data?: SessionInspectorWire; sessionId: string; reveal: Reveal } & Pick<ChatInspectorProps, 'modelControl' | 'fallbackControl'>) {
  const engine = data?.engine
  return (
    <Section id="model" title="Model" icon={<Bot aria-hidden />} defaultOpen sessionId={sessionId} reveal={reveal}>
      <dl className="m-0 flex flex-col">
        {engine && <Row label="Engine">{engineDisplayName(engine.engine)}</Row>}
        {/* The chooser names the model, effort, engine and account, so it gets the full width rather than a value's half. */}
        <div className="flex flex-col gap-0.5 py-1">
          <dt className={LABEL}>Model</dt>
          <dd className="m-0 -mx-1.5 flex min-w-0" data-inspector-model-control>{modelControl}</dd>
        </div>
        <Row label="Fallback">{fallbackControl}</Row>
        {engine?.fallback && engine.fallback.chain.length > 0 && (
          <p className="m-0 mb-1 text-right text-[length:var(--text-caption2)] text-[var(--text-tertiary)]" data-testid="inspector-fallback-chain">
            {engine.fallback.active ? 'On a fallback · ' : 'Then '}{engine.fallback.chain.join(' → ')}
          </p>
        )}
        {engine?.engine === 'claude' && <Row label="Profile"><span className="truncate">{engine.profile ?? 'Own login'}</span></Row>}
      </dl>
    </Section>
  )
}

/* ── Context window ────────────────────────────────────── */

type ContextSectionProps = Pick<ChatInspectorProps, 'sessionId' | 'loading' | 'status' | 'lastContextTokens' | 'liveContextTokens' | 'compactFlow'> & { reveal: Reveal }

/** The context window and Compact now, over the flow it is given or one of its own. */
function ContextSection({ compactFlow, ...props }: ContextSectionProps) {
  return compactFlow ? <ContextSectionView {...props} flow={compactFlow} /> : <OwnFlowContextSection {...props} />
}

function OwnFlowContextSection(props: Omit<ContextSectionProps, 'compactFlow'>) {
  const { sessionId, loading, status, lastContextTokens, liveContextTokens } = props
  const flow = useCompactFlow({ sessionId, loading, status, lastContextTokens, liveContextTokens })
  return <ContextSectionView {...props} flow={flow} />
}

function ContextSectionView({ sessionId, loading, reveal, flow }: Pick<ContextSectionProps, 'sessionId' | 'loading' | 'reveal'> & { flow: CompactFlow }) {
  if (!hasContextWindow(flow)) return null
  return (
    <Section id="context" title="Context window" icon={<Gauge aria-hidden />} defaultOpen sessionId={sessionId} reveal={reveal}>
      <ContextWindowBody flow={flow} loading={loading} />
    </Section>
  )
}

/* ── Attachments ───────────────────────────────────────── */

function AttachmentsSection({ attachments, sessionId, reveal }: { attachments: InspectorAttachment[]; sessionId: string; reveal: Reveal }) {
  const open = useOpenGatewayFile()
  const files = attachments.flatMap((attachment) => {
    const ref = gatewayFileRef(attachment.url, attachment.name)
    return ref ? [{ attachment, ref }] : []
  })
  if (files.length === 0) return null
  return (
    <Section id="attachments" title="Attachments" icon={<Paperclip aria-hidden />} count={files.length} sessionId={sessionId} reveal={reveal}>
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {files.map(({ attachment, ref }) => (
          <li key={ref.url}>
            <a
              href={viewHref(ref)}
              onClick={(event) => { open(ref, event) }}
              className="flex min-h-11 items-center gap-2 rounded-[var(--radius-md)] px-2 text-[var(--text-primary)] no-underline transition-colors hover:bg-[var(--fill-secondary)] md:min-h-8 [&_svg]:size-4 [&_svg]:shrink-0"
            >
              <span className="text-[var(--text-tertiary)]">{attachment.kind === 'image' ? <ImageIcon aria-hidden /> : <FileText aria-hidden />}</span>
              <span className="min-w-0 flex-1 truncate">{ref.name}</span>
              {attachment.size !== null && <span className={cn(LABEL, 'shrink-0 tabular-nums text-[length:var(--text-caption2)]')}>{formatBytes(attachment.size)}</span>}
            </a>
          </li>
        ))}
      </ul>
    </Section>
  )
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`
}

/* ── Skills and MCP servers ───────────────────────────── */

const SKILLS_SHOWN = 12

function Chips({ names }: { names: string[] }) {
  return (
    <ul className="m-0 flex list-none flex-wrap gap-1 p-0">
      {names.map((name) => (
        <li key={name} className="rounded-[var(--radius-sm)] bg-[var(--fill-tertiary)] px-1.5 py-0.5 font-[family-name:var(--font-mono)] text-[length:var(--text-caption2)] text-[var(--text-secondary)]">{name}</li>
      ))}
    </ul>
  )
}

function ToolsSection({ data, sessionId, reveal }: { data?: SessionInspectorWire; sessionId: string; reveal: Reveal }) {
  const [allSkills, setAllSkills] = useState(false)
  if (!data || (data.skills.length === 0 && data.mcpServers.length === 0)) return null
  const skills = allSkills ? data.skills : data.skills.slice(0, SKILLS_SHOWN)
  const hidden = data.skills.length - skills.length
  return (
    <Section id="tools" title="Skills and MCP servers" icon={<Plug aria-hidden />} sessionId={sessionId} reveal={reveal}>
      {data.mcpServers.length > 0 && (
        <div className="mb-2.5">
          <p className={cn(LABEL, 'm-0 mb-1 text-[length:var(--text-caption1)]')}>MCP servers</p>
          <Chips names={data.mcpServers} />
        </div>
      )}
      {data.skills.length > 0 && (
        <div>
          <p className={cn(LABEL, 'm-0 mb-1 text-[length:var(--text-caption1)]')}>Skills</p>
          <Chips names={skills} />
          {hidden > 0 && (
            <Button variant="link" size="xs" className="mt-1 px-0" onClick={() => setAllSkills(true)}>{hidden} more</Button>
          )}
        </div>
      )}
    </Section>
  )
}

/* ── Spend ───────────────────────────────────────────── */

function SpendSection({ data, sessionId, reveal }: { data?: SessionInspectorWire; sessionId: string; reveal: Reveal }) {
  if (!data || data.spendUsd === null) return null
  return (
    <Section id="spend" title="Spend" icon={<DollarSign aria-hidden />} defaultOpen sessionId={sessionId} reveal={reveal}>
      <dl className="m-0"><Row label="This chat"><span className="font-[family-name:var(--font-mono)] tabular-nums" data-testid="inspector-spend">{formatUsd(data.spendUsd)}</span></Row></dl>
    </Section>
  )
}

/* ── Scheduled sends ─────────────────────────────────── */

/**
 * The chat's pending send-later messages, earliest first. A row opens that message's editor in the strip above the composer.
 * Where the inspector covers the chat (the sheet, the overlay), `onPick` closes it so the editor is not left hidden behind it.
 */
function ScheduledSection({ data, sessionId, reveal, onPick }: { data?: SessionInspectorWire; sessionId: string; reveal: Reveal; onPick?: () => void }) {
  const sends: ScheduledSend[] = data?.scheduledSends ?? []
  if (sends.length === 0) return null
  const now = new Date()
  return (
    <Section id="scheduled" title="Scheduled sends" icon={<Clock aria-hidden />} count={sends.length} defaultOpen sessionId={sessionId} reveal={reveal}>
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0">
        {sends.map((send) => (
          <li key={send.id}>
            <button
              type="button"
              data-inspector-scheduled={send.id}
              title={send.preview}
              onClick={() => { requestScheduledEdit(sessionId, send.id); onPick?.() }}
              className="flex min-h-11 w-full flex-col items-start gap-0.5 rounded-[var(--radius-md)] px-2 py-1.5 text-left text-[var(--text-primary)] transition-colors hover:bg-[var(--fill-secondary)] md:min-h-0"
            >
              <span className="text-[length:var(--text-caption1)] font-[var(--weight-semibold)] tabular-nums text-[var(--text-secondary)]">{formatWhen(send.at, now)}</span>
              <span className="line-clamp-2 min-w-0 max-w-full [overflow-wrap:anywhere] text-[length:var(--text-footnote)]">{send.preview}</span>
            </button>
          </li>
        ))}
      </ul>
    </Section>
  )
}

export function formatUsd(usd: number): string {
  return usd > 0 && usd < 0.01 ? '<$0.01' : `$${usd.toFixed(2)}`
}
