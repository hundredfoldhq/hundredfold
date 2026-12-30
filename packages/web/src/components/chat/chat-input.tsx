import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react'
import { keyboardOnTabStrip } from './strip-keyboard-focus'
import { useDepartmentName } from '@/hooks/use-department-name'
import type { MediaAttachment } from '@/lib/conversations'
import { MediaPreview } from './media-preview'
import { useOrg } from '@/hooks/use-employees'
import { useSkills } from '@/hooks/use-skills'
import { EmployeeAvatar } from '@/components/ui/employee-avatar'
import { CHAT_COMPOSER_MEASURE } from './chat-composer-presentation'
import {
  COMPOSER_ATTACH_BUTTON_CLASS, COMPOSER_PLUS_GLYPH, COMPOSER_SEND_ARROW, COMPOSER_SEND_BASE_CLASS, InterruptGlyph, SendLaterGlyph, COMPOSER_SEND_IDLE_CLASS,
  COMPOSER_SEND_READY_CLASS, COMPOSER_TEXTAREA_CLASS, COMPOSER_TOOLBAR_CLASS, ComposerCard,
} from './composer-parts'
import { useChatDraft } from './use-chat-draft'
import { isCoarsePointer } from '@/lib/terminal-input'
import { refuseOversizeAttachments } from '@/lib/native-attachment-limit'
import { mdMinWidth } from '@/lib/tab-layout-width'
import { Queue } from '@/components/ui/icon'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { canScheduleSend, scheduleHint, SCHEDULE_LONG_PRESS_MS, SCHEDULE_NEEDS_TEXT, SEND_BUTTON_HINT, SEND_BUTTON_LABEL, sendButtonMode, type SendButtonMode } from './send-button-mode'
import { DeliverySelect } from './delivery-select'
import { isPlainlyImage, pastedFileCandidates, resolvePastedImages } from './pasted-images'
import { readUnreportedImages } from '@/platform'
import { readSendDelivery, writeSendDelivery, type SendDelivery } from './send-delivery'

// The calendar and the picker are their own chunk, fetched once Schedule is available and the page is idle (see schedule-surfaces-load).
import { useIdlePreload } from '@/components/ui/lazy-overlay'
import { loadedScheduleSurfaces, preloadScheduleSurfaces, preloadScheduleSurfacesQuietly, type ScheduleSurfacesModule } from './schedule-surfaces-load'
import { InlineMessage } from '@/components/ui/inline-message'

/** The Schedule segment attached to Send (the mock-up's split button): where the row has room for it. The model chip and the status
 *  line now live in the inspector, so the row is +, Send and this (and voice or terminal keys when on); below 220px it is hidden
 *  and never pushes Send out. */
const SCHEDULE_SEGMENT_CLASS = 'hidden @min-[220px]/composer:flex h-11 w-11 md:h-[38px] md:w-[30px] pointer-coarse:w-11 shrink-0 items-center justify-center rounded-l-[6px] rounded-r-full border-none transition-colors duration-200'
const SCHEDULE_SEGMENT_ON = 'cursor-pointer bg-[var(--accent)] text-[var(--accent-contrast)] hover:bg-[color-mix(in_oklab,var(--foreground)_18%,var(--accent))] aria-expanded:bg-[color-mix(in_oklab,var(--foreground)_18%,var(--accent))]'
const SCHEDULE_SEGMENT_OFF = 'cursor-default bg-[var(--fill-tertiary)] text-[var(--text-quaternary)]'

interface Employee {
  name: string
  displayName?: string
  department?: string
  rank?: string
  engine?: string
}

interface SlashCommand {
  name: string
  description: string
  /** Whether this command needs an @employee argument */
  needsEmployee?: boolean
}

/** Built-in commands offered in the slash menu. `/new` and `/status` are handled
 *  client-side (see resolveClientCommand); `/compact` is sent like a message and
 *  the gateway routes it to the session engine's own compaction. */
export const BUILTIN_COMMANDS: SlashCommand[] = [
  { name: 'new', description: 'Start a new chat session' },
  { name: 'status', description: 'Show current session info' },
  { name: 'compact', description: "Compact this chat's context (Claude Code, opencode). On Claude, add focus: /compact keep the Todo ids" },
]

export type ClientCommand = 'new' | 'status'

export function resolveClientCommand(text: string): ClientCommand | null {
  const trimmed = text.trim()
  if (trimmed === '/new') return 'new'
  if (trimmed === '/status') return 'status'
  return null
}

interface ChatInputProps {
  /** Existing chat owned by this composer. Null is the new-chat composer. */
  sessionId?: string | null
  /** Only the focused pane may receive global composer commands or autofocus. */
  isActive?: boolean
  disabled: boolean
  loading: boolean
  onSend: (message: string, media?: MediaAttachment[], interrupt?: boolean) => boolean | void | Promise<boolean | void>
  onInterrupt?: () => void
  onNewSession: () => void
  onStatusRequest: () => void
  /** Incremented when skills change on the gateway, triggers re-fetch */
  skillsVersion?: number
  /** Files dropped onto the chat area (from parent drag & drop) */
  droppedFiles?: File[]
  /** Called after droppedFiles have been consumed as pending attachments */
  onDroppedFilesConsumed?: () => void
  /** Incrementing counter that triggers textarea focus when changed */
  focusTrigger?: number
  /** A new chat's model chooser and fallback control, in the toolbar. An existing chat's are in its context inspector. */
  selectorSlot?: React.ReactNode
  /** Optional ambient status (e.g. background-activity StateLine), rendered in
   *  the toolbar's flexible middle so it never shifts layout. */
  statusSlot?: React.ReactNode
  /** Optional terminal-key control, rendered in the toolbar beside Send. */
  terminalActionsSlot?: React.ReactNode
  /** Voice-mode control, beside Send. Absent unless the gateway has voice on. */
  voiceSlot?: React.ReactNode
  /** Sends the draft at `at` (an ISO instant) instead of now. Rejects with the gateway's words when it is refused, and the
   *  picker says them. Absent (a chat that does not exist yet) = the composer offers no scheduling. */
  onSchedule?: (message: string, media: MediaAttachment[] | undefined, at: string) => Promise<void>
}

