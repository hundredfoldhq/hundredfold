import { ChevronLeft, X } from '@/components/ui/icon'
import { useEffect, useState } from 'react'
import { usePaneTabsStrip } from '@/components/chat/pane-tabs-context'
import { ChatPaneSessionMenu } from '@/components/chat/chat-pane-session-menu'
import type { PaneSessionActions } from '@/components/chat/pane-session-actions'
import { splitTitleId } from '@/components/chat/chat-tabs'
import type { Session } from '@/components/chat/session-signals'
import type { BackgroundActivity, DelegatedActivity, EnginesResponse } from '@/lib/api'
import { useAgentEmoji } from '@/components/ui/agent-emoji'
import { engineDisplayName } from '@/lib/engine-names'
import { isTerminalSession } from '@/lib/terminal-session'
import { TERMINAL_AVATAR } from '@/components/ui/employee-avatar'
import type { ViewMode } from '@/lib/view-mode'
import { dragRegionProps } from '@/components/shell/window-chrome/window-chrome'
import { WindowDragSpace, loneLabelGrowClass } from '@/components/shell/window-chrome/drag-space'

const UUID_PATTERN = /\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/i

export function safePaneTitle(value: unknown): string | undefined {
  const title = typeof value === 'string' ? value.trim() : ''
  return title && !UUID_PATTERN.test(title) ? title : undefined
}

export function resolvePaneTitle(...values: unknown[]): string {
  return values.map(safePaneTitle).find(Boolean) ?? 'Chat'
}

function paneEmployee(current: unknown, fallback: unknown, portalName: string): string {
  return safePaneTitle(current) ?? safePaneTitle(fallback) ?? portalName.toLowerCase()
}

function paneStatus(current: unknown, running: boolean): string | undefined {
  if (running) return 'running'
  return typeof current === 'string' ? current : undefined
}

function paneDelegatedActivity(
  live: DelegatedActivity | null | undefined,
  current: DelegatedActivity | null | undefined,
): DelegatedActivity | null {
  return live === undefined ? current ?? null : live
}

export function paneTitleBarState(input: {
  sessionId: string | null
  currentSession: Record<string, unknown> | null
  loading: boolean
  turnPending: boolean
  backgroundActivity: BackgroundActivity | null
  delegatedActivity: DelegatedActivity | null | undefined
  paneTitle?: string
  paneEmployee?: string
  portalName: string
}): { title: string; employee: string; session: Session } {
  const current = (input.currentSession ?? {}) as Session
  return {
    title: resolvePaneTitle(input.currentSession?.title, input.paneTitle),
    employee: paneEmployee(input.currentSession?.employee, input.paneEmployee, input.portalName),
    session: {
      ...current,
      id: input.sessionId ?? 'new',
      status: paneStatus(input.currentSession?.status, input.loading || input.turnPending),
      backgroundActivity: input.backgroundActivity,
      delegatedActivity: paneDelegatedActivity(input.delegatedActivity, current.delegatedActivity),
    },
  }
}

/** Engines whose terminal and chat turns cannot share a session, so the view stays put while a turn runs. */
export function viewSwitchLockedEngine(engine: string | undefined, engineRegistry?: EnginesResponse): boolean {
  return engine !== undefined && engineRegistry?.engines?.[engine]?.ptyLockedDuringTurn === true
}

export function viewSwitchLockedTitle(engine: string | undefined): string {
  return `${engineDisplayName(engine ?? '')} view switching is locked while a turn is running`
}

/** Why the CLI view is off for an engine the registry does not (yet) offer it for. */
export function cliUnavailableTitle(engineRegistry?: EnginesResponse): string {
  return engineRegistry ? 'CLI view is not available for this engine' : 'Checking which engines offer a CLI view…'
}

function cliTitleFor(engine: string | undefined, locked: boolean, available: boolean, engineRegistry?: EnginesResponse): string | undefined {
  if (locked) return viewSwitchLockedTitle(engine)
  return available ? undefined : cliUnavailableTitle(engineRegistry)
}

/**
 * `turnRunning` is whether a turn is live now. It defaults to the session's status, which in a pane also
 * reads "running" for a turn that was stopped and never answered; a pane passes the live signal itself.
 */
export function paneViewControls(session: Session, engineRegistry?: EnginesResponse, turnRunning = session.status === 'running') {
  const engine = typeof session.engine === 'string' ? session.engine : undefined
  if (isTerminalSession(session)) return { cliModeAvailable: false, viewSwitchLocked: false, cliTitle: 'A terminal has no separate CLI view' }
  const cliModeAvailable = !engine || engineRegistry?.engines?.[engine]?.supportsPty === true
  const viewSwitchLocked = viewSwitchLockedEngine(engine, engineRegistry) && turnRunning
  return {
    cliModeAvailable,
    viewSwitchLocked,
    cliTitle: cliTitleFor(engine, viewSwitchLocked, cliModeAvailable, engineRegistry),
  }
}

interface ChatPaneTitleBarProps {
  active: boolean
  title: string
  employee: string
  session: Session
  backTo?: { label: string; onClick: () => void }
  /** Closes a pane with no tab strip (the "Open chat" picker); a pane with tabs closes them from the strip. */
  onClose?: () => void
  sessionActions?: PaneSessionActions
  viewMode?: ViewMode
  cliModeAvailable?: boolean
  viewSwitchLocked?: boolean
  cliTitle?: string
  /** Told of a rename made here, so the pane's other menu shows it too. */
  onRenamed?: (title: string) => void
}

