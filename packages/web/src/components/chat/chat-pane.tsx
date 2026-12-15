import { lazy, Suspense, useState, useCallback, useEffect, useLayoutEffect, useRef, useMemo, type CSSProperties, type ReactNode } from 'react'
import { api, type DelegatedActivity } from '@/lib/api'
import { useOrg } from '@/hooks/use-employees'
import { ChatMessages } from '@/components/chat/chat-messages'
import type { CommsPeekData } from '@/components/chat/thread-peek'
import { ChatInput } from '@/components/chat/chat-input'
import { ChatInspector } from '@/components/chat/inspector/chat-inspector'
import { NewChatInspector, PhoneNewChatInspector } from '@/components/chat/inspector/new-chat-inspector'
import { InspectorRail, INSPECTOR_MIN_PANE_WIDTH, usePaneWidth } from '@/components/chat/inspector/inspector-toggle'
import { NEW_CHAT_INSPECTOR_KEY, setInspectorTab, useInspectorOpen, useInspectorReveal, useInspectorTab, type InspectorTab } from '@/components/chat/inspector/inspector-store'
import { PhoneInspector } from '@/components/chat/inspector/inspector-sheet'
import { ConsoleInspector } from '@/components/consoles/console-inspector'
import { useCanHoldTab } from '@/lib/tab-layout-width'
import { CliKeybar } from '@/components/chat/cli-keybar'
import { TerminalPaneBody } from '@/components/chat/terminal-pane-body'
import { isTerminalSession } from '@/lib/terminal-session'
import { ChatEmployeePicker } from '@/components/chat/chat-employee-picker'
import { ScrollingEmptyState } from '@/components/chat/chat-transcript-empty'
import type { ReadAnchor } from '@/components/chat/transcript-virtualizer'
import { ChatHydrationOverlay, useHydrationSpinner } from '@/components/chat/chat-hydration'
import { SessionQueueContext, useSessionQueue } from '@/components/chat/use-session-queue'
import { useVoice } from '@/components/chat/use-voice'
import { offerHandoff, type VoiceSessionStarter } from '@/lib/voice/controller'
import { usePrincipal } from '@/hooks/use-principal'
import { VoiceCaption } from '@/components/chat/voice-caption'
import { VoiceControl } from '@/components/chat/voice-control'
import { VoiceDecision } from '@/components/chat/voice-decision'
import { QueuedBar } from '@/components/chat/queued-bar'
import { useReloadOnDelivery, useScheduledMessages } from '@/components/chat/use-scheduled-messages'
import { CHAT_COMPOSER_MEASURE } from '@/components/chat/chat-composer-presentation'
import { splitParkedMessages } from '@/components/chat/parked-messages'
import { BackgroundActivityStatus } from '@/components/chat/background-activity-status'
import { hasActivityStatus } from '@/components/chat/pending-work'
import { useSubagentView } from '@/components/chat/use-subagent-view'
import { TerminalWaitStatus } from '@/components/chat/terminal-wait-status'
import { FallbackModeChip } from './fallback-mode-chip'
import { SessionFallback } from './inspector/session-fallback'
import { parseFallbackView, servedByInfoLine } from './fallback-mode-model'
import { newChatFallbackParams, useNewChatFallback } from './use-new-chat-fallback'
import { ModelSelectorRow, type SelectorValue } from '@/components/chat/model-selector-row'
import { useLiveSession } from '@/hooks/use-live-session'
import { SessionLoadNotice } from './session-load-notice'
import type { Session } from '@/components/chat/session-signals'
import { useStaleChatNotice, type FreshChatSourceSession } from '@/components/chat/use-stale-chat-notice'
import { useFileDrop } from '@/hooks/use-file-drop'
import { FileDropOverlay } from '@/components/ui/file-drop-overlay'
import { ChatPaneTitleBar, paneTitleBarState, paneViewControls } from '@/components/chat/chat-pane-title-bar'
import { usePaneShownDoc, usePaneTabId, usePaneTabsKeep } from '@/components/chat/pane-tabs-context'
import { DocView } from '@/components/chat/doc-view'
import { docViewTestId } from '@/components/chat/doc-view-test-id'
import { ChatCopyToast } from '@/components/chat/chat-copy-toast'
import type { PaneSessionActions } from '@/components/chat/pane-session-actions'
import { useOnboardingSeed } from '@/components/chat/use-onboarding-seed'

// The strip carries the calendar for editing a time: it loads when something is scheduled.
const ScheduledBar = lazy(() => import('@/components/chat/scheduled-bar').then(m => ({ default: m.ScheduledBar })))
const CliTerminal = lazy(() => import('@/components/cli-terminal').then(m => ({ default: m.CliTerminal })))
import type { CliTerminalHandle } from '@/components/cli-terminal'
import { buildNewSessionParams, composeSessionEngine, resolveNewSessionSelector, UNKNOWN_SESSION_PROFILE, sessionProfileValue, sessionChoseOwnLogin, shouldPersistNewSessionSelector } from '@/components/chat/new-chat-helpers'
import { readNewSessionSelector, writeNewSessionSelector } from '@/components/chat/new-session-selector'
import { ParentDetachedNotice, TodoDetachedNotice, useSessionChildren } from '@/components/chat/session-detach-panel'
import { Slot } from '@/contrib/slot'
import { AREAS } from '@/contrib/types'
import type { EnginesResponse } from '@/lib/api'
import type { Message, MediaAttachment } from '@/lib/conversations'
import type { GatewayEventListener } from '@hundredfold/gateway-events'
import { PRODUCT_NAME } from "@/lib/brand"

// The live read pipeline (load/WS/reconnect/watchdog) now lives in
// useLiveSession; shouldRecoverStuckTurn moved there too. Re-export it so the
// existing completion-watchdog test (imports from this module) keeps working.
export { shouldRecoverStuckTurn } from '@/hooks/use-live-session'