/* ── File to MediaAttachment ─────────────────────────────── */

/**
 * Minimum widths that keep the model chip's icons (48px) and the waiting-on status (24px for the
 * dot and count, 40px, then 72px for the short label) visible in a narrow composer. A floor only
 * applies once the composer row has room for it. The thresholds were sized when the parts of the
 * row that never shrink were attach, a context ring, Send and the gaps (146px with phone-sized
 * buttons, 148px on desktop): each is 148px + the floors that would apply + 2px of slack. The ring
 * has since moved to the context inspector, which leaves more slack, not less: a busy row of any width
 * never overflows and never pushes Send out. Sized from the composer container, never the
 * viewport, because a chat-grid pane is phone-narrow on a wide screen. A row that also shows the
 * CLI keys or the voice control has less to spare, so it gets no floors (TOOLBAR_FLOORS is only
 * applied when `toolbarFloors` holds).
 */
const TOOLBAR_FLOORS = {
  selector: '@min-[198px]/composer:min-w-12',
  status: '@min-[222px]/composer:has-[>*]:min-w-6 @min-[238px]/composer:has-[>*]:min-w-10 @min-[270px]/composer:has-[>*]:min-w-[4.5rem]',
} as const

function resizeImage(file: File, maxPx: number): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image()
    const url = URL.createObjectURL(file)
    img.onload = () => {
      URL.revokeObjectURL(url)
      let { width, height } = img
      if (width > maxPx || height > maxPx) {
        const scale = maxPx / Math.max(width, height)
        width = Math.round(width * scale)
        height = Math.round(height * scale)
      }
      const canvas = document.createElement('canvas')
      canvas.width = width
      canvas.height = height
      const ctx = canvas.getContext('2d')
      if (!ctx) { reject(new Error('no canvas context')); return }
      ctx.drawImage(img, 0, 0, width, height)
      const mimeType = file.size > 50000 ? 'image/jpeg' : 'image/png'
      const quality = mimeType === 'image/jpeg' ? 0.85 : undefined
      resolve(canvas.toDataURL(mimeType, quality))
    }
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('image load failed')) }
    img.src = url
  })
}

async function fileToAttachment(file: File): Promise<MediaAttachment> {
  const isImage = file.type.startsWith('image/')
  const isAudio = file.type.startsWith('audio/')
  const isVideo = file.type.startsWith('video/')

  let dataUrl: string
  if (isImage) {
    dataUrl = await resizeImage(file, 1200)
  } else {
    dataUrl = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onloadend = () => resolve(reader.result as string)
      reader.onerror = reject
      reader.readAsDataURL(file)
    })
  }

  return {
    type: isImage ? 'image' : isAudio ? 'audio' : isVideo ? 'video' : 'file',
    url: dataUrl,
    name: file.name,
    mimeType: file.type,
    size: file.size,
    file,
  }
}

/* ── Component ──────────────────────────────────────────── */

