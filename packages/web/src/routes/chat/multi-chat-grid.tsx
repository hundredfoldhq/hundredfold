import type { ComponentProps, ComponentType, ReactNode } from 'react'
import { ChatPane } from '@/components/chat/chat-pane'
import type { ReadAnchor } from '@/components/chat/transcript-virtualizer'
import { resolvePaneTitle, safePaneTitle } from '@/components/chat/chat-pane-title-bar'
import { PaneTabIdContext, usePaneTabsShown } from '@/components/chat/pane-tabs-context'
import { FileLinkSessionContext } from '@/components/chat/file-link-session-context'
import type { CommsPeekData } from '@/components/chat/thread-peek'
import type { DelegatedActivity } from '@/lib/api'
import type { ViewMode } from '@/lib/view-mode'
import { ChatGrid } from './chat-grid'
import { TERMINAL_AVATAR } from '@/components/ui/employee-avatar'
import { isTerminalSession } from '@/lib/terminal-session'
import { deriveChatGridIds } from './grid-placement'
import { isDocTabId, isNewChatTabId, parseNewChatTabId } from './layout/tab-kind'
import { useArrivedByTabSwitch } from '@/components/chat/tab-switch-mark'
import { SessionPicker } from './session-picker'
import type { SessionMeta } from './use-chat-pane-state'
import { currentWindowChromeKind } from '@/components/shell/window-chrome/window-chrome'

type PaneProps = ComponentProps<typeof ChatPane>
type PaneMetaUpdate = Parameters<NonNullable<PaneProps['onSessionMetaChange']>>[0]
type PaneRuntime = Pick<PaneProps, 'portalName' | 'subscribe' | 'engineRegistry' | 'connectionSeq' | 'skillsVersion'>

export { deriveChatGridIds } from './grid-placement'

interface MultiChatGridProps {
  sessionIds: string[]
  focusedId: string | null
  primary: {
    paneKey: string
    sessionId: string | null
    pendingUserMessage: PaneProps['pendingUserMessage']
    initialEmployee: PaneProps['initialEmployee']
    onSessionCreated: PaneProps['onSessionCreated']
    onNewChatEmployeeChange?: PaneProps['onNewChatEmployeeChange']
    viewMode: ViewMode
    focusTrigger: number
    delegatedActivity: DelegatedActivity | null | undefined
    /** Closes a sessionless composer pane, which owns no working-set member. */
    onClose?: () => void
  }
  viewport: { width: number; height: number; mobile?: boolean }
  /** The layout holds panes and no chat, and the route names none: no route composer pane is drawn (grid-placement.ts). */
  chatless?: boolean
  metaById: Record<string, SessionMeta>
  sessionTitleFor: (sessionId: string) => unknown
  runtime: PaneRuntime
  sessionActions?: PaneProps['sessionActions']
  backToFor?: (sessionId: string) => PaneProps['paneBackTo']
  copiedSessionId?: string | null
  scrollTopFor: (sessionId: string) => number | undefined
  /** Where the reader left a windowed transcript, as a row. Optional: `scrollTopFor` is the fallback. */
  anchorFor?: (sessionId: string) => ReadAnchor | undefined
  viewModeFor: (sessionId: string) => ViewMode
  focusTriggerFor: (sessionId: string) => number
  delegatedActivityFor: (sessionId: string) => DelegatedActivity | null | undefined
  onFocus: (sessionId: string) => void
  onRemove: (sessionId: string) => void
  onMeta: (sessionId: string, meta: PaneMetaUpdate) => void
  onNewMeta: (meta: PaneMetaUpdate) => void
  onPeek: (sessionId: string, peek: CommsPeekData) => void
  onNewChat: PaneProps['onNewChat']
  onRefresh: PaneProps['onRefresh']
  onContentReady?: PaneProps['onContentReady']
  onStartFreshChat: PaneProps['onStartFreshChat']
  pickerPane?: {
    paneKey: string
    onPick: (sessionId: string) => void
    onSessionCreated: NonNullable<PaneProps['onSessionCreated']>
    onClose: () => void
  }
  /** The layout's new-chat tabs (layout/tab-kind.ts): a composer pane each, keyed by its tab id. */
  newChat?: {
    /** The tab's first send made a session: it becomes that chat's tab, in place. */
    onSessionCreated: (tabId: string, sessionId: string, pending?: Parameters<NonNullable<PaneProps['onSessionCreated']>>[1]) => void
    onClose: (tabId: string) => void
    /** Whether closing the tab leaves anything to show; a lone new chat tab has no close to offer. */
    canClose?: (tabId: string) => boolean
    /** The employee picked in the tab's composer, before its first send (the phone's header names them). */
    onEmployeeChange?: (tabId: string, employee: string | null) => void
  }
  /** Lays the panes out in place of ChatGrid, with the same props (layout/split-chat-grid.tsx). */
  grid?: ComponentType<ComponentProps<typeof ChatGrid>>
}

