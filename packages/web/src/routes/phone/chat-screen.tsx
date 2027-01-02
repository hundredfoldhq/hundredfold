import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { useQueryClient } from '@tanstack/react-query'
import { ChatPane } from '@/components/chat/chat-pane'
import { resolvePaneTitle, safePaneTitle } from '@/components/chat/chat-pane-title-bar'
import { selectedDelegatedActivityFromList, sessionPath } from '@/components/chat/chat-route-helpers'
import { markSessionRead } from '@/components/chat/chat-sidebar-prefs'
import { FileLinkSessionContext } from '@/components/chat/file-link-session-context'
import { PaneTabIdContext } from '@/components/chat/pane-tabs-context'
import type { CommsPeekData } from '@/components/chat/thread-peek'
import { usePhoneScreen } from '@/components/phone-stack/phone-screen'
import { InTab } from '@/components/shell/in-tab'
import { TERMINAL_AVATAR } from '@/components/ui/employee-avatar'
import { useOrg } from '@/hooks/use-employees'
import { useGateway } from '@/hooks/use-gateway'
import { useModelRegistry } from '@/hooks/use-model-registry'
import { useSessions } from '@/hooks/use-sessions'
import { askConfirm } from '@/lib/ask'
import { PRODUCT_NAME } from '@/lib/brand'
import { useRegisterCommands, runCommand } from '@/lib/commands'
import type { Message } from '@/lib/conversations'
import { clearDebugLog, shareDebugLog } from '@/lib/debug-log'
import { queryKeys } from '@/lib/query-keys'
import { closeShortcutOverlay, isShortcutOverlayOpen } from '@/lib/shortcut-overlay-store'
import { isTerminalSession } from '@/lib/terminal-session'
import { ChatClearanceStyle } from '@/routes/chat/chat-clearance-style'
import { ChatHeaderMenu } from '@/routes/chat/chat-header-menu'
import { chatHeaderEmployee, chatHeaderEmployeeLine, chatHeaderTitle } from '@/routes/chat/header-title'
import { adjacentSessionId } from '@/routes/chat/session-navigation'
import { useChatPaneState } from '@/routes/chat/use-chat-pane-state'
import { useCopyFeedback, type CopyTarget } from '@/routes/chat/use-copy-feedback'
import { useDuplicateAction } from '@/routes/chat/use-duplicate-action'
import { usePaneSessionActions } from '@/routes/chat/use-pane-session-actions'
import { viewModeControls } from '@/routes/chat/view-mode-controls'
import { useSettings } from '@/routes/settings-provider'
import { usePhoneApp } from './phone-context'
import { PhoneNavBar } from './phone-nav-bar'
import { ScreenBoundary } from './screen-boundary'
import { usePhoneLifecycle } from './use-phone-lifecycle'

export interface ChatScreenProps {
  /** The chat shown; null for a composer whose chat is not created yet. */
  sessionId: string | null
  /** The employee a composer opens for. */
  employee: string | null
  /** What a composer's draft is kept under. */
  composerId: string | null
}

type PaneState = ReturnType<typeof useChatPaneState>

const nothing = (): void => {}

/** A composer becomes the chat it creates on the same screen: nothing is remounted (`adopt`). */
function useAdoption(sessionId: string | null) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [sent, setSent] = useState<{ sessionId: string; message?: Message } | null>(null)
  const adopt = useCallback((created: string, message?: Message) => {
    setSent({ sessionId: created, message })
    void navigate(sessionPath(created), { replace: true, state: { adopt: true } })
    void qc.invalidateQueries({ queryKey: queryKeys.sessions.all })
  }, [navigate, qc])
  return { adopt, pending: sent && sent.sessionId === sessionId ? sent.message : undefined }
}

/**
 * Where the reader was: read as the screen is covered and as it goes, while it is still on the page, and put back
 * when it is built again.
 */
function useReadPlace(sessionId: string | null, top: boolean) {
  const { readPositions, lastChat } = usePhoneApp()
  // A covered chat marks nothing read.
  useEffect(() => {
    if (top && sessionId) markSessionRead(sessionId)
  }, [sessionId, top])
  useEffect(() => {
    if (top) lastChat.current = sessionId
  }, [lastChat, sessionId, top])
  useLayoutEffect(() => {
    if (!sessionId || !top) return
    return () => readPositions.save(sessionId)
  }, [readPositions, sessionId, top])
  const [opened] = useState(() => (sessionId ? { top: readPositions.scrollTopFor(sessionId), anchor: readPositions.anchorFor(sessionId) } : undefined))
  return opened
}