/** A rename shows at once: the pane's record of the session does not follow it until it is read again. */
export function useRenamedTitle(sessionId: string, title: string): [string, (next: string) => void] {
  const [renamed, setRenamed] = useState<string>()
  useEffect(() => setRenamed(undefined), [sessionId, title])
  return [renamed ?? title, setRenamed]
}

function PaneTitleActions({ title, session, onClose, sessionActions, onRenamed, viewMode, cliModeAvailable, viewSwitchLocked, cliTitle }: Pick<ChatPaneTitleBarProps, 'title' | 'session' | 'onClose' | 'sessionActions' | 'viewMode' | 'cliModeAvailable' | 'viewSwitchLocked' | 'cliTitle'> & { onRenamed: (title: string) => void }) {
  if (!sessionActions && !onClose) return null
  return (
    <span data-testid="chat-pane-title-actions" className="group/title-actions relative flex h-full shrink-0 items-center justify-end">
      {sessionActions ? (
        <ChatPaneSessionMenu
          title={title}
          session={session}
          actions={sessionActions}
          onRenamed={onRenamed}
          viewMode={viewMode ?? 'chat'}
          cliModeAvailable={cliModeAvailable ?? false}
          viewSwitchLocked={viewSwitchLocked ?? false}
          cliTitle={cliTitle}
        />
      ) : null}
      {onClose ? <button
        type="button"
        data-pane-focus-preserving
        aria-label={`Close ${title}`}
        onClick={(event) => {
          event.stopPropagation()
          onClose()
        }}
        className="grid size-[26px] place-items-center rounded-[var(--radius-sm)] border-0 bg-transparent text-[var(--text-secondary)] opacity-0 transition-[color,opacity] duration-[var(--duration-fast)] hover:bg-[var(--fill-secondary)] hover:text-[var(--text-primary)] focus-visible:opacity-100 group-hover/chat-pane:opacity-100 group-focus-within/title-actions:opacity-100"
      >
        <X size={14} aria-hidden />
      </button> : null}
    </span>
  )
}

/** The label of a pane that has no strip, where a strip's tab would be: its employee's emoji and its title. */
function LonePaneLabel({ active, employee, title }: { active: boolean; employee: string; title: string }) {
  const { id, rest } = splitTitleId(title)
  const emojiFor = useAgentEmoji()
  return (
    <>
      <span
        aria-hidden
        data-chat-pane-emoji
        className={`shrink-0 leading-none transition-opacity duration-[var(--duration-fast)] ${active ? 'opacity-100' : 'opacity-50'}`}
      >
        {employee === TERMINAL_AVATAR ? '\u{1F5A5}\uFE0F' : emojiFor(employee)}
      </span>
      <span
        title={title}
        data-chat-pane-title
        className={`min-w-0 ${loneLabelGrowClass()} truncate text-[length:var(--text-subheadline)] transition-colors duration-[var(--duration-fast)] ${active ? 'font-[var(--weight-medium)] text-[var(--text-primary)]' : 'font-[var(--weight-regular)] text-[var(--text-tertiary)]'}`}
      >
        {id ? <span className={`transition-colors duration-[var(--duration-fast)] ${active ? 'text-[var(--text-secondary)]' : 'text-[var(--text-quaternary)]'}`}>{id} </span> : null}
        <span>{rest}</span>
      </span>
      <WindowDragSpace />
    </>
  )
}

/** The bar's left inset: a strip of tabs runs to the pane's edge (it has its own inset, and fades its tabs there), where a lone tab or a back link keeps it. */
function barInset(hasStrip: boolean, hasBack: boolean): string {
  return hasStrip && !hasBack ? 'pl-0' : 'pl-[12px]'
}

export function ChatPaneTitleBar({ active, title, employee, session, backTo, onClose, sessionActions, viewMode, cliModeAvailable, viewSwitchLocked, cliTitle, onRenamed }: ChatPaneTitleBarProps) {
  const [visibleTitle, setRenamedTitle] = useRenamedTitle(session.id, title)
  const renamed = (next: string) => { setRenamedTitle(next); onRenamed?.(next) }
  const tabs = usePaneTabsStrip(session.id)

  return (
    <div
      data-testid="chat-pane-title-bar" data-pane-bar data-chat-pane-titlebar={String(active)} data-window-top-row=""
      {...dragRegionProps(undefined, tabs !== null)}
      className={`flex h-[34px] shrink-0 items-center gap-2 px-[8px] ${barInset(tabs !== null, backTo !== undefined)}`}
    >
      {backTo ? (
        <button
          type="button"
          data-pane-focus-preserving
          aria-label={`Back to ${backTo.label}`}
          title={`Back to ${backTo.label}`}
          onClick={(event) => { event.stopPropagation(); backTo.onClick() }}
          className="inline-flex min-w-0 shrink-0 items-center gap-0.5 text-[length:var(--text-footnote)] font-[var(--weight-medium)] text-[var(--text-tertiary)] transition-colors duration-[var(--duration-fast)] hover:text-[var(--text-primary)]"
        >
          <ChevronLeft size={14} aria-hidden className="shrink-0" />
          <span className="max-w-[90px] truncate">{backTo.label}</span>
        </button>
      ) : null}
      {tabs ?? <LonePaneLabel active={active} employee={employee} title={visibleTitle} />}
      <PaneTitleActions title={visibleTitle} session={session} onClose={tabs === null ? onClose : undefined} sessionActions={sessionActions} onRenamed={renamed} viewMode={viewMode} cliModeAvailable={cliModeAvailable} viewSwitchLocked={viewSwitchLocked} cliTitle={cliTitle} />
    </div>
  )
}