function sessionForGridId(props: MultiChatGridProps, gridId: string): string | null {
  // A document-only pane's key is a document tab id: no session. The split grid handles those panes
  // itself. A new chat's pane is a composer, with no session until its first send.
  if (isDocTabId(gridId) || isNewChatTabId(gridId)) return null
  if (gridId === props.primary.paneKey) return props.primary.sessionId
  return gridId === props.pickerPane?.paneKey ? null : gridId
}

function viewModeForPane(owner: MultiChatGridProps, sessionId: string | null, cliAvailable: boolean): ViewMode {
  if (!sessionId) return owner.primary.viewMode
  return cliAvailable ? owner.viewModeFor(sessionId) : 'chat'
}

function focusTriggerForPane(owner: MultiChatGridProps, sessionId: string | null): number {
  return sessionId ? owner.focusTriggerFor(sessionId) : owner.primary.focusTrigger
}

function delegatedActivityForPane(owner: MultiChatGridProps, sessionId: string | null) {
  return sessionId ? owner.delegatedActivityFor(sessionId) : owner.primary.delegatedActivity
}

function updatePaneMeta(owner: MultiChatGridProps, sessionId: string | null, update: PaneMetaUpdate): void {
  // The payload wins: a pane can change identity without remounting (composer
  // adoption), so the id captured in this closure may already be a step behind.
  const owningId = update.sessionId || sessionId
  if (owningId) owner.onMeta(owningId, update)
  else owner.onNewMeta(update)
}

function paneScrollTop(owner: MultiChatGridProps, sessionId: string | null): number | undefined {
  return sessionId ? owner.scrollTopFor(sessionId) : undefined
}

function panePeek(owner: MultiChatGridProps, sessionId: string | null): PaneProps['onPeek'] {
  return sessionId ? (peek) => owner.onPeek(sessionId, peek) : undefined
}

function paneCliAvailable(owner: MultiChatGridProps, sessionId: string | null): boolean {
  const engine = sessionId ? owner.metaById[sessionId]?.engine : undefined
  return !engine || owner.runtime.engineRegistry?.engines?.[engine]?.supportsPty === true
}

/** Who the pane's chrome says it is. A terminal session is known
 *  from list meta, so it renders as a terminal before its detail loads. */
function paneIdentity(owner: MultiChatGridProps, sessionId: string | null): Pick<PaneProps, 'terminal' | 'paneEmployee'> {
  if (!sessionId) return { terminal: false, paneEmployee: undefined }
  const meta = owner.metaById[sessionId]
  if (isTerminalSession(meta)) return { terminal: true, paneEmployee: TERMINAL_AVATAR }
  return { terminal: false, paneEmployee: safePaneTitle(meta?.employee) }
}

function titleForGridId(owner: MultiChatGridProps, gridId: string): string {
  const sessionId = sessionForGridId(owner, gridId)
  if (!sessionId) return gridId === owner.pickerPane?.paneKey ? 'Open chat' : 'New chat'
  return resolvePaneTitle(owner.metaById[sessionId]?.title, owner.sessionTitleFor(sessionId))
}