/** The commands of the chat in front. A covered one registers none, so the keys act on what is seen. */
function ChatCommands({ sessionId, onDelete, closeMenu }: { sessionId: string | null; onDelete: (id: string) => void; closeMenu: () => void }) {
  const { order } = usePhoneApp()
  const navigate = useNavigate()
  const { copyChat } = useCopyFeedback()
  const step = (direction: 1 | -1) => {
    const target = adjacentSessionId(order.current.sessionIds, sessionId, direction)
    if (target) void navigate(sessionPath(target), { replace: true })
  }
  const remove = {
    run: () => {
      if (!sessionId) return
      void askConfirm({ title: 'Delete this session?', action: 'Delete', destructive: true }).then((yes) => { if (yes) onDelete(sessionId) })
    },
    enabled: !!sessionId,
  }
  useRegisterCommands({
    'next-session': { run: () => step(1) },
    'prev-session': { run: () => step(-1) },
    'delete-session': remove,
    'delete-session-forward': remove,
    'copy-chat': { run: () => { if (sessionId) void copyChat(sessionId) }, enabled: !!sessionId },
    'close-overlay': { run: () => { if (isShortcutOverlayOpen()) closeShortcutOverlay(); else closeMenu() } },
    'focus-chat': { run: () => document.querySelector<HTMLElement>('[data-screen]:not([inert]) [data-chat-textarea]')?.focus() },
  })
  return null
}

function HeaderMenu({ sessionId, paneState, controls, open, setOpen, lifecycle, duplicate, duplicatePending }: {
  sessionId: string | null
  paneState: PaneState
  controls: ReturnType<typeof viewModeControls>
  open: boolean
  setOpen: (open: boolean) => void
  lifecycle: ReturnType<typeof usePhoneLifecycle>
  duplicate: (id: string) => void
  duplicatePending: boolean
}) {
  const { copyToClipboard } = useCopyFeedback()
  const copy = useCallback((text: string, target: CopyTarget) => { copyToClipboard(text, target); setOpen(false) }, [copyToClipboard, setOpen])
  const search = useCallback(() => { setOpen(false); runCommand('quick-open') }, [setOpen])
  return (
    <ChatHeaderMenu
      open={open}
      onOpenChange={setOpen}
      selectedId={sessionId}
      sessionMeta={paneState.meta}
      openGlobalSearch={search}
      effectiveViewMode={controls.effectiveViewMode}
      cliModeAvailable={controls.cliModeAvailable}
      viewSwitchLocked={controls.viewSwitchLocked}
      cliTitle={controls.cliTitle}
      setAndPersistViewMode={paneState.setViewMode}
      onDuplicate={duplicate}
      duplicatePending={duplicatePending}
      onArchive={lifecycle.archiveSession}
      onUnarchive={lifecycle.unarchiveSession}
      onCopyToClipboard={copy}
      onShareDebugLog={shareDebugLog}
      onClearDebugLog={clearDebugLog}
      onDeleteSession={lifecycle.deleteSession}
    />
  )
}

function useChatActions(paneState: PaneState, lifecycle: ReturnType<typeof usePhoneLifecycle>, duplicate: (id: string) => void) {
  const { copyToClipboard } = useCopyFeedback()
  return usePaneSessionActions({
    archive: lifecycle.archiveSession,
    unarchive: lifecycle.unarchiveSession,
    delete: lifecycle.deleteSession,
    copyId: (id) => copyToClipboard(id, 'id'),
    duplicate,
    // There is nothing beside anything on a phone.
    openBeside: nothing,
    setViewMode: paneState.setViewModeFor,
    copyCliResume: (_id, command) => copyToClipboard(command, 'cli'),
    shareDebugLog,
    clearDebugLog,
  })
}

/** What the screen's header and pane say of the chat: who it runs as, what it is called and what it offers. */
function useChatIdentity(sessionId: string | null, paneState: PaneState, picked: string | null) {
  const { settings } = useSettings()
  const portalName = settings.portalName ?? PRODUCT_NAME
  const sessions = useSessions().data
  const employees = useOrg().data?.employees
  const { data: engineRegistry } = useModelRegistry()
  const meta = paneState.meta
  const listed = useMemo(() => sessions?.find((session) => String(session.id ?? '') === sessionId), [sessions, sessionId])
  const controls = viewModeControls({ engine: meta?.engine, registry: engineRegistry, running: listed?.status === 'running', viewMode: paneState.viewMode })
  const title = chatHeaderTitle({ focusedSessionId: sessionId, meta, sessions, employees })
  const subtitle = chatHeaderEmployeeLine(title, chatHeaderEmployee({ focusedSessionId: sessionId, meta, sessions, employees, portalName, picked }))
  const terminal = isTerminalSession(meta) || isTerminalSession(listed)
  return { portalName, sessions, engineRegistry, listed, controls, title, subtitle, terminal }
}

type Identity = ReturnType<typeof useChatIdentity>

/** What the pane is told by the chat's name: the header's, and a terminal's own face. */
function paneNames(sessionId: string | null, meta: PaneState['meta'], { listed, terminal }: Identity) {
  return {
    paneTitle: sessionId ? resolvePaneTitle(meta?.title, listed?.title) : 'New chat',
    paneEmployee: terminal ? TERMINAL_AVATAR : safePaneTitle(meta?.employee),
  }
}

type PaneProps = Parameters<typeof ChatPane>[0]