export function ChatInput({
  sessionId = null,
  isActive = true,
  disabled,
  loading,
  onSend,
  onInterrupt,
  onNewSession,
  onStatusRequest,
  skillsVersion,
  droppedFiles,
  onDroppedFilesConsumed,
  focusTrigger,
  selectorSlot,
  statusSlot,
  terminalActionsSlot,
  voiceSlot,
  onSchedule,
}: ChatInputProps) {
  const { value, setValue, pendingSend, restored, clearRestored } = useChatDraft(sessionId)
  const [employees, setEmployees] = useState<Employee[]>([])
  const departmentName = useDepartmentName()
  const [showMentions, setShowMentions] = useState(false)
  const [mentionFilter, setMentionFilter] = useState('')
  const [mentionIndex, setMentionIndex] = useState(0)
  const [slashCommands, setSlashCommands] = useState<SlashCommand[]>(BUILTIN_COMMANDS)
  const [showCommands, setShowCommands] = useState(false)
  const [commandFilter, setCommandFilter] = useState('')
  const [commandIndex, setCommandIndex] = useState(0)
  const [pendingAttachments, setPendingAttachments] = useState<MediaAttachment[]>([])
  // A pasted image the composer could not attach: said where the person is looking, until they type or attach again.
  const [attachError, setAttachError] = useState<string | null>(null)
  // While a turn runs, a sent message either waits for it or cuts it off.
  // The standing choice is remembered across sessions.
  const [sendDelivery, setSendDelivery] = useState<SendDelivery>(() => readSendDelivery(typeof localStorage === 'undefined' ? null : localStorage))
  useEffect(() => { writeSendDelivery(typeof localStorage === 'undefined' ? null : localStorage, sendDelivery) }, [sendDelivery])
  // The schedule picker: a popover from the chevron on a pointer device, a sheet from a long press or the + menu on touch.
  const [scheduleShell, setScheduleShell] = useState<'popover' | 'sheet' | null>(null)
  const [scheduleError, setScheduleError] = useState<string | null>(null)
  // The calendar and picker are their own chunk. A surface is drawn only once it is in hand, so it opens whole, never as an empty shell.
  const [fetchedSurfaces, setScheduleSurfaces] = useState<ScheduleSurfacesModule | null>(null)
  // Fetched ahead of any press (idle, hover), it is already in hand when one comes, so the surface opens on that press.
  const scheduleSurfaces = fetchedSurfaces ?? loadedScheduleSurfaces()
  const [plusMenuOpen, setPlusMenuOpen] = useState(false)
  const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const longPressed = useRef(false)
  const chevronRef = useRef<HTMLButtonElement>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  // An input that mounts in a pane that is not active (a split remounts its panes) finds a request
  // already raised for the input before it: that one is spent, and must not fire when the pane is
  // next activated, which a click on one of its tabs does.
  const handledFocusTriggerRef = useRef(isActive ? 0 : focusTrigger ?? 0)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const rafRef = useRef<number | null>(null)
  const previousSkillsVersionRef = useRef(skillsVersion)
  const { data: orgData } = useOrg()
  const { data: skillsData, refetch: refetchSkills } = useSkills()

  // Live mirrors so async handlers read the latest value without re-creating
  // themselves (and without stale-closure races on send).
  const valueRef = useRef('')
  const pendingAttachmentsRef = useRef<MediaAttachment[]>([])
  const submittingRef = useRef(false)
  const disabledRef = useRef(disabled)
  const sendTextRef = useRef<(rawText: string, media: MediaAttachment[]) => Promise<boolean>>(async () => false)
  pendingAttachmentsRef.current = pendingAttachments
  valueRef.current = value
  disabledRef.current = disabled

  const resize = useCallback((el: HTMLTextAreaElement) => {
    if (rafRef.current != null) cancelAnimationFrame(rafRef.current)
    rafRef.current = requestAnimationFrame(() => {
      el.style.height = 'auto'
      el.style.height = Math.min(el.scrollHeight, 180) + 'px'
    })
  }, [])

  useEffect(() => {
    return () => {
      if (rafRef.current != null) cancelAnimationFrame(rafRef.current)
    }
  }, [])

  // Focus after session switches once the remounted textarea is ready.
  // Skip mobile so switching sessions does not pop the on-screen keyboard.
  // Each trigger is handled once so reactivating a pane leaves shortcuts available.
  useEffect(() => {
    if (!isActive || !focusTrigger || focusTrigger <= handledFocusTriggerRef.current) return
    handledFocusTriggerRef.current = focusTrigger
    if (window.innerWidth < mdMinWidth()) return
    // A remounted composer replays its chat's last request; the keyboard walking a tab strip keeps the focus.
    const raf = requestAnimationFrame(() => { if (!keyboardOnTabStrip(document.activeElement)) textareaRef.current?.focus() })
    return () => cancelAnimationFrame(raf)
  }, [focusTrigger, isActive])
  const mentionItemRefs = useRef<Map<number, HTMLButtonElement>>(new Map())

  // Floors assume the toolbar's fixed parts; extra fixed controls leave no room to spare.
  const toolbarFloors = !terminalActionsSlot && !voiceSlot

  // Consume files dropped onto the chat area by the parent
  const consumedRef = useRef<File[] | undefined>(undefined)
  useEffect(() => {
    if (!droppedFiles || droppedFiles.length === 0) return
    // Guard against React Strict Mode double-firing the effect
    if (consumedRef.current === droppedFiles) return
    consumedRef.current = droppedFiles
    ;(async () => {
      const newAttachments: MediaAttachment[] = []
      const { accepted, error } = refuseOversizeAttachments(droppedFiles)
      for (const file of accepted) {
        newAttachments.push(await fileToAttachment(file))
      }
      setAttachError(error)
      setPendingAttachments((prev) => [...prev, ...newAttachments])
      onDroppedFilesConsumed?.()
    })()
  }, [droppedFiles, onDroppedFilesConsumed])

  // Load employees for @mention (with full details)
  useEffect(() => {
    if (!Array.isArray(orgData?.employees)) return
    setEmployees(orgData.employees.map((emp) => ({
      name: emp.name,
      displayName: emp.displayName,
      department: emp.department,
      rank: emp.rank,
      engine: emp.engine,
    })))
  }, [orgData])

  // Load skills as slash commands.
  useEffect(() => {
    if (!Array.isArray(skillsData)) return
    const skillCommands: SlashCommand[] = skillsData
      .filter((s) => !BUILTIN_COMMANDS.some((b) => b.name === s.name))
      .map((s) => ({
        name: s.name as string,
        description: (s.description as string) || '',
        needsEmployee: s.name === 'sync',
      }))
    setSlashCommands([...BUILTIN_COMMANDS, ...skillCommands])
  }, [skillsData])

  useEffect(() => {
    if (previousSkillsVersionRef.current === skillsVersion) return
    previousSkillsVersionRef.current = skillsVersion
    void refetchSkills()
  }, [skillsVersion, refetchSkills])


  const handleMentionSelect = useCallback(
    (name: string) => {
      const atIdx = value.lastIndexOf('@')
      if (atIdx !== -1) {
        const before = value.slice(0, atIdx)
        setValue(before + '@' + name + ' ')
      }
      setShowMentions(false)
      textareaRef.current?.focus()
    },
    [value]
  )

  const handleCommandSelect = useCallback(
    (cmd: SlashCommand) => {
      if (cmd.needsEmployee) {
        // Insert command + @ to trigger mention autocomplete
        setValue('/' + cmd.name + ' @')
        setShowCommands(false)
        // Trigger mention dropdown
        setMentionFilter('')
        setMentionIndex(0)
        setShowMentions(true)
      } else {
        setValue('/' + cmd.name)
        setShowCommands(false)
      }
      textareaRef.current?.focus()
    },
    []
  )

  function handleChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
    const val = e.target.value
    setValue(val)
    clearRestored()
    setAttachError(null)

    // Detect slash commands: text starts with / and has no space yet (still typing the command name)
    if (val.startsWith('/') && !val.includes(' ')) {
      const filter = val.slice(1).toLowerCase()
      setCommandFilter(filter)
      setCommandIndex(0)
      setShowCommands(true)
      setShowMentions(false)
      return
    }
    setShowCommands(false)

    // Detect @mentions
    const atIdx = val.lastIndexOf('@')
    if (atIdx !== -1) {
      const afterAt = val.slice(atIdx + 1)
      if (!afterAt.includes(' ') && !afterAt.includes('\n')) {
        setMentionFilter(afterAt.toLowerCase())
        setMentionIndex(0)
        setShowMentions(true)
        return
      }
    }
    setShowMentions(false)
  }

  function handleKeyDown(e: React.KeyboardEvent<HTMLTextAreaElement>) {
    // Command autocomplete navigation
    if (showCommands && filteredCommands.length > 0) {
      const max = filteredCommands.length
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setCommandIndex((prev) => (prev + 1) % max)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setCommandIndex((prev) => (prev - 1 + max) % max)
        return
      }
      if (e.key === 'Tab' || e.key === 'Enter') {
        e.preventDefault()
        handleCommandSelect(filteredCommands[commandIndex])
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setShowCommands(false)
        return
      }
    }

    // Mention autocomplete navigation
    if (showMentions && filteredEmployees.length > 0) {
      const max = Math.min(filteredEmployees.length, 8)
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        setMentionIndex((prev) => (prev + 1) % max)
        return
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault()
        setMentionIndex((prev) => (prev - 1 + max) % max)
        return
      }
      if (e.key === 'Tab' || e.key === 'Enter') {
        e.preventDefault()
        handleMentionSelect(filteredEmployees[mentionIndex].name)
        return
      }
      if (e.key === 'Escape') {
        e.preventDefault()
        setShowMentions(false)
        return
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      // Enter that confirms an IME composition belongs to the IME (keyCode 229
      // covers browsers that clear isComposing before keydown fires).
      if (e.nativeEvent.isComposing || e.keyCode === 229) return
      // Soft keyboards have no Shift+Enter: the return key writes a newline and
      // the Send button is the only way to send. Checked per keypress so a
      // keyboard docked to a tablet is honoured as soon as the pointer changes.
      if (isCoarsePointer()) return
      e.preventDefault()
      handleSubmit()
    }
  }

  // Send core — resolves client-only commands, otherwise keeps the draft until
  // onSend acknowledges it. Shared by the Enter/tap path (handleSubmit) and the
  // composer-control path (Talk drafting and sending).
  async function sendText(rawText: string, media: MediaAttachment[], delivery: SendDelivery = sendDelivery): Promise<boolean> {
    const trimmed = rawText.trim()
    const hasMedia = media.length > 0

    if ((!trimmed && !hasMedia) || disabledRef.current || submittingRef.current) return false
    submittingRef.current = true

    const command = resolveClientCommand(trimmed)
    if (command === 'new') {
      valueRef.current = ''
      setValue('')
      onNewSession()
      submittingRef.current = false
      return true
    }
    if (command === 'status') {
      valueRef.current = ''
      setValue('')
      onStatusRequest()
      submittingRef.current = false
      return true
    }
    const mediaToSend = hasMedia ? [...media] : undefined
    const acknowledgeDraft = pendingSend()
    setShowMentions(false)
    setShowCommands(false)
    try {
      const sending = onSend(trimmed, mediaToSend, delivery === 'now')
      const accepted = typeof sending === 'boolean' ? sending : sending ? (await sending) !== false : true
      if (!accepted) return false
      acknowledgeDraft()
      if (valueRef.current === rawText) {
        valueRef.current = ''
        if (textareaRef.current) textareaRef.current.style.height = 'auto'
      }
      pendingAttachmentsRef.current = pendingAttachmentsRef.current.filter(attachment => !media.includes(attachment))
      setPendingAttachments(current => current.filter(attachment => !media.includes(attachment)))
      return true
    } catch {
      return false
    } finally {
      submittingRef.current = false
    }
  }
  sendTextRef.current = sendText

  function handleSubmit() {
    void sendText(value, pendingAttachments)
  }

  /** Schedules the draft for `at`. The draft stays until the gateway has taken it, and is then cleared as a send clears it
   *  (Slack's way); a refusal leaves it where it was and is said in the picker. */
  async function scheduleText(at: string): Promise<boolean> {
    const text = valueRef.current.trim()
    const media = pendingAttachmentsRef.current
    if (!onSchedule || (!text && media.length === 0) || disabledRef.current || submittingRef.current) return false
    // The gateway takes a scheduled message as it takes a sent one, and a sent one needs text: files alone cannot be scheduled.
    if (!text) {
      setScheduleError(SCHEDULE_NEEDS_TEXT)
      return false
    }
    if (resolveClientCommand(text)) {
      setScheduleError('Commands run now and cannot be scheduled.')
      return false
    }
    submittingRef.current = true
    setScheduleError(null)
    const rawText = valueRef.current
    const acknowledgeDraft = pendingSend()
    try {
      await onSchedule(text, media.length > 0 ? [...media] : undefined, at)
      acknowledgeDraft()
      if (valueRef.current === rawText) {
        valueRef.current = ''
        if (textareaRef.current) textareaRef.current.style.height = 'auto'
      }
      pendingAttachmentsRef.current = pendingAttachmentsRef.current.filter((attachment) => !media.includes(attachment))
      setPendingAttachments((current) => current.filter((attachment) => !media.includes(attachment)))
      setScheduleShell(null)
      return true
    } catch (cause) {
      setScheduleError(cause instanceof Error && cause.message ? cause.message : 'Could not schedule it, try again.')
      return false
    } finally {
      submittingRef.current = false
    }
  }

  function openSchedule(shell: 'popover' | 'sheet') {
    setScheduleError(null)
    setPlusMenuOpen(false)
    setScheduleShell(shell)
  }
  function closeSchedule() {
    setScheduleShell(null)
    setScheduleError(null)
  }
  function cancelLongPress() {
    if (longPressTimer.current) clearTimeout(longPressTimer.current)
    longPressTimer.current = null
  }
  useEffect(() => cancelLongPress, [])
  // An open request that finds the chunk not yet loaded waits for it; one that cannot be loaded is dropped, and the next press asks again.
  useEffect(() => {
    if (!scheduleShell || scheduleSurfaces) return
    let live = true
    preloadScheduleSurfaces().then(
      (module) => { if (live) setScheduleSurfaces(module) },
      () => { if (live) setScheduleShell(null) },
    )
    return () => { live = false }
  }, [scheduleShell, scheduleSurfaces])
  // While it waits nothing is drawn, so the surface's own dismissal is not there to cancel it: an Escape, or a press anywhere but on
  // the button that asked, withdraws the request, and it does not open over wherever the person has gone once the chunk lands.
  useEffect(() => {
    if (!scheduleShell || scheduleSurfaces) return
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') closeSchedule() }
    const onPress = (event: PointerEvent) => {
      if (event.target instanceof Element && event.target.closest('[data-testid="schedule-chevron"],[data-testid="schedule-clock"]')) return
      closeSchedule()
    }
    document.addEventListener('keydown', onKey, true)
    document.addEventListener('pointerdown', onPress, true)
    return () => { document.removeEventListener('keydown', onKey, true); document.removeEventListener('pointerdown', onPress, true) }
  }, [scheduleShell, scheduleSurfaces])
  // Escape on the popover hands focus back to the chevron it opened from (the keyboard user is not left on the body). Heard in
  // capture on the document and acted on after the popover has closed; an outside press or a pick closes without it.
  useEffect(() => {
    if (scheduleShell !== 'popover' || !scheduleSurfaces) return
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') queueMicrotask(() => chevronRef.current?.focus())
    }
    document.addEventListener('keydown', onKey, true)
    return () => document.removeEventListener('keydown', onKey, true)
  }, [scheduleShell, scheduleSurfaces])
  // The draft is gone (sent, or edited away) with the schedule picker open: nothing left to schedule.
  const draftEmpty = value.trim().length === 0 && pendingAttachments.length === 0
  useEffect(() => { if (draftEmpty) { setScheduleShell(null); setPlusMenuOpen(false) } }, [draftEmpty])

  async function handleFileAttach(e: React.ChangeEvent<HTMLInputElement>) {
    const files = e.target.files
    if (!files || files.length === 0) return

    const newAttachments: MediaAttachment[] = []
    const { accepted, error } = refuseOversizeAttachments(Array.from(files))
    for (const file of accepted) {
      newAttachments.push(await fileToAttachment(file))
    }
    setAttachError(error)
    setPendingAttachments((prev) => [...prev, ...newAttachments])
    e.target.value = ''
  }

  function removePendingAttachment(index: number) {
    setPendingAttachments((prev) => prev.filter((_, i) => i !== index))
  }

  async function handlePaste(e: React.ClipboardEvent<HTMLTextAreaElement>) {
    // The clipboard is only readable during the event: take the files now, decode them after.
    const candidates = pastedFileCandidates(e.clipboardData)
    const unreported = candidates.length === 0 ? readUnreportedImages(e.clipboardData, e.currentTarget) : null
    if (candidates.length === 0 && !unreported) return
    if (candidates.some(isPlainlyImage)) e.preventDefault()
    try {
      const images = unreported ? await unreported : await resolvePastedImages(candidates)
      if (images.length === 0) return
      // A file the browser says is an image but cannot decode is refused as a whole, never half attached.
      const attachments: MediaAttachment[] = []
      const { accepted, error } = refuseOversizeAttachments(images)
      for (const image of accepted) attachments.push(await fileToAttachment(image))
      setAttachError(error)
      setPendingAttachments((prev) => [...prev, ...attachments])
    } catch {
      setAttachError('An image could not be attached. Try the attach button instead.')
    }
  }

  // Auto-resize textarea when value changes programmatically (e.g., a Talk draft)
  useEffect(() => {
    if (textareaRef.current) {
      resize(textareaRef.current)
    }
  }, [value, resize])

  const filteredCommands = useMemo(
    () => slashCommands.filter((c) => c.name?.toLowerCase().startsWith(commandFilter)),
    [slashCommands, commandFilter]
  )

  const filteredEmployees = useMemo(
    () => employees.filter((e) => e.name?.toLowerCase().includes(mentionFilter)),
    [employees, mentionFilter]
  )

  const hasContent = value.trim().length > 0 || pendingAttachments.length > 0
  const sendMode = sendButtonMode({ running: loading, canInterrupt: !!onInterrupt, hasContent, delivery: sendDelivery })
  const hasText = value.trim().length > 0
  const canSchedule = !!onSchedule && !disabled && canScheduleSend({ mode: sendMode, hasSession: !!sessionId, clientCommand: resolveClientCommand(value.trim()) !== null, hasText })
  // Once Schedule is available and the page is idle, fetch the picker, so the first press finds it loaded.
  useIdlePreload(useCallback(() => { if (canSchedule) preloadScheduleSurfacesQuietly() }, [canSchedule]))
  const scheduleBlockedHint = scheduleHint({ hasText, hasAttachments: pendingAttachments.length > 0 })
  const touch = isCoarsePointer()

  return (
    <div data-chat-composer className="pt-[var(--space-3)] pb-[max(var(--keyboard-inset),var(--safe-bottom),var(--space-3))] bg-[var(--bg)] shrink-0 relative">
      {/* Soft top scrim — fades scrolling content into the composer instead of a
          hard 1px divider. Borderless, readable over the thread in both themes.
          Stays full-bleed (spans the whole thread width). */}
      <div aria-hidden data-chat-composer-fade className="pointer-events-none absolute -top-5 left-0 right-0 h-5 bg-gradient-to-b from-transparent to-[var(--bg)]" />
      {/* Centered measure — caps the composer to the same column as the message
          text (--chat-measure + the message rows' space-3/space-8 side insets), so
          the card lines up edge-for-edge with the thread content instead of
          spanning the full pane. Mobile stays effectively full-width. */}
      <div data-chat-composer-measure className={`relative ${CHAT_COMPOSER_MEASURE}`}>
      {/* Slash command autocomplete */}
      {showCommands && filteredCommands.length > 0 && (
        <div className="absolute bottom-full left-3 right-3 lg:left-8 lg:right-8 mb-1 bg-overlay shadow-overlay rounded-[var(--radius-lg)] p-1 max-h-60 overflow-y-auto z-10">
          {filteredCommands.map((cmd, idx) => {
            const isHighlighted = idx === commandIndex
            return (
              <button
                key={cmd.name}
                ref={(el) => {
                  if (isHighlighted && el) el.scrollIntoView({ block: 'nearest' })
                }}
                onClick={() => handleCommandSelect(cmd)}
                className={`w-full text-left rounded-[var(--radius-sm)] py-[var(--space-2)] px-[var(--space-3)] text-[length:var(--text-footnote)] ${isHighlighted ? 'bg-[var(--fill-secondary)]' : 'bg-transparent'} border-none cursor-pointer flex items-center gap-[var(--space-2)] text-[var(--text-primary)]`}
              >
                <span className="font-[family-name:var(--font-mono)] font-[var(--weight-semibold)] text-[var(--accent)] text-[length:var(--text-footnote)]">/{cmd.name}</span>
                <span className="text-[var(--text-tertiary)] text-[length:var(--text-caption1)]">{cmd.description}</span>
              </button>
            )
          })}
        </div>
      )}

      {/* Mention autocomplete */}
      {showMentions && filteredEmployees.length > 0 && (
        <div className="absolute bottom-full left-3 right-3 lg:left-8 lg:right-8 mb-1 bg-overlay shadow-overlay rounded-[var(--radius-lg)] p-1 max-h-40 overflow-y-auto z-10">
          {filteredEmployees.slice(0, 8).map((emp, idx) => {
            const isHighlighted = idx === mentionIndex
            return (
              <button
                key={emp.name}
                ref={(el) => {
                  if (el) mentionItemRefs.current.set(idx, el)
                  else mentionItemRefs.current.delete(idx)
                  if (isHighlighted && el) el.scrollIntoView({ block: 'nearest' })
                }}
                onClick={() => handleMentionSelect(emp.name)}
                className={`w-full text-left rounded-[var(--radius-sm)] py-[var(--space-2)] px-[var(--space-3)] text-[length:var(--text-footnote)] ${isHighlighted ? 'bg-[var(--fill-secondary)]' : 'bg-transparent'} border-none cursor-pointer flex items-center gap-[var(--space-2)] text-[var(--text-primary)]`}
              >
                <EmployeeAvatar name={emp.name} size={20} />
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-[var(--space-2)]">
                    <span className="font-[var(--weight-semibold)]">{emp.displayName || emp.name}</span>
                    <span className="font-[family-name:var(--font-mono)] text-[length:var(--text-caption2)] text-[var(--text-tertiary)]">@{emp.name}</span>
                  </div>
                  {emp.department && (
                    <div className="text-[length:var(--text-caption2)] text-[var(--text-tertiary)] flex gap-[var(--space-2)] mt-0.5">
                      <span>{departmentName(emp.department)}</span>
                      {emp.engine && (
                        <span className="text-[var(--accent)] font-[var(--weight-medium)]">{emp.engine}</span>
                      )}
                    </div>
                  )}
                </div>
              </button>
            )
          })}
        </div>
      )}

      {/* Pending attachments preview */}
      {pendingAttachments.length > 0 && (
        <div className="mb-[var(--space-2)]">
          <MediaPreview
            attachments={pendingAttachments}
            onRemove={removePendingAttachment}
          />
        </div>
      )}

      {/* The schedule sheet (touch): a sibling of the card, so the card's click-to-focus does not swallow its presses. The
          popover is the app's, beside the chevron below; the + menu is the app's menu, on the + button. */}
      {scheduleShell === 'sheet' && onSchedule && scheduleSurfaces && (
        <scheduleSurfaces.ScheduleSheet error={scheduleError} onPick={(at) => void scheduleText(at)} onClose={closeSchedule} />
      )}

      {/* Composer card — borderless: soft fill + shadow do the separating, no
          hairline at rest. A low-opacity accent ring (not a 1px border) marks
          the streaming state. */}
      <ComposerCard active={isActive} loading={loading} disabled={disabled} textareaRef={textareaRef}>
        {attachError && (
          <InlineMessage level="error" size="caption" data-testid="attach-error" className="m-0 px-1 pb-1">
            {attachError}
          </InlineMessage>
        )}
        {restored && (
          <InlineMessage level="info" size="caption" data-testid="draft-restored-notice" className="m-0 px-1 pb-1">
            That scheduled message is no longer scheduled. Your edit is back here as a draft.
          </InlineMessage>
        )}
        {/* Textarea */}
        <textarea
          id={isActive ? 'chat-textarea' : undefined}
          data-chat-textarea
          data-chat-session={sessionId ?? 'new'}
          ref={textareaRef}
          value={value}
          onChange={handleChange}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          onPointerDown={(e) => e.stopPropagation()}
          placeholder={
            disabled ? 'Waiting for response...'
              : loading ? (sendDelivery === 'now' ? 'Send now, interrupting the reply...' : 'Queue another message...')
                : 'Type a message...'
          }
          rows={1}
          disabled={disabled}
          className={`${COMPOSER_TEXTAREA_CLASS} ${disabled ? 'opacity-50' : 'opacity-100'}`}
          onInput={(e) => {
            resize(e.target as HTMLTextAreaElement)
          }}
        />
        <input
          ref={fileInputRef}
          type="file"
          accept="image/*,audio/*,video/*,.pdf,.doc,.docx,.txt,.csv,.json,.zip"
          multiple
          className="hidden"
          onChange={handleFileAttach}
        />

        {/* Toolbar: [+ attach] · [model chip] · spacer · [terminal keys] · [voice mode] · [send]. A container, so the chip degrades against THIS composer's width — a pane in a 3-column grid is narrow while the viewport is not. */}
        <div className={COMPOSER_TOOLBAR_CLASS}>
          {/* Attach. On touch with scheduling, + is a menu (attach, or schedule the draft): a long press on Send is not
              discoverable on its own. A pointer device keeps its one-tap attach. */}
          {touch && onSchedule ? (
            <DropdownMenu open={plusMenuOpen} onOpenChange={setPlusMenuOpen}>
              <DropdownMenuTrigger asChild>
                <button
                  aria-label="Attach or schedule"
                  title="Attach or schedule"
                  data-testid="plus-menu-trigger"
                  onPointerDown={(e) => e.stopPropagation()}
                  className={COMPOSER_ATTACH_BUTTON_CLASS}
                >
                  {COMPOSER_PLUS_GLYPH}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent side="top" align="start" data-testid="plus-menu" aria-label="Composer actions" className="min-w-[220px]">
                <DropdownMenuItem data-testid="plus-menu-attach" className="min-h-11" onSelect={() => { setScheduleShell(null); fileInputRef.current?.click() }}>
                  Attach file
                </DropdownMenuItem>
                <DropdownMenuItem
                  data-testid="plus-menu-schedule"
                  className="min-h-11"
                  disabled={!canSchedule}
                  onSelect={() => openSchedule('sheet')}
                >
                  <span className="flex min-w-0 flex-col">
                    <span>Schedule message…</span>
                    {!canSchedule && <span className="text-[length:var(--text-caption1)] font-normal text-[var(--text-tertiary)]">{scheduleBlockedHint}</span>}
                  </span>
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : (
            <button
              aria-label="Attach file"
              title="Attach file"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={() => { setScheduleShell(null); fileInputRef.current?.click() }}
              className={COMPOSER_ATTACH_BUTTON_CLASS}
            >
              {COMPOSER_PLUS_GLYPH}
            </button>
          )}

          {/* Model chip — wrapped so clicks on the trigger (and its inline popover)
              don't re-trigger card focus. The cap bounds a long model label, and
              the wrapper still shrinks when the cap is more than the row has left,
              so nothing in the slot can push Send outside a narrow pane. Where
              the row has room for it, it keeps at least its icons (model,
              fallback): see TOOLBAR_FLOORS. */}
          {selectorSlot && (
            <div
              className={`flex min-w-0 max-w-[55%] shrink items-center overflow-hidden ${toolbarFloors ? TOOLBAR_FLOORS.selector : ''}`}
              onPointerDown={(e) => e.stopPropagation()}
            >
              {selectorSlot}
            </div>
          )}

          {/* Ambient status sits left-anchored in the toolbar's flexible middle,
              reading as a continuation of the model chip's cluster rather than a
              floating center element. flex-1 (basis-0) claims only LEFTOVER
              space, and an overlong status clips inside this container. While it
              shows something it keeps a floor where the row has room for one:
              see TOOLBAR_FLOORS. */}
          <div className={`flex min-w-0 flex-1 items-center justify-start overflow-hidden pl-1 ${toolbarFloors ? TOOLBAR_FLOORS.status : ''}`}>
            {statusSlot}
          </div>

          {/* Terminal keys — only in the CLI view, where they have something to
              send. Sits with the other composer controls. */}
          {terminalActionsSlot && (
            <div className="shrink-0" onPointerDown={(e) => e.stopPropagation()}>
              {terminalActionsSlot}
            </div>
          )}

          {/* Voice mode — a spoken conversation with the session. Sits before
              Send; absent (no box, no gap) unless voice is on. */}
          {voiceSlot}

          {/* One persistent circular button whose icon states what pressing it does:
                • idle      — empty field, nothing running (muted, inert)
                • send      — a draft, nothing running (solid accent arrow)
                • queue     — a draft while a turn runs, delivery `queue`
                              (accent-tinted queue list: waits, never red)
                • interrupt — a draft while a turn runs, delivery `now`
                              (red-ringed plane with a cross: cancels the turn)
                • stop      — no draft, a turn running (solid red square)
              The mode comes from sendButtonMode(), fed by the same sendDelivery
              sendText() reads. Glyphs crossfade keyed on the mode. */}
          {(() => {
            const mode = sendButtonMode({ running: loading, canInterrupt: !!onInterrupt, hasContent, delivery: sendDelivery })
            // Disabled only when there's genuinely nothing to do: an empty idle
            // field, or the parent is blocking sends and there is no stop to offer.
            const isDisabled =
              mode === 'idle' ? true
              : mode === 'stop' ? false
              : disabled
            const glyph = (name: string, modes: SendButtonMode[]) => {
              const on = modes.includes(mode)
              return {
                className: `absolute inset-0 flex items-center justify-center transition-all duration-200 ease-in-out ${on ? 'opacity-100 scale-100' : 'opacity-0 scale-50'}`,
                'data-glyph': name,
                'data-active': on ? 'true' : 'false',
              }
            }
            const scheduleTitle = canSchedule ? 'Schedule message…' : scheduleBlockedHint === SCHEDULE_NEEDS_TEXT ? SCHEDULE_NEEDS_TEXT : 'Write a message to schedule it'
            const segmentClass = `${SCHEDULE_SEGMENT_CLASS} ${canSchedule ? SCHEDULE_SEGMENT_ON : SCHEDULE_SEGMENT_OFF}`
            return (
              <span className="inline-flex shrink-0 items-stretch gap-0.5">
              {/* Delivery for the next message: the rounded left end of the send button, only while a turn runs (queue waits for it,
                  send-now cuts it off). Remembered across sessions. */}
              {loading && <DeliverySelect value={sendDelivery} onChange={setSendDelivery} />}
              <button
                onPointerDown={(e) => {
                  e.stopPropagation()
                  // Touch: a finger that stays on Send opens the schedule sheet instead of sending.
                  longPressed.current = false
                  if (!touch || !canSchedule || e.pointerType === 'mouse') return
                  cancelLongPress()
                  longPressTimer.current = setTimeout(() => {
                    longPressTimer.current = null
                    longPressed.current = true
                    openSchedule('sheet')
                  }, SCHEDULE_LONG_PRESS_MS)
                }}
                onPointerUp={cancelLongPress}
                onPointerCancel={cancelLongPress}
                onPointerLeave={cancelLongPress}
                onContextMenu={(e) => { if (touch && canSchedule) e.preventDefault() }}
                onClick={() => {
                  if (longPressed.current) { longPressed.current = false; return }
                  if (mode === 'stop') onInterrupt?.()
                  else if (mode !== 'idle') handleSubmit()
                }}
                disabled={isDisabled}
                aria-label={SEND_BUTTON_LABEL[mode]}
                title={SEND_BUTTON_HINT[mode]}
                data-send-mode={mode}
                className={`${COMPOSER_SEND_BASE_CLASS} ${loading ? '@min-[220px]/composer:rounded-l-[6px]' : ''} ${onSchedule ? '@min-[220px]/composer:rounded-r-[6px]' : ''} ${
                  mode === 'stop'
                    ? 'bg-[var(--danger)] text-[var(--danger-foreground)] cursor-pointer'
                    : mode === 'interrupt'
                      ? 'bg-[var(--danger-soft)] text-[var(--system-red)] shadow-[inset_0_0_0_1.5px_var(--system-red)] cursor-pointer'
                      : mode === 'queue'
                        ? 'bg-[var(--accent-fill)] text-[var(--accent-soft-foreground)] shadow-[inset_0_0_0_1.5px_var(--accent)] cursor-pointer'
                        : mode === 'send'
                          ? COMPOSER_SEND_READY_CLASS
                          : COMPOSER_SEND_IDLE_CLASS
                }`}
              >
                {/* Send arrow */}
                <span {...glyph('arrow', ['idle', 'send'])}>
                  {COMPOSER_SEND_ARROW}
                </span>
                {/* Stop square */}
                <span {...glyph('stop', ['stop'])}>
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="currentColor">
                    <rect x="4" y="4" width="16" height="16" rx="2" />
                  </svg>
                </span>
                {/* Queue: a list with a play mark, "this waits in line behind the running turn" (a clock is Send later's) */}
                <span {...glyph('queue', ['queue'])}>
                  <Queue size={24} />
                </span>
                {/* Interrupt: the send plane with a cross badge, "cancel, then send" */}
                <span {...glyph('interrupt', ['interrupt'])}>
                  <InterruptGlyph />
                </span>
              </button>
              {/* Schedule: the segment beside Send. A popover from it on a pointer device, the sheet on
                  touch; the same Send later glyph on both (touch also has the long press on Send and the + menu). */}
              {onSchedule && (touch ? (
                <button
                  type="button"
                  data-testid="schedule-clock"
                  aria-label="Schedule message…"
                  title={scheduleTitle}
                  aria-haspopup="dialog"
                  aria-expanded={scheduleShell === 'sheet' && !!scheduleSurfaces}
                  disabled={!canSchedule}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => openSchedule('sheet')}
                  className={segmentClass}
                >
                  <SendLaterGlyph />
                </button>
              ) : (
                <Popover open={scheduleShell === 'popover' && !!scheduleSurfaces} onOpenChange={(next) => (next ? openSchedule('popover') : closeSchedule())}>
                  <PopoverTrigger asChild>
                    <button
                      type="button"
                      ref={chevronRef}
                      data-testid="schedule-chevron"
                      aria-label="Schedule message…"
                      title={scheduleTitle}
                      disabled={!canSchedule}
                      onPointerDown={(e) => e.stopPropagation()}
                      onPointerEnter={preloadScheduleSurfacesQuietly}
                      onFocus={preloadScheduleSurfacesQuietly}
                      className={segmentClass}
                    >
                      <SendLaterGlyph size={18} />
                    </button>
                  </PopoverTrigger>
                  <PopoverContent
                    side="top"
                    align="end"
                    aria-label="Schedule message"
                    data-testid="schedule-popover"
                    // Portalled, but a React child of the card: its press-to-focus must not take the focus the time field holds.
                    onClick={(e) => e.stopPropagation()}
                    onPointerDown={(e) => e.stopPropagation()}
                    className="max-h-[min(640px,calc(100dvh-96px))] w-[328px] max-w-[calc(100vw-16px)] overflow-y-auto p-3"
                  >
                    {scheduleSurfaces && <scheduleSurfaces.SchedulePopoverBody error={scheduleError} onPick={(at) => void scheduleText(at)} onClose={closeSchedule} />}
                  </PopoverContent>
                </Popover>
              ))}
              </span>
            )
          })()}
        </div>
      </ComposerCard>
      </div>{/* /centered measure wrapper */}
    </div>
  )
}