function removeGridPane(owner: MultiChatGridProps, gridId: string): void {
  if (gridId === owner.pickerPane?.paneKey) {
    owner.pickerPane.onClose()
    return
  }
  if (isNewChatTabId(gridId)) {
    owner.newChat?.onClose(gridId)
    return
  }
  const sessionId = sessionForGridId(owner, gridId)
  if (sessionId) owner.onRemove(sessionId)
  // The composer pane has no session to remove: closing it hands the route back
  // to a live pane, which is what stops the grid reserving a composer slot.
  else if (gridId === owner.primary.paneKey) owner.primary.onClose?.()
}

/** Whether the pane's title bar offers a close: not for a composer with nothing behind it, whose close would do nothing. */
function closeOfferedFor(owner: MultiChatGridProps, gridId: string): boolean {
  if (gridId === owner.pickerPane?.paneKey) return true
  if (isNewChatTabId(gridId)) return owner.newChat?.canClose?.(gridId) ?? true
  if (sessionForGridId(owner, gridId)) return true
  return gridId !== owner.primary.paneKey || Boolean(owner.primary.onClose)
}

function paneChrome(owner: MultiChatGridProps, sessionId: string | null): Pick<PaneProps, 'sessionActions' | 'paneBackTo' | 'copyNotice'> {
  return {
    sessionActions: owner.sessionActions,
    paneBackTo: sessionId ? owner.backToFor?.(sessionId) : undefined,
    copyNotice: Boolean(sessionId && owner.copiedSessionId === sessionId),
  }
}

/** What a pane composes with when it has no session yet, by which composer it is: the route's own
 *  (primary), the "Open chat" picker, or a new chat tab of the layout, which becomes its chat in place. */
function paneComposer(owner: MultiChatGridProps, gridId: string): Pick<PaneProps, 'onSessionCreated' | 'initialEmployee' | 'pendingUserMessage' | 'newChatEmptyState' | 'onNewChatEmployeeChange'> {
  if (gridId === owner.primary.paneKey) {
    const { onSessionCreated, initialEmployee, pendingUserMessage, onNewChatEmployeeChange } = owner.primary
    return { onSessionCreated, initialEmployee, pendingUserMessage, onNewChatEmployeeChange }
  }
  const pickerPane = gridId === owner.pickerPane?.paneKey ? owner.pickerPane : undefined
  if (pickerPane) return { onSessionCreated: pickerPane.onSessionCreated, newChatEmptyState: <SessionPicker onPick={pickerPane.onPick} /> }
  const newChatTab = parseNewChatTabId(gridId)
  if (!newChatTab) return {}
  return {
    onSessionCreated: (createdId, pending) => owner.newChat?.onSessionCreated(gridId, createdId, pending),
    initialEmployee: newChatTab.employee ?? undefined,
    onNewChatEmployeeChange: (employee) => owner.newChat?.onEmployeeChange?.(gridId, employee),
  }
}