/** The one pane, wired to the gateway as the chat page wires its panes. */
function Pane({ chat, identity, paneState, ...props }: {
  chat: ChatScreenProps
  identity: Identity
  paneState: PaneState
} & Pick<PaneProps, 'isActive' | 'onSessionCreated' | 'pendingUserMessage' | 'onNewChatEmployeeChange' | 'sessionActions' | 'initialScrollTop' | 'initialAnchor'>) {
  const { sessionId, employee, composerId } = chat
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { connectionSeq, skillsVersion, subscribe } = useGateway()
  const { updateMeta: setMeta, updateNewMeta } = paneState
  const updateMeta = useCallback<NonNullable<PaneProps['onSessionMetaChange']>>((update) => {
    const owner = update.sessionId || sessionId
    if (owner) setMeta(owner, update)
    else updateNewMeta(update)
  }, [setMeta, updateNewMeta, sessionId])
  const peek = useCallback((data: CommsPeekData) => { if (data.sessionId) void navigate(sessionPath(data.sessionId)) }, [navigate])
  const refresh = useCallback(() => { void qc.invalidateQueries({ queryKey: queryKeys.sessions.all }) }, [qc])
  return (
    // A composer keeps its draft under its own id; the chat it becomes, under the chat's.
    <PaneTabIdContext.Provider value={sessionId ? null : composerId}>
      <FileLinkSessionContext.Provider value={sessionId}>
        <ChatPane
          {...props}
          {...paneNames(sessionId, paneState.meta, identity)}
          sessionId={sessionId}
          onFocus={nothing}
          initialEmployee={sessionId ? undefined : employee}
          onSessionMetaChange={updateMeta}
          onRefresh={refresh}
          portalName={identity.portalName}
          subscribe={subscribe}
          engineRegistry={identity.engineRegistry}
          connectionSeq={connectionSeq}
          skillsVersion={skillsVersion}
          viewMode={identity.controls.effectiveViewMode}
          onPeek={sessionId ? peek : undefined}
          delegatedActivity={selectedDelegatedActivityFromList(identity.sessions, sessionId)}
          terminal={identity.terminal}
        />
      </FileLinkSessionContext.Provider>
    </PaneTabIdContext.Provider>
  )
}

/** The menu's actions, and the ones the pane's own controls reach. */
function useChatMenu(paneState: PaneState) {
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const lifecycle = usePhoneLifecycle(setOpen)
  const { duplicate, pending: duplicatePending } = useDuplicateAction(useCallback((copy: { id: string }) => {
    setOpen(false)
    void navigate(sessionPath(copy.id))
  }, [navigate]))
  const sessionActions = useChatActions(paneState, lifecycle, duplicate)
  return { open, setOpen, lifecycle, duplicate, duplicatePending, sessionActions }
}

function Chat(chat: ChatScreenProps) {
  const { sessionId, employee } = chat
  const screen = usePhoneScreen()!
  const paneState = useChatPaneState(sessionId, sessionId)
  const [picked, setPicked] = useState(employee)
  const identity = useChatIdentity(sessionId, paneState, picked)
  const { adopt, pending } = useAdoption(sessionId)
  const opened = useReadPlace(sessionId, screen.top)
  const { open, setOpen, lifecycle, duplicate, duplicatePending, sessionActions } = useChatMenu(paneState)
  const { controls } = identity

  return (
    <div data-shell="sheet" className="chat-pills-layout relative flex h-full min-h-0 flex-col overflow-hidden" data-floating-header="">
      <div aria-hidden data-chat-top-scrim data-chat-scrim-flat={controls.effectiveViewMode === 'cli' ? '' : undefined} className="pointer-events-none absolute inset-x-0 top-0 z-[5] h-[var(--chat-top-scrim)]" />
      <PhoneNavBar
        title={identity.title}
        subtitle={identity.subtitle}
        chatId={sessionId}
        menu={<HeaderMenu {...{ sessionId, paneState, controls, lifecycle, duplicate, duplicatePending, open, setOpen }} />}
      />
      <div className="relative flex flex-1 flex-col overflow-hidden">
        <ScreenBoundary noun="chat">
          <Pane
            chat={chat}
            identity={identity}
            paneState={paneState}
            // A covered chat is not the active pane: it takes no focus.
            isActive={screen.top}
            onSessionCreated={adopt}
            pendingUserMessage={pending}
            onNewChatEmployeeChange={setPicked}
            initialScrollTop={opened?.top}
            initialAnchor={opened?.anchor}
            sessionActions={sessionActions}
          />
        </ScreenBoundary>
      </div>
      {screen.top ? <ChatCommands sessionId={sessionId} onDelete={lifecycle.deleteSession} closeMenu={() => setOpen(false)} /> : null}
      <ChatClearanceStyle />
    </div>
  )
}

export function ChatScreen(props: ChatScreenProps) {
  // A chat that crashes says so in its own screen: the frame around the stack is already there.
  return (
    <InTab>
      <ScreenBoundary noun="chat" head={<PhoneNavBar title={null} compose={false} />}>
        <Chat {...props} />
      </ScreenBoundary>
    </InTab>
  )
}
