import { useEffect, useState, type MouseEvent, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import { Button } from '@/components/ui/button'
import { DollarSign, Gauge, ListTodo, Paperclip, Plug, Users, Clock, Bot } from '@/components/ui/icon'
import { fileTypeHint } from '@/lib/file-type-hints'
import { FileTypeIcon } from '@/lib/file-type-icon'
import { ChildSessionsList, useSessionChildren } from '@/components/chat/session-detach-panel'
import { useOpenGatewayFile, useOpenTodo } from '@/components/chat/file-open-context'
import { FileLinkSessionContext } from '@/components/chat/file-link-session-context'
import { useCompactFlow } from '@/components/chat/session-status/use-compact-flow'
import { ContextWindowBody, ContextWindowSummary, hasContextWindow, type CompactFlow } from './context-window'
import { StatusCircle } from '@/routes/todos/state-glyph'
import { STATUS_LABEL } from '@/lib/todos'
import type { WorkItemStatusWire } from '@/lib/api'
import { todoPath } from '@/lib/todo-id'
import { gatewayFileRef, viewHref } from '@/lib/gateway-file'
import { cn } from '@/lib/utils'
import { formatWhen } from '@/lib/schedule-time'
import { requestScheduledEdit } from '@/components/chat/scheduled-edit-request'
import { useSessionInspector, type ScheduledSend, type InspectorAttachment, type InspectorTodo, type SessionInspectorWire } from './inspector-api'
import { setInspectorTab, type InspectorTab, takeInspectorReveal, useInspectorReveal, useInspectorTab } from './inspector-store'
import { SessionsPanel } from './sessions-panel'
import type { PaneSessionActions } from '@/components/chat/pane-session-actions'
import type { Session } from '@/components/chat/session-signals'
import { InspectorFrame, INSPECTOR_LABEL as LABEL, TAB_LABEL, InspectorRow as Row, InspectorSectionBlock as Section, type InspectorLayout, type InspectorReveal as Reveal } from './inspector-frame'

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
  /** The usage-limit fallback block (session-fallback.tsx): the mode, the chain and the way to edit it. */
  fallbackControl: ReactNode
  /** What the session is working on beyond the turn in the transcript (background work, a wait on the terminal); draws nothing when idle. */
  statusControl?: ReactNode
  /** The chat's own record, so its Sessions tab can place it when the loaded session list does not hold it. */
  session?: Session
  /** What a session row's menu does (pin, rename, archive, delete). Without them there is no Sessions tab, only Context. */
  sessionActions?: PaneSessionActions
  onClose: () => void
  /** `column` beside the chat; `overlay` over a narrow pane's right side; `sheet` in a phone's sheet. */
  layout: InspectorLayout
  /** Space kept clear at the top for a header floating over the pane. */
  topInset?: string
  /** The compact flow when something beside the inspector shows it too (the phone's context line); else its own. */
  compactFlow?: CompactFlow
}

/** The session's live status, above the sections: where "working" is told now that the composer does not carry it. A flex row, so what it holds shrinks to the bar rather than run past it. */
function StatusBlock({ children }: { children: ReactNode }) {
  return <div data-inspector-status className="flex px-2 py-2 empty:hidden">{children}</div>
}

function isStatus(status: string): status is WorkItemStatusWire {
  return Object.prototype.hasOwnProperty.call(STATUS_LABEL, status)
}

export function ChatInspector(props: ChatInspectorProps) {
  const { sessionId, layout, onClose, topInset, sessionActions } = props
  const shownTab = useInspectorTab(sessionId)
  const tab = sessionActions ? shownTab : 'context'
  const tabs = sessionActions && layout === 'sheet' ? { active: tab, onSelect: (next: InspectorTab) => (next === tab ? onClose() : setInspectorTab(sessionId, next)) } : undefined
  const reveal = useInspectorReveal(sessionId)
  // A reveal of the Sessions tab has no section to take it, so it is taken once the tab is up.
  useEffect(() => { if (reveal?.section === 'sessions' && tab === 'sessions') takeInspectorReveal(sessionId, reveal.seq) }, [reveal, tab, sessionId])
  return (
    <InspectorFrame layout={layout} onClose={onClose} topInset={topInset} title={TAB_LABEL[tab]} tabs={tabs}>
      <FileLinkSessionContext.Provider value={sessionId}>
        <StatusBlock>{props.statusControl}</StatusBlock>
        {tab === 'sessions' && sessionActions ? (
          <SessionsPanel sessionId={sessionId} current={props.session} actions={sessionActions} />
        ) : (
          <ContextTab {...props} reveal={reveal} />
        )}
      </FileLinkSessionContext.Provider>
    </InspectorFrame>
  )
}

function ContextTab(props: ChatInspectorProps & { reveal: Reveal }) {
  const { sessionId, layout, reveal } = props
  const { data } = useSessionInspector(sessionId)
  const children = useSessionChildren(sessionId)
  return (
    <>
      <TodosSection data={data} reveal={reveal} sessionId={sessionId} />
      <ModelSection {...props} reveal={reveal} />
      <ContextSection {...props} reveal={reveal} />
      {children.hasChildren && (
        <Section id="teammates" title="Teammates" icon={<Users aria-hidden />} count={children.byId.size} sessionId={sessionId} reveal={reveal}>
          <ChildSessionsList sessionId={sessionId} state={children} />
        </Section>
      )}
      <AttachmentsSection attachments={data?.attachments ?? []} sessionId={sessionId} reveal={reveal} />
      <ToolsSection data={data} sessionId={sessionId} reveal={reveal} />
      <SpendSection data={data} sessionId={sessionId} reveal={reveal} />
      <ScheduledSection data={data} sessionId={sessionId} reveal={reveal} onPick={layout === 'column' ? undefined : props.onClose} />
    </>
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

function ModelSection({ modelControl, fallbackControl, sessionId, reveal }: { sessionId: string; reveal: Reveal } & Pick<ChatInspectorProps, 'modelControl' | 'fallbackControl'>) {
  return (
    <Section id="model" title="Model" icon={<Bot aria-hidden />} defaultOpen sessionId={sessionId} reveal={reveal}>
      <dl className="m-0 flex flex-col">
        {/* Each fact is a label over its value, on one left edge. The chooser names the engine and account as well as
            the model, so neither has a row of its own. */}
        <div className="flex flex-col gap-0.5 py-1">
          <dt className={LABEL}>Model</dt>
          <dd className="m-0 -mx-1.5 flex min-w-0" data-inspector-model-control>{modelControl}</dd>
        </div>
        {fallbackControl}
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
    <Section id="context" title="Context window" icon={<Gauge aria-hidden />} summary={<ContextWindowSummary flow={flow} />} defaultOpen sessionId={sessionId} reveal={reveal}>
      <ContextWindowBody flow={flow} loading={loading} />
    </Section>
  )
}

/* ── Attachments ───────────────────────────────────────── */

function AttachmentsSection({ attachments, sessionId, reveal }: { attachments: InspectorAttachment[]; sessionId: string; reveal: Reveal }) {
  const open = useOpenGatewayFile()
  const files = attachments.flatMap((attachment) => {
    const ref = gatewayFileRef(attachment.url, attachment.name, attachment.kind === 'image' ? 'image/*' : undefined)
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
              <span className="text-[var(--text-tertiary)]"><FileTypeIcon mime={fileTypeHint(ref.url)} name={ref.name} aria-hidden /></span>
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