function GridChatPane({
  gridId,
  active,
  owner,
  multiPane,
}: {
  gridId: string
  active: boolean
  owner: MultiChatGridProps
  multiPane: boolean
}) {
  const sessionId = sessionForGridId(owner, gridId)
  const tabbed = usePaneTabsShown()
  const cliAvailable = paneCliAvailable(owner, sessionId)
  const pane = (
    <ChatPane
      {...owner.runtime}
      {...paneChrome(owner, sessionId)}
      {...paneComposer(owner, gridId)}
      sessionId={sessionId}
      initialScrollTop={paneScrollTop(owner, sessionId)}
      initialAnchor={sessionId ? owner.anchorFor?.(sessionId) : undefined}
      isActive={active}
      multiPane={multiPane || ((tabbed || currentWindowChromeKind() !== null) && !owner.viewport.mobile)}
      {...paneIdentity(owner, sessionId)}
      paneTitle={titleForGridId(owner, gridId)}
      onClose={() => removeGridPane(owner, gridId)}
      closeOffered={closeOfferedFor(owner, gridId)}
      onFocus={() => { if (sessionId) owner.onFocus(sessionId) }}
      onNewChat={owner.onNewChat}
      onSessionMetaChange={(update) => updatePaneMeta(owner, sessionId, update)}
      onRefresh={owner.onRefresh}
      viewMode={viewModeForPane(owner, sessionId, cliAvailable)}
      focusTrigger={focusTriggerForPane(owner, sessionId)}
      onPeek={panePeek(owner, sessionId)}
      onContentReady={owner.onContentReady}
      delegatedActivity={delegatedActivityForPane(owner, sessionId)}
      onStartFreshChat={owner.onStartFreshChat}
    />
  )
  return (
    // A new chat's pane finds its strip, and a document shown over it, by its tab id (pane-tabs-context).
    <PaneTabIdContext.Provider value={isNewChatTabId(gridId) ? gridId : null}>
      <FileLinkSessionContext.Provider value={sessionId}>
        {pane}
      </FileLinkSessionContext.Provider>
    </PaneTabIdContext.Provider>
  )
}

function MobileThreadCrossfade({ paneId, children }: { paneId: string; children: ReactNode }) {
  return <MobileThreadFrame key={paneId} paneId={paneId}>{children}</MobileThreadFrame>
}

/** One per chat shown: the key above remounts it, and with it the grid, on every switch. The crossfade
 *  it carries plays when a chat opens; a tab press does not replay it (globals.css still describes it
 *  as replaying once per switch). */
function MobileThreadFrame({ paneId, children }: { paneId: string; children: ReactNode }) {
  // Latched at mount until the chat list is next shown, which hides the thread (see the hook).
  const byTabSwitch = useArrivedByTabSwitch(paneId)
  return (
    <div
      data-mobile-thread-pane={paneId}
      className={`flex min-h-0 flex-1 overflow-hidden ${byTabSwitch ? '' : 'animate-[hundredfold-mobile-chat-crossfade_var(--duration-base)_var(--ease-smooth)] motion-reduce:animate-none'}`}
    >
      {children}
    </div>
  )
}

function maybeCrossfadeMobileThread(mobile: boolean | undefined, paneId: string, grid: ReactNode): ReactNode {
  return mobile ? <MobileThreadCrossfade paneId={paneId}>{grid}</MobileThreadCrossfade> : grid
}

function focusedGridId(primaryKey: string, primarySessionId: string | null, focusedId: string | null): string {
  return !primarySessionId || focusedId === primarySessionId ? primaryKey : focusedId ?? primaryKey
}

export function MultiChatGrid(props: MultiChatGridProps) {
  const primaryKey = props.primary.paneKey
  const mobilePickerKey = props.viewport.mobile ? props.pickerPane?.paneKey : undefined
  const gridIds = deriveChatGridIds({
    sessionIds: props.sessionIds,
    primaryPaneKey: primaryKey,
    primarySessionId: props.primary.sessionId,
    pickerPaneKey: props.pickerPane?.paneKey,
    mobile: props.viewport.mobile,
    chatless: props.chatless,
  })
  const focusedGridIdValue = mobilePickerKey ?? (props.chatless && !props.primary.sessionId ? props.focusedId ?? gridIds[0] ?? primaryKey : focusedGridId(primaryKey, props.primary.sessionId, props.focusedId))

  const Grid = props.grid ?? ChatGrid
  const grid = (
    <Grid
      sessionIds={gridIds}
      focusedId={focusedGridIdValue}
      width={props.viewport.width}
      height={props.viewport.height}
      onFocus={(gridId) => {
        const sessionId = sessionForGridId(props, gridId)
        if (sessionId) props.onFocus(sessionId)
      }}
      renderPane={(gridId, active) => <GridChatPane gridId={gridId} active={active} owner={props} multiPane={gridIds.length > 1} />}
    />
  )
  return maybeCrossfadeMobileThread(props.viewport.mobile, focusedGridIdValue, grid)
}