interface ChatPaneProps {
  sessionId: string | null
  isActive: boolean
  onFocus: () => void
  /** Notify parent when a new session is created (e.g. first message in new chat) */
  onSessionCreated?: (sessionId: string, pendingUserMessage?: Message) => void
  /** Open the parent-level new-chat composer. */
  onNewChat?: () => void
  /** If set on mount, used as the initial user message before loadSession resolves — for the just-created-from-new-chat case. */
  pendingUserMessage?: Message
  /** The employee the operator picks in this pane's own picker (not the "Open chat" picker's), for the page header. */
  onNewChatEmployeeChange?: (employee: string | null) => void
  /** Notify parent when session meta changes */
  onSessionMetaChange?: (meta: { sessionId?: string; title?: string; employee?: string; engine?: string; engineSessionId?: string; model?: string; archivedAt?: string | null }) => void
  /** Notify parent to refresh sidebar */
  onRefresh?: () => void
  /** Portal name from settings */
  portalName?: string
  /** Gateway subscribe function for WS events */
  subscribe: (fn: GatewayEventListener) => () => void
  engineRegistry?: EnginesResponse // supportsPty decides the CLI/xterm affordance
  /** Gateway connection seq number - triggers reload on reconnect */
  connectionSeq?: number
  /** Gateway skills version */
  skillsVersion?: number
  /** View mode: chat or cli transcript */
  viewMode?: 'chat' | 'cli'
  /** Incrementing counter that triggers input focus */
  focusTrigger?: number
  /** Pre-selected employee for a NEW chat (e.g. contacting a session-less employee or an ?employee= deep-link). */
  initialEmployee?: string | null
  /** Ask the page-owned stable read-only preview controller to open. */
  onPeek?: (peek: CommsPeekData) => void
  /** First meaningful destination paint; used to release a preview handoff. */
  onContentReady?: (sessionId: string) => void
  /** Where the reader left this transcript. Opens there rather than at the bottom. */
  initialScrollTop?: number
  /** The same position as a row, for a transcript long enough to be windowed. */
  initialAnchor?: ReadAnchor
  /** Live list-derived descendant activity. `null` is authoritative rest;
   *  `undefined` falls back to the session detail payload. */
  delegatedActivity?: DelegatedActivity | null
  /** Create and navigate to a continuation of the current session. */
  onStartFreshChat?: (session: FreshChatSourceSession) => Promise<void>
  newChatEmptyState?: ReactNode
  /** Pane-owned identity chrome appears only when the desktop grid has siblings. */
  multiPane?: boolean
  /** Known from list meta to be a terminal session, before its detail loads. */
  terminal?: boolean
  /** Warm list/meta fallback while the pane's authoritative session detail loads. */
  paneTitle?: string
  paneEmployee?: string
  /** False when closing this pane would do nothing (a lone composer with nothing behind it): its title bar offers no close. */
  closeOffered?: boolean
  onClose?: () => void; sessionActions?: PaneSessionActions; paneBackTo?: { label: string; onClick: () => void }; copyNotice?: boolean
}
export type { FreshChatSourceSession }
export function ChatPane({
  sessionId, isActive, onFocus,
  onSessionCreated,
  onSessionMetaChange,
  onNewChatEmployeeChange,
  onRefresh,
  portalName = PRODUCT_NAME,
  subscribe,
  engineRegistry,
  connectionSeq,
  skillsVersion,
  viewMode = 'chat',
  focusTrigger,
  pendingUserMessage,
  initialEmployee,
  onPeek,
  onContentReady,
  initialScrollTop,
  initialAnchor,
  delegatedActivity,
  onStartFreshChat,
  newChatEmptyState,
  multiPane = false,
  terminal = false,
  paneTitle, paneEmployee,
  onClose, closeOffered = true, sessionActions, paneBackTo, copyNotice,
}: ChatPaneProps) {
  const seedFromOnboarding = useOnboardingSeed(sessionId, pendingUserMessage)
  // Sending from a pane is the operator working in that chat: a preview tab for it becomes a kept one.
  const keepPaneTab = usePaneTabsKeep()

  // useLiveSession owns reads; this pane layers the composer and optimistic writes.
  const live = useLiveSession(sessionId, {
    subscribe,
    connectionSeq,
    pendingUserMessage: pendingUserMessage ?? seedFromOnboarding,
    onMeta: onSessionMetaChange,
    onRefresh,
  })
  const {
    messages,
    streamingText,
    loading,
    turnPending,
    liveFinalResponseId,
    hydrating,
    session: currentSession,
    liveContextTokens,
    backgroundActivity,
    hasOlderMessages,
    loadingOlderMessages,
    olderMessagesError,
    blockArrivals,
    blockAnnouncement,
    loadOlderMessages,
    beginSend,
    adoptSent,
    failSend,
    appendLocal,
    reset: resetPane,
    reload: reloadSession,
    error: loadError,
    loadRetrying,
  } = live
  const sessionQueue = useSessionQueue(sessionId, subscribe)
  const principal = usePrincipal()
  // A board member cannot schedule (the composer offers nothing) and the gateway refuses them the list: they do not ask for it.
  const scheduled = useScheduledMessages(principal?.kind === 'member' ? null : sessionId, subscribe)
  useReloadOnDelivery(scheduled.items, sessionId, () => { if (sessionId) void reloadSession(sessionId) })
  // A new chat can start voice: the first tap creates the chat. The starter is stable; what it reads is kept current below.
  const voiceStarterRef = useRef<VoiceSessionStarter | null>(null)
  const voiceStarter = useMemo<VoiceSessionStarter>(() => ({
    create: () => voiceStarterRef.current!.create(),
    bind: (id, controller) => voiceStarterRef.current?.bind(id, controller),
    discard: (id) => voiceStarterRef.current?.discard(id),
  }), [])
  const voice = useVoice(
    sessionId, backgroundActivity, () => { if (sessionId) void reloadSession(sessionId) },
    !sessionId && principal?.kind !== 'member' ? voiceStarter : null,
  )
  // A message cancelled out of the queue never ran: it leaves the transcript.
  const shownMessages = useMemo(() => sessionQueue.withdrawn.size === 0 ? messages
    : messages.filter((message) => !sessionQueue.withdrawn.has(message.id)), [messages, sessionQueue.withdrawn])
  // Read at send time: whether the message goes in behind a running turn.
  const turnRunningRef = useRef(false)
  turnRunningRef.current = Boolean(loading || turnPending)
  // A message waiting for the running turn sits below it, in queue order, not inside it.
  const { thread: threadMessages, parked: parkedMessages } = useMemo(
    () => splitParkedMessages(shownMessages, sessionQueue.byMessageId), [shownMessages, sessionQueue.byMessageId])
  const { notice: staleChatNotice, answerBySending: answerStaleChatBySending } = useStaleChatNotice({
    sessionId,
    session: currentSession,
    viewMode,
    liveContextTokens,
    turnRunning: loading || turnPending,
    onStartFreshChat,
  })

  // Kept local for handleSelectorChange so it stays a stable ([]) callback that
  // reads the current session id at call time (mirrors the previous behaviour).
  const sessionIdRef = useRef(sessionId)
  const selectorPatchSeq = useRef(0)
  useEffect(() => { sessionIdRef.current = sessionId }, [sessionId])

  // CLI → chat view switch: turns typed directly into the xterm may never have
  // reached the chat transcript (or a session:external-turn WS frame was
  // missed while the chat view was unmounted), so run a cheap one-shot
  // reconcile through the same load path session:external-turn uses.
  const prevViewModeRef = useRef(viewMode)
  useEffect(() => {
    const prev = prevViewModeRef.current
    prevViewModeRef.current = viewMode
    if (prev === 'cli' && viewMode === 'chat' && sessionId) {
      reloadSession(sessionId)
    }
  }, [viewMode, sessionId, reloadSession])

  // Employee picker state for new chat. Seeded from initialEmployee so a
  // "contact this employee" click / ?employee= deep-link opens the new chat
  // with that employee preselected (the pane is remounted via key on change).
  const [selectedEmployee, setSelectedEmployee] = useState<string | null>(initialEmployee ?? null)
  const { data: orgData } = useOrg()
  const pickerEmployees = Array.isArray(orgData?.employees)
    ? orgData.employees.map((emp) => ({
        name: emp.name,
        displayName: emp.displayName,
        department: emp.department,
        rank: emp.rank,
        engine: emp.engine,
        model: emp.model,
        effortLevel: emp.effortLevel,
        remoteHost: emp.remoteHost,
      }))
    : []
  const selectedEmployeeRemote = Boolean(
    selectedEmployee && pickerEmployees.find((e) => e.name === selectedEmployee)?.remoteHost,
  )
  // An existing chat's host follows the session's own employee, not the new-chat selection.
  const sessionEmployeeName = (currentSession?.employee as string | null | undefined) ?? null
  const sessionEmployeeRemote = Boolean(
    sessionEmployeeName && pickerEmployees.find((e) => e.name === sessionEmployeeName)?.remoteHost,
  )
  const employeeDisplayNames = useMemo(
    () => Object.fromEntries((orgData?.employees ?? []).map((employee) => [employee.name, employee.displayName])),
    [orgData],
  )
  // Reset the employee picker when there is no session (the live read pipeline
  // clears its own state on a null sessionId; this is the pane-local part).
  // Falls back to initialEmployee so a preselected contact survives the reset.
  useEffect(() => { if (!sessionId) setSelectedEmployee(initialEmployee ?? null) }, [sessionId, initialEmployee])

  // Engine/Model/Effort selector state (composer). Engine is editable on a new
  // chat only; model + effort are editable in existing chats too.
  const [selector, setSelector] = useState<SelectorValue>(() => readNewSessionSelector())
  const selectorRef = useRef(selector)
  const newSessionSelectorDirtyRef = useRef(false)
  const previousSessionIdForSelectorRef = useRef(sessionId)
  useEffect(() => { selectorRef.current = selector }, [selector])
  useEffect(() => {
    if (previousSessionIdForSelectorRef.current && !sessionId) {
      newSessionSelectorDirtyRef.current = false
    }
    previousSessionIdForSelectorRef.current = sessionId
  }, [sessionId])
  // The remembered profile as it may be sent, reported by the selector once it is confirmed declared for a
  // local employee. It is derived there and never written back to the selector's own value.
  const [effectiveProfile, setEffectiveProfile] = useState<string | undefined>(undefined)
  // New chat only: the fallback the operator chose, sent with the create request.
  const newChatFallback = useNewChatFallback({
    active: !sessionId,
    engine: composeSessionEngine(selector.engine, effectiveProfile),
    model: selector.model,
    employee: selectedEmployee ?? undefined,
  })
  const newChatFallbackRef = useRef(newChatFallback.choice)
  newChatFallbackRef.current = newChatFallback.choice
  const [effortPendingNote, setEffortPendingNote] = useState(false)
  const [selectorError, setSelectorError] = useState<string | null>(null)
  const cliTerminalRef = useRef<CliTerminalHandle | null>(null)

  // Pre-fill for a NEW chat. Explicit employee selection uses employee config;
  // direct/COO chats reuse the operator's last composer choice.
  useEffect(() => {
    if (sessionId) return
    const emp = selectedEmployee && Array.isArray(orgData?.employees)
      ? orgData.employees.find((e) => e.name === selectedEmployee)
      : undefined
    setSelector(resolveNewSessionSelector({
      selectedEmployee: emp ?? null,
      storedSelector: readNewSessionSelector(),
      currentSelector: selectorRef.current,
      manuallyChanged: newSessionSelectorDirtyRef.current,
    }))
    setEffortPendingNote(false)
    setSelectorError(null)
  }, [selectedEmployee, sessionId, orgData])

  // Pre-fill for an EXISTING chat from the loaded session. A record that changes under the pane (a switch the
  // session made, or the echo of this pane's own update) re-seeds the selection but keeps the notes; only opening
  // another chat clears them. While this pane's own update is in flight the record is older than the selection.
  const seededSessionIdRef = useRef<string | null>(null)
  const selectorPutsInFlight = useRef(0)
  useEffect(() => {
    if (!sessionId || !currentSession) return
    const opened = seededSessionIdRef.current !== sessionId
    if (!opened && selectorPutsInFlight.current > 0) return
    seededSessionIdRef.current = sessionId
    setSelector({
      engine: currentSession.engine as string | undefined,
      model: currentSession.model as string | undefined,
      effortLevel: (currentSession.effortLevel ?? currentSession.effort_level) as string | undefined,
      // No profile = the employee's/gateway's own login.
      profile: sessionProfileValue(currentSession.claudeProfile as Session['claudeProfile']),
    })
    if (opened) {
      setEffortPendingNote(false)
      setSelectorError(null)
    }
  }, [sessionId, currentSession])

  // Apply a selector change. New chat: just track it (sent on first message).
  // Existing chat: persist engine, profile, model and effort with PUT; the gateway refuses while a turn runs.
  const handleSelectorChange = useCallback((next: SelectorValue) => {
    const sid = sessionIdRef.current
    if (sid) {
      const previous = selector
      const lockedGrokModel =
        currentSession?.engine === 'grok' &&
        next.engine === currentSession.engine &&
        Boolean(currentSession.engineSessionId) &&
        Boolean(next.model) &&
        Boolean(previous.model) &&
        next.model !== previous.model

      if (lockedGrokModel) {
        setSelectorError('Grok model changes require a new session.')
        setEffortPendingNote(false)
        return
      }

      const seq = ++selectorPatchSeq.current
      setSelector(next)
      setSelectorError(null)
      setEffortPendingNote(false)
      // The profile rides along only when it changed on claude (`null` = own login); another engine has none.
      // Changed against what the selector showed AND what the record holds: leaving claude drops the selector's
      // profile, so coming back to own login must still say null.
      const recorded = sessionProfileValue(currentSession?.claudeProfile as Session['claudeProfile']) ?? null
      const nextProfile = next.profile ?? null
      const profileChanged = next.engine === 'claude'
        && (nextProfile !== (previous.profile ?? null) || nextProfile !== recorded)
      selectorPutsInFlight.current += 1
      api.updateSession(sid, {
        engine: next.engine,
        model: next.model,
        effortLevel: next.effortLevel,
        ...(profileChanged ? { profile: nextProfile } : {}),
      })
        .finally(() => { selectorPutsInFlight.current -= 1 })
        .then(() => {
          if (selectorPatchSeq.current === seq) setEffortPendingNote(true)
        })
        .catch((err) => {
          if (selectorPatchSeq.current !== seq) return
          setSelector(previous)
          setEffortPendingNote(false)
          setSelectorError(err instanceof Error ? err.message : 'Model update failed')
        })
    } else {
      newSessionSelectorDirtyRef.current = true
      setSelector(next)
      setSelectorError(null)
      writeNewSessionSelector(next)
    }
  }, [selector, currentSession?.engine, currentSession?.engineSessionId, currentSession?.claudeProfile])


  const handleInterrupt = useCallback(async () => {
    if (!sessionId) return
    try {
      await api.stopSession(sessionId)
    } catch {
      // ignore
    }
  }, [sessionId])

  const handleSend = useCallback(
    async (message: string, media?: MediaAttachment[], interrupt?: boolean) => {
      const userMsg: Message = {
        id: crypto.randomUUID(),
        role: 'user',
        content: message,
        timestamp: Date.now(),
        media,
      }
      // Optimistic append + arm loading + mark activity (for the watchdog). Sent
      // while a turn runs, it waits below that turn until the turn reading it starts.
      beginSend(userMsg, { behindTurn: Boolean(sessionId) && turnRunningRef.current })
      answerStaleChatBySending()

      try {
        // Upload any attached files to the server in parallel and collect file IDs
        let attachmentIds: string[] | undefined
        if (media && media.length > 0) {
          const uploadPromises = media
            .filter((att) => att.file)
            .map((att) => api.uploadFile(att.file!, sessionIdRef.current || undefined))
          if (uploadPromises.length > 0) {
            const uploaded = await Promise.all(uploadPromises)
            attachmentIds = uploaded.map((u) => u.id)
          }
        }

        let sid = sessionId

        if (!sid) {
          const params = buildNewSessionParams({
            message,
            selectedEmployee,
            attachmentIds,
            engine: selector.engine,
            profile: effectiveProfile,
            model: selector.model,
            effortLevel: selector.effortLevel,
          })
          Object.assign(params, newChatFallbackParams(newChatFallbackRef.current))
          if (viewMode === 'cli' && (!selector.engine || engineRegistry?.engines?.[selector.engine]?.supportsPty)) (params as Record<string, unknown>).mode = 'interactive'
          const session = (await api.createSession(params)) as Record<string, unknown>
          if (shouldPersistNewSessionSelector({ selectedEmployee, manuallyChanged: newSessionSelectorDirtyRef.current })) {
            writeNewSessionSelector(selector)
          }
          sid = String(session.id)
          onSessionCreated?.(sid, userMsg)
          onRefresh?.()
        } else {
          // CLI view → route to the interactive PTY engine so the user sees the prompt
          // get injected into the live xterm + claude's streaming response.
          const mode = viewMode === 'cli' && engineRegistry?.engines?.[String(currentSession?.engine ?? '')]?.supportsPty ? 'interactive' : undefined
          const sent = await api.sendMessage(sid, { message, delivery: interrupt === undefined ? undefined : interrupt ? 'now' : 'queue', attachments: attachmentIds, mode })
          sessionQueue.adopt(userMsg.id, sent)
          adoptSent(userMsg.id, sent)
          onRefresh?.()
        }
        keepPaneTab(sid)
        return true
      } catch (err) {
        failSend(err instanceof Error ? err.message : 'Failed to send message')
        return false
      }
    },
    // Keep viewMode and stale-notice handling fresh across chat↔CLI sends.
    [sessionId, selectedEmployee, onSessionCreated, onRefresh, viewMode, selector, effectiveProfile, currentSession?.engine, engineRegistry, beginSend, adoptSent, failSend, answerStaleChatBySending, sessionQueue, keepPaneTab]
  )

  // Send later: the files go up first, as a send's do, then the message is scheduled. Nothing is added to the thread: it
  // arrives through the ordinary message route when its time comes. Rejects with the gateway's words.
  const handleSchedule = useCallback(async (message: string, media: MediaAttachment[] | undefined, at: string) => {
    if (!sessionId) throw new Error('Start the chat before scheduling a message.')
    let attachments: string[] | undefined
    const files = (media ?? []).filter((att) => att.file)
    if (files.length > 0) attachments = (await Promise.all(files.map((att) => api.uploadFile(att.file!, sessionId)))).map((uploaded) => uploaded.id)
    await api.scheduleMessage(sessionId, { message, sendAt: at, ...(attachments ? { attachments } : {}) })
    await scheduled.reload()
  }, [sessionId, scheduled])

  // Voice on a new chat: the chat is created with the composer's own choices and no first message, the pane is bound to it
  // as a sent first message binds it, and the first thing said becomes that message. One creation per run, however it is tapped.
  // The controller binds the pane only once it knows the run is still live: a run stopped mid-create discards the chat
  // instead, and the pane, the tab and the chat list never see it.
  const voiceCreation = useRef<Promise<string> | null>(null)
  voiceStarterRef.current = {
    create: () => {
      voiceCreation.current ??= (async () => {
        const params = buildNewSessionParams({
          message: '', selectedEmployee, engine: selector.engine, profile: effectiveProfile,
          model: selector.model, effortLevel: selector.effortLevel, speech: true,
        })
        delete params.prompt
        Object.assign(params, newChatFallbackParams(newChatFallbackRef.current))
        const session = (await api.createSession(params)) as Record<string, unknown>
        if (shouldPersistNewSessionSelector({ selectedEmployee, manuallyChanged: newSessionSelectorDirtyRef.current })) {
          writeNewSessionSelector(selector)
        }
        return String(session.id)
      })().finally(() => { voiceCreation.current = null })
      return voiceCreation.current
    },
    bind: (sid, controller) => {
      // Before the pane binds: the tabbed layout remounts the pane to bind it, and the new pane must find the controller.
      offerHandoff(sid, controller)
      onSessionCreated?.(sid)
      keepPaneTab(sid)
      onRefresh?.()
    },
    discard: (id) => { void api.deleteSession(id).catch(() => undefined) },
  }

  const handleStatusRequest = useCallback(async () => {
    if (!sessionId) {
      appendLocal({
        id: crypto.randomUUID(),
        role: 'assistant',
        content: 'No active session. Send a message to start one.',
        timestamp: Date.now(),
      })
      return
    }

    try {
      const session = (await api.getSession(sessionId)) as Record<string, unknown>
      const info = [
        '**Session Info**',
        `ID: \`${session.id}\``,
        `Status: ${session.status || 'unknown'}`,
        session.employee ? `Employee: ${session.employee}` : null,
        session.engine ? `Engine: ${session.engine}` : null,
        session.model ? `Model: ${session.model}` : null,
        servedByInfoLine(session.fallback),
        session.createdAt ? `Created: ${session.createdAt}` : null,
      ]
        .filter(Boolean)
        .join('\n')

      appendLocal({
        id: crypto.randomUUID(),
        role: 'assistant',
        content: info,
        timestamp: Date.now(),
      })
    } catch {
      appendLocal({
        id: crypto.randomUUID(),
        role: 'assistant',
        content: 'Failed to fetch session status.',
        timestamp: Date.now(),
      })
    }
  }, [sessionId, appendLocal])

  const handleNewSession = useCallback(() => {
    // This just clears the pane state — parent handles actual new session flow
    resetPane()
  }, [resetPane])

  // Before paint, not a frame after it: what "ready" releases touches the scroller.
  const readySessionRef = useRef<string | null>(null)
  useLayoutEffect(() => {
    if (!sessionId || hydrating || readySessionRef.current === sessionId || (!currentSession && messages.length === 0 && !streamingText)) return
    readySessionRef.current = sessionId
    onContentReady?.(sessionId)
  }, [sessionId, hydrating, currentSession, messages.length, streamingText, onContentReady])

  const fileDrop = useFileDrop()
  // A threshold, not a default: a load that resolves inside the delay never
  // announces itself, and the transcript stays mounted underneath either way.
  const showSessionHydration = useHydrationSpinner(Boolean(sessionId && hydrating && messages.length === 0 && !streamingText))
  const titleBarState = paneTitleBarState({ sessionId, currentSession, loading, turnPending,
    backgroundActivity, delegatedActivity, paneTitle, paneEmployee, portalName })
  // The view lock follows the live turn, not `turnPending`: a stopped turn has no answer, so it stays pending.
  const titleBarViewControls = paneViewControls(titleBarState.session, engineRegistry, loading || currentSession?.status === 'running')
  const paneDelegatedActivity = (titleBarState.session.delegatedActivity as DelegatedActivity | null | undefined) ?? null
  const subagentView = useSubagentView(sessionId)
  // A terminal session is its shell and nothing else: no transcript, no composer.
  const terminalPane = sessionId && (terminal || isTerminalSession(currentSession)) ? sessionId : null
  // A document tab of this pane's group is showing (a file, a Todo): it covers the chat, which stays
  // mounted (scroll, draft and stream intact) but inert until its own tab is shown again. Only beside
  // the title bar, whose tab strip is the way back; a phone shows no strip, so it shows the chat.
  const titleBar = multiPane && onClose
  const paneTabId = usePaneTabId(sessionId)
  const shownFile = usePaneShownDoc(titleBar ? paneTabId : null)
  const detachState = useSessionChildren(sessionId && !terminalPane ? sessionId : null)
  const { parentDetached, todoDetachment } = detachState
  // A lone chat's page header floats over the pane's top; the transcript clears it with a padded band.
  // The notice takes that band's place (it starts below the header, the transcript below it), so the band
  // is zeroed for the transcript and the notice reads the page's value from `--pane-header-band`.
  const floatingHeader = !titleBar
  const noticeUnderHeader = Boolean(parentDetached || todoDetachment) && floatingHeader

  // The model chooser and the fallback control. They sit in the context inspector for every chat, a new one
  // included (FR-053), where Switch runs the same change on an existing chat and a new chat just tracks it.
  const modelControl = (
    <ModelSelectorRow
      mode={sessionId ? 'existing' : 'new'}
      value={selector}
      onChange={handleSelectorChange}
      pendingNote={effortPendingNote}
      errorNote={selectorError ?? undefined}
      disabled={loading}
      twoLine
      contextTokens={liveContextTokens ?? (currentSession?.lastContextTokens as number | null | undefined) ?? undefined}
      allowProfiles
      onEffectiveProfile={setEffectiveProfile}
      employeeRemote={sessionId ? sessionEmployeeRemote : selectedEmployeeRemote}
      employee={(sessionId ? sessionEmployeeName : selectedEmployee) ?? undefined}
      ownLoginChosen={sessionId ? sessionChoseOwnLogin(currentSession) : undefined}
    />
  )
  // Never locked by a running turn: a change reaches the gateway at once and applies from the next usage limit.
  const fallbackControl = sessionId ? (
    <SessionFallback
      sessionId={sessionId}
      view={parseFallbackView(currentSession?.fallback)}
      employee={sessionEmployeeName ? { name: sessionEmployeeName, displayName: employeeDisplayNames[sessionEmployeeName] ?? sessionEmployeeName } : null}
      undeclaredProfile={sessionProfileValue(currentSession?.claudeProfile as Session['claudeProfile']) === UNKNOWN_SESSION_PROFILE}
      onEditChain={() => setInspectorTransient(false)}
    />
  ) : (
    <FallbackModeChip
      sessionId={NEW_CHAT_FALLBACK_KEY}
      view={newChatFallback.view}
      save={newChatFallback.save}
    />
  )
  // The context inspector (US4): a chat's holds its context, a console's its details (state, host, command, linked
  // chat), so a console's tab is all terminal. A chat that is not started yet has one too, holding its model
  // controls, since no composer carries them. A member reads no session, so an existing chat has none for them.
  const inspectorSessionId = sessionId && principal?.kind !== 'member' ? sessionId : null
  const inspectorKey = sessionId ? inspectorSessionId : NEW_CHAT_INSPECTOR_KEY
  const [inspectorOpen, setInspectorOpen] = useInspectorOpen(inspectorKey)
  const [paneRef, paneWidth] = usePaneWidth()
  // The phone (the page's mobile layout) has no column: a context line above the composer opens it as a sheet (T407);
  // a console's line is the phone console's own, above its command line.
  const phone = !useCanHoldTab()
  // Under the threshold the column folds to its toggle, and opens over the chat rather than beside it.
  const narrowPane = !phone && paneWidth !== null && paneWidth < INSPECTOR_MIN_PANE_WIDTH
  // The overlay (a narrow pane) and the sheet (a phone) are open only while asked for; the column's state is stored.
  const [inspectorTransient, setInspectorTransient] = useState(false)
  useEffect(() => { setInspectorTransient(false) }, [inspectorKey, narrowPane, phone])
  // A section asked for from a menu (Teammates), a header's "+N" or its Sessions button opens the overlay or the sheet too; the column opens through the store.
  const inspectorReveal = useInspectorReveal(inspectorKey)
  useEffect(() => { if (inspectorReveal && (narrowPane || phone)) setInspectorTransient(true) }, [inspectorReveal, narrowPane, phone])
  const inspectorTopInset = floatingHeader ? 'var(--chat-header-band)' : undefined
  const inspectorShown = inspectorKey !== null && !phone && (narrowPane ? inspectorTransient : inspectorOpen)
  const inspectorData = {
    loading,
    status: currentSession?.status as string | undefined,
    lastContextTokens: currentSession?.lastContextTokens as number | null | undefined,
    liveContextTokens,
  }
  const closeInspector = () => { if (narrowPane) setInspectorTransient(false); else setInspectorOpen(false) }
  const storedTab = useInspectorTab(inspectorKey)
  const hasSessionsTab = Boolean(inspectorSessionId && sessionActions && !terminalPane)
  // The view on screen, which is Context wherever there is no Sessions view, whatever was last asked for. Null when hidden.
  const shownTab: InspectorTab | null = inspectorShown ? (hasSessionsTab ? storedTab : 'context') : null
  // The rail's icons: one shows its view beside the chat; the one already shown hides it.
  const selectInspectorTab = (tab: InspectorTab) => {
    if (shownTab === tab) return closeInspector()
    if (inspectorKey !== null) setInspectorTab(inspectorKey, tab)
    if (narrowPane) setInspectorTransient(true)
    else setInspectorOpen(true)
  }
  // What the session is doing beyond the turn in the transcript, told in the inspector: a message held behind a
  // turn typed in the claude terminal is waiting, not hung (with the way out), and background work (sub-agents,
  // monitors, delegated sessions) is still running after an idle turn. Hidden while a foreground turn streams (the
  // transcript's "Thinking" owns that) and in the CLI view.
  const waitingForTerminal = Boolean((currentSession?.turnProgress as { waitingForTerminalTurn?: boolean } | null | undefined)?.waitingForTerminalTurn)
  const showActivity = sessionId !== null && !(viewMode === 'cli') && !loading
  const sessionWorking = waitingForTerminal || (showActivity && hasActivityStatus(backgroundActivity, paneDelegatedActivity))
  const activityStatus = (placement: 'toolbar' | 'panel') => waitingForTerminal ? (
    <TerminalWaitStatus onStop={() => { void handleInterrupt() }} />
  ) : showActivity ? (
    <BackgroundActivityStatus
      placement={placement}
      activity={backgroundActivity}
      delegatedActivity={paneDelegatedActivity}
      employeeDisplayNames={employeeDisplayNames}
      sessionId={sessionId}
      onOpenSubagent={subagentView.open}
    />
  ) : undefined
  const statusControl = activityStatus('panel')
  // A board member reads no session, so has no inspector to tell it in: their composer keeps the status line.
  const composerStatus = sessionId !== null && inspectorSessionId === null ? activityStatus('toolbar') : undefined
  // A new chat is created with what the model controls resolve (the Claude account it may start on, an engine that is
  // installed), and they do that only while mounted. With their inspector folded, closed (a narrow pane, a phone's
  // sheet) the controls stay mounted out of sight, so a send still creates the chat with them.
  const newChatControlsParked = !sessionId && !(inspectorShown || (phone && inspectorTransient))
  const inspector = inspectorShown ? terminalPane && inspectorSessionId ? (
    <ConsoleInspector
      key={inspectorSessionId}
      sessionId={inspectorSessionId}
      layout={narrowPane ? 'overlay' : 'column'}
      topInset={inspectorTopInset}
      onClose={closeInspector}
    />
  ) : inspectorSessionId ? (
    <ChatInspector
      key={inspectorSessionId}
      sessionId={inspectorSessionId}
      layout={narrowPane ? 'overlay' : 'column'}
      topInset={inspectorTopInset}
      {...inspectorData}
      modelControl={modelControl}
      fallbackControl={fallbackControl}
      statusControl={statusControl}
      session={currentSession as Session | null ?? undefined}
      sessionActions={sessionActions}
      onClose={closeInspector}
    />
  ) : !sessionId ? (
    <NewChatInspector
      layout={narrowPane ? 'overlay' : 'column'}
      topInset={inspectorTopInset}
      modelControl={modelControl}
      fallbackControl={fallbackControl}
      onClose={closeInspector}
    />
  ) : null : null
  const phoneInspector = inspectorSessionId && phone && !terminalPane ? inspectorSessionId : null
  const phoneNewChatInspector = !sessionId && phone

  return (
    <div
      style={{
        display: 'flex',
        flexDirection: 'column',
        flex: 1,
        overflow: 'hidden',
        background: 'var(--bg)',
        position: 'relative',
        ...(noticeUnderHeader ? { '--pane-header-band': 'var(--chat-header-band)' } : {}),
      } as CSSProperties}
      data-chat-pane-session={sessionId ?? 'new'} data-chat-pane-active={String(isActive)} data-chat-multi-pane={multiPane ? '' : undefined}
      onClick={(event) => { if (!(event.target as Element).closest('[data-pane-focus-preserving]')) onFocus() }} onFocusCapture={(event) => { if (!(event.target as Element).closest('[data-pane-focus-preserving]')) onFocus() }}
      className="group/chat-pane"
      {...fileDrop.handlers}
    >
      {fileDrop.dragOver && <FileDropOverlay />}
      {titleBar ? (
        <ChatPaneTitleBar {...titleBarState} {...titleBarViewControls} active={isActive} backTo={paneBackTo} onClose={closeOffered ? onClose : undefined} sessionActions={sessionId ? sessionActions : undefined} viewMode={viewMode} />
      ) : null}
      {multiPane && copyNotice ? <ChatCopyToast placement="pane" /> : null}
      {showSessionHydration && !shownFile && <ChatHydrationOverlay />}

      <div ref={paneRef} style={PANE_ROW}>
      <div data-chat-pane-body data-composer-float={!multiPane && !terminalPane && !(viewMode === 'cli' && sessionId) ? '' : undefined} inert={shownFile ? true : undefined} style={noticeUnderHeader ? { ...CHAT_BODY_REGION, '--chat-header-band': '0px' } as CSSProperties : CHAT_BODY_REGION}>

      {/* Messages / CLI transcript — CliTerminal is display-only; ChatInput below
          sends. The transcript mounts on a blank composer too, with the employee
          picker as its empty state (any view mode — the CLI terminal mounts once
          the first message has created the session). Mounting it up front is what
          lets the first message land in a node that was already on screen. */}
      {loadError && sessionId && !terminalPane && (
        <SessionLoadNotice retrying={Boolean(loadRetrying)} onRetry={() => void reloadSession(sessionId)} />
      )}
      {parentDetached ? <ParentDetachedNotice at={parentDetached.createdAt} belowFloatingHeader={floatingHeader} /> : null}
      {todoDetachment ? <TodoDetachedNotice workItemId={todoDetachment.workItemId} at={todoDetachment.createdAt} belowFloatingHeader={floatingHeader && !parentDetached} /> : null}
      {terminalPane ? <TerminalPaneBody sessionId={terminalPane} /> : viewMode === 'cli' && sessionId ? (
        // Reserve flex space during lazy-chunk load so the ChatInput below stays
        // pinned to the bottom instead of flashing to the top for a frame.
        <Suspense fallback={<div style={{ flex: 1, minHeight: 0, background: 'var(--bg)' }} />}>
          <CliTerminal ref={cliTerminalRef} sessionId={sessionId} />
        </Suspense>
      ) : (
        <SessionQueueContext.Provider value={sessionQueue}>
          <ChatMessages
            covered={Boolean(shownFile)}
            initialScrollTop={initialScrollTop}
            initialAnchor={initialAnchor}
            messages={threadMessages}
            parkedMessages={parkedMessages}
            loading={loading}
            hydrating={hydrating}
            turnPending={turnPending}
            liveFinalResponseId={liveFinalResponseId}
            streamingText={streamingText}
            onRetry={(t, m) => void handleSend(t, m)}
            hasOlderMessages={hasOlderMessages}
            loadingOlderMessages={loadingOlderMessages}
            olderMessagesError={olderMessagesError}
            onLoadOlderMessages={loadOlderMessages}
            onPeek={onPeek}
            onOpenSubagent={subagentView.open}
            blockArrivals={blockArrivals}
            blockAnnouncement={blockAnnouncement}
            footer={staleChatNotice}
            backgroundActivity={backgroundActivity}
            delegatedActivity={paneDelegatedActivity}
            emptyState={sessionId ? undefined : newChatEmptyState ?? (
              <ScrollingEmptyState>
                <ChatEmployeePicker
                  employees={pickerEmployees}
                  selectedEmployee={selectedEmployee}
                  onSelect={(name) => { setSelectedEmployee(name); onNewChatEmployeeChange?.(name) }}
                  portalName={portalName}
                />
              </ScrollingEmptyState>
            )}
          />
        </SessionQueueContext.Provider>
      )}

      {terminalPane ? null : (<>
      {/* Contributed chat surface. Composer-adjacent rather than in the message
          list, because this is mounted for every view including CLI — a
          contribution's visibility does not depend on host state it cannot see. */}
      <Slot
        area={AREAS.chatComposer}
        variant="chip"
        className={`relative z-[12] mb-[var(--composer-overlap,0px)] flex shrink-0 flex-wrap items-center gap-1 py-[var(--space-1)] ${CHAT_COMPOSER_MEASURE}`}
      />

      {/* Queued messages wait above the composer too: force-send them all,
          in order, without hunting for each card in the transcript. */}
      {sessionId ? <QueuedBar count={sessionQueue.pendingCount} onSendAllNow={sessionQueue.sendAllNow} /> : null}
      {sessionId && scheduled.items.length > 0 ? <Suspense fallback={null}><ScheduledBar scheduled={scheduled} sessionId={sessionId} /></Suspense> : null}
      <VoiceCaption voice={voice} />
      <VoiceDecision voice={voice} />
      {/* The phone's context line, above the composer; the sheet it opens portals itself. */}
      {phoneInspector ? (
        <PhoneInspector
          key={phoneInspector}
          open={inspectorTransient}
          onOpenChange={setInspectorTransient}
          sessionId={phoneInspector}
          {...inspectorData}
          modelControl={modelControl}
          fallbackControl={fallbackControl}
          statusControl={statusControl}
          working={sessionWorking}
          session={currentSession as Session | null ?? undefined}
          sessionActions={sessionActions}
        />
      ) : null}
      {phoneNewChatInspector ? (
        <PhoneNewChatInspector
          open={inspectorTransient}
          onOpenChange={setInspectorTransient}
          label={selector.model || 'Model'}
          modelControl={modelControl}
          fallbackControl={fallbackControl}
        />
      ) : null}

      {/* Input — chat-style composer for every view, including CLI (the PTY engine
          accepts attachments + the prompt is injected into xterm via bracketed-paste). */}
      <ChatInput sessionId={sessionId} isActive={isActive}
        disabled={false}
        loading={loading}
        onSend={handleSend}
        onSchedule={sessionId && principal?.kind !== 'member' ? handleSchedule : undefined}
        onInterrupt={handleInterrupt}
        onNewSession={handleNewSession}
        onStatusRequest={handleStatusRequest}
        skillsVersion={skillsVersion}
        droppedFiles={fileDrop.droppedFiles}
        onDroppedFilesConsumed={fileDrop.clearDroppedFiles}
        focusTrigger={focusTrigger}
        statusSlot={composerStatus}
        voiceSlot={voice.enabled ? <VoiceControl voice={voice} /> : undefined}
        terminalActionsSlot={
          viewMode === 'cli' && sessionId ? (
            <CliKeybar onKey={(data) => cliTerminalRef.current?.sendKey(data)} />
          ) : undefined
        }
      />
      </>)}
      </div>
      {inspector}
      {/* The rail's dot stands in for the status while no view tells it: the bar is hidden, or it is a console's, which has none. */}
      {inspectorKey !== null && !phone ? (
        <InspectorRail active={shownTab} topInset={inspectorTopInset} working={sessionWorking && (!inspectorShown || Boolean(terminalPane))} sessionsTab={hasSessionsTab} onSelect={selectInspectorTab} />
      ) : null}
      {newChatControlsParked ? <div hidden inert>{modelControl}</div> : null}
      {shownFile ? (
        <div data-testid={docViewTestId(shownFile)} className="absolute inset-0 z-[6] flex flex-col bg-[var(--bg)]">
          <DocView doc={shownFile} />
        </div>
      ) : null}
      </div>
    </div>
  )
}

/** Stands in for a session id while the chip edits the chat that is not started yet. */
const NEW_CHAT_FALLBACK_KEY = 'new-chat'

/** The pane below its title bar, and the chat inside it: a file shown over the chat covers exactly this. */
const PANE_REGION = { position: 'relative', display: 'flex', flexDirection: 'column', flex: 1, minHeight: 0, overflow: 'hidden' } as const

/** The chat and, beside it, its context inspector. */
const PANE_ROW = { ...PANE_REGION, flexDirection: 'row' } as const

/** The chat's own stacking context: what floats over the transcript (the jump arrow) stays below a document shown over it. */
const CHAT_BODY_REGION = { ...PANE_REGION, minWidth: 0, isolation: 'isolate' } as const
