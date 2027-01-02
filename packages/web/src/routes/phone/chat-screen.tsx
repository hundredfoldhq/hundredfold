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
import { ChatErrorBoundary } from '@/routes/chat/chat-error-boundary'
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
    openBeside: () => {},
    setViewMode: paneState.setViewModeFor,
    copyCliResume: (_id, command) => copyToClipboard(command, 'cli'),
    shareDebugLog,
    clearDebugLog,
  })
}

function Chat({ sessionId, employee, composerId }: ChatScreenProps) {
  const screen = usePhoneScreen()!
  const navigate = useNavigate()
  const qc = useQueryClient()
  const { settings } = useSettings()
  const portalName = settings.portalName ?? PRODUCT_NAME
  const sessions = useSessions().data
  const employees = useOrg().data?.employees
  const { data: engineRegistry } = useModelRegistry()
  const { connectionSeq, skillsVersion, subscribe } = useGateway()
  const paneState = useChatPaneState(sessionId, sessionId)
  const [menuOpen, setMenuOpen] = useState(false)
  const [picked, setPicked] = useState(employee)
  const { adopt, pending } = useAdoption(sessionId)
  const opened = useReadPlace(sessionId, screen.top)
  const lifecycle = usePhoneLifecycle(setMenuOpen)
  const { duplicate, pending: duplicatePending } = useDuplicateAction(useCallback((copy: { id: string }) => {
    setMenuOpen(false)
    void navigate(sessionPath(copy.id))
  }, [navigate]))
  const sessionActions = useChatActions(paneState, lifecycle, duplicate)

  const meta = paneState.meta
  const listed = useMemo(() => sessions?.find((session) => String(session.id ?? '') === sessionId), [sessions, sessionId])
  const terminal = isTerminalSession(meta) || isTerminalSession(listed)
  const engine = meta?.engine
  const controls = viewModeControls({ engine, registry: engineRegistry, running: listed?.status === 'running', viewMode: paneState.viewMode })
  const title = chatHeaderTitle({ focusedSessionId: sessionId, meta, sessions, employees })
  const subtitle = chatHeaderEmployeeLine(title, chatHeaderEmployee({ focusedSessionId: sessionId, meta, sessions, employees, portalName, picked }))

  const updateMeta = useCallback((update: Parameters<NonNullable<Parameters<typeof ChatPane>[0]['onSessionMetaChange']>>[0]) => {
    const owner = update.sessionId || sessionId
    if (owner) paneState.updateMeta(owner, update)
    else paneState.updateNewMeta(update)
  }, [paneState.updateMeta, paneState.updateNewMeta, sessionId])
  const peek = useCallback((data: CommsPeekData) => { if (data.sessionId) void navigate(sessionPath(data.sessionId)) }, [navigate])
  const refresh = useCallback(() => { void qc.invalidateQueries({ queryKey: queryKeys.sessions.all }) }, [qc])

  return (
    <div className="chat-pills-layout relative flex h-full min-h-0 flex-col overflow-hidden bg-background" data-floating-header="">
      <div aria-hidden data-chat-top-scrim data-chat-scrim-flat={controls.effectiveViewMode === 'cli' ? '' : undefined} className="pointer-events-none absolute inset-x-0 top-0 z-[5] h-[var(--chat-top-scrim)]" />
      <PhoneNavBar
        title={title}
        subtitle={subtitle}
        chatId={sessionId}
        menu={<HeaderMenu {...{ sessionId, paneState, controls, lifecycle, duplicate, duplicatePending }} open={menuOpen} setOpen={setMenuOpen} />}
      />
      <div className="relative flex flex-1 flex-col overflow-hidden">
        {/* A composer keeps its draft under its own id; the chat it becomes, under the chat's. */}
        <PaneTabIdContext.Provider value={sessionId ? null : composerId}>
          <FileLinkSessionContext.Provider value={sessionId}>
            <ChatPane
              sessionId={sessionId}
              // A covered chat is not the active pane: it takes no focus.
              isActive={screen.top}
              onFocus={() => {}}
              onSessionCreated={adopt}
              pendingUserMessage={pending}
              initialEmployee={sessionId ? undefined : employee}
              onNewChatEmployeeChange={setPicked}
              onSessionMetaChange={updateMeta}
              onRefresh={refresh}
              portalName={portalName}
              subscribe={subscribe}
              engineRegistry={engineRegistry}
              connectionSeq={connectionSeq}
              skillsVersion={skillsVersion}
              viewMode={controls.effectiveViewMode}
              initialScrollTop={opened?.top}
              initialAnchor={opened?.anchor}
              onPeek={sessionId ? peek : undefined}
              delegatedActivity={selectedDelegatedActivityFromList(sessions, sessionId)}
              terminal={terminal}
              paneTitle={sessionId ? resolvePaneTitle(meta?.title, listed?.title) : 'New chat'}
              paneEmployee={terminal ? TERMINAL_AVATAR : safePaneTitle(meta?.employee)}
              sessionActions={sessionActions}
            />
          </FileLinkSessionContext.Provider>
        </PaneTabIdContext.Provider>
      </div>
      {screen.top ? <ChatCommands sessionId={sessionId} onDelete={lifecycle.deleteSession} closeMenu={() => setMenuOpen(false)} /> : null}
      <ChatClearanceStyle />
    </div>
  )
}

export function ChatScreen(props: ChatScreenProps) {
  return (
    <ChatErrorBoundary>
      <Chat {...props} />
    </ChatErrorBoundary>
  )
}
