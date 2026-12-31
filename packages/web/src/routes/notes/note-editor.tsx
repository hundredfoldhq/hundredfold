import { Button } from "@/components/ui/button"
import { useCallback, useEffect, useRef, useState } from "react"
import { Check, ChevronLeft, PanelLeft, PenLine } from "@/components/ui/icon"
import { ApiError, api } from "@/lib/api"
import { MarkdownView } from "@/components/markdown-view"
import { cn } from "@/lib/utils"
import type { NoteDocument } from "./types"
import {
  clearNoteDraft,
  insertTranscript,
  loadNoteDraft,
  persistNoteDraft,
} from "./note-content"
import { afterSaves, isSaving, sameText, sendNoteSave, type NoteText } from "./note-saves"
import { NoteMic } from "./note-mic"
import { Banner } from "@/components/ui/banner"

type SavePhase = "saved" | "unsaved" | "saving" | "conflict" | "error"

export function formatEditedAt(value: string): string {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return "Edited recently"
  return `Edited ${date.toLocaleDateString([], { month: "short", day: "numeric" })} at ${date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
}

function saveLabel(phase: SavePhase): string {
  if (phase === "saving") return "Saving…"
  if (phase === "unsaved") return "Not saved"
  if (phase === "conflict") return "Changed elsewhere"
  if (phase === "error") return "Save paused"
  return "Saved"
}

function useRevisionSafeNote(note: NoteDocument, onSaved?: (note: NoteDocument) => void) {
  const [draft, setDraft] = useState<NoteText>({ title: note.title, body: note.body })
  const [phase, setPhase] = useState<SavePhase>("saved")
  const [message, setMessage] = useState<string | null>(null)
  const latestRef = useRef(draft)
  const pathRef = useRef(note.path)
  const revisionRef = useRef(note.revision)
  const editSequenceRef = useRef(0)
  const acknowledgedSequenceRef = useRef(0)
  const savingRef = useRef(false)
  const conflictRef = useRef(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const flush = useCallback(async () => {
    if (savingRef.current || conflictRef.current) return
    if (acknowledgedSequenceRef.current >= editSequenceRef.current) return
    savingRef.current = true

    try {
      // It carries on after the editor is gone: what was typed is saved whether or not the note is still shown.
      while (!conflictRef.current && acknowledgedSequenceRef.current < editSequenceRef.current) {
        const path = pathRef.current
        const sequence = editSequenceRef.current
        setPhase("saving")
        setMessage(null)

        try {
          const saved = await sendNoteSave(path, revisionRef.current, latestRef.current)
          onSaved?.(saved)
          if (pathRef.current !== path) return
          revisionRef.current = saved.revision
          acknowledgedSequenceRef.current = sequence
          if (editSequenceRef.current === sequence) setPhase("saved")
        } catch (error) {
          if (pathRef.current !== path) return
          if (error instanceof ApiError && error.status === 409) {
            conflictRef.current = true
            setPhase("conflict")
            setMessage("This note changed somewhere else. Your local draft is protected.")
          } else {
            setPhase("error")
            setMessage("The draft is safe on this device. Editing again will retry the save.")
          }
          return
        }
      }
    } finally {
      savingRef.current = false
    }
  }, [onSaved])

  const schedule = useCallback(() => {
    if (timerRef.current) clearTimeout(timerRef.current)
    timerRef.current = setTimeout(() => { void flush() }, 500)
  }, [flush])

  useEffect(() => {
    const stored = loadNoteDraft(note.path)
    const next = stored
      ? { title: stored.title, body: stored.body }
      : { title: note.title, body: note.body }
    pathRef.current = note.path
    revisionRef.current = stored?.baseRevision ?? note.revision
    latestRef.current = next
    editSequenceRef.current = stored ? 1 : 0
    acknowledgedSequenceRef.current = 0
    conflictRef.current = false
    setDraft(next)
    setMessage(null)
    setPhase(stored ? "unsaved" : "saved")
    /** Carries on from a save this note's last editor made. */
    const adopt = (landed: NoteText & { revision: string }) => {
      // Nothing typed or restored here, so what was saved is what to show. A draft would have carried it, had one been kept.
      if (editSequenceRef.current === 0) {
        latestRef.current = { title: landed.title, body: landed.body }
        setDraft(latestRef.current)
      }
      const same = sameText(landed, latestRef.current)
      // Words typed over the older text, with no draft behind them, do not follow from it: the old revision has the save refused.
      if (!same && !stored) return
      revisionRef.current = landed.revision
      if (same) {
        acknowledgedSequenceRef.current = editSequenceRef.current
        setPhase("saved")
      }
    }
    // A save the last editor of this note left on its way counts as this one's.
    const takeOver = () => {
      savingRef.current = true
      void afterSaves(note.path).then((landed) => {
        if (landed) adopt(landed)
        // Another editor of this note, left in the meantime, may have sent its words first.
        if (isSaving(note.path)) return takeOver()
        savingRef.current = false
        void flush()
      })
    }
    if (isSaving(note.path)) takeOver()
    else if (stored) schedule()

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current)
      timerRef.current = null
      // Another tab came to the front, or this one was closed, before the typing was sent.
      void flush()
    }
    // A changed revision for the same open path is an external cache refresh;
    // it must never replace an active local draft. Reinitialize only on identity.
  }, [note.path])

  useEffect(() => {
    if (note.path !== pathRef.current || note.revision === revisionRef.current) return
    const hasProtectedDraft = (
      savingRef.current
      || conflictRef.current
      || acknowledgedSequenceRef.current < editSequenceRef.current
    )
    if (hasProtectedDraft) return

    const next = { title: note.title, body: note.body }
    revisionRef.current = note.revision
    latestRef.current = next
    setDraft(next)
    setMessage(null)
    setPhase("saved")
  }, [note.body, note.path, note.revision, note.title])

  const change = useCallback((next: NoteText) => {
    latestRef.current = next
    editSequenceRef.current += 1
    setDraft(next)
    persistNoteDraft(pathRef.current, {
      ...next,
      baseRevision: revisionRef.current,
      updatedAt: Date.now(),
    })
    if (!conflictRef.current) {
      setPhase("unsaved")
      setMessage(null)
      schedule()
    }
  }, [schedule])

  const reload = useCallback(async () => {
    setPhase("saving")
    const { note: remote } = await api.readNote(pathRef.current)
    const next = { title: remote.title, body: remote.body }
    revisionRef.current = remote.revision
    latestRef.current = next
    editSequenceRef.current = 0
    acknowledgedSequenceRef.current = 0
    conflictRef.current = false
    clearNoteDraft(remote.path)
    setDraft(next)
    setMessage(null)
    setPhase("saved")
    onSaved?.(remote)
  }, [onSaved])

  const overwrite = useCallback(async () => {
    const path = pathRef.current
    const snapshot = latestRef.current
    const sequence = editSequenceRef.current
    setPhase("saving")
    setMessage(null)
    try {
      const { note: remote } = await api.readNote(path)
      if (pathRef.current !== path) return
      const saved = await sendNoteSave(path, remote.revision, snapshot)
      if (pathRef.current !== path) return
      revisionRef.current = saved.revision
      acknowledgedSequenceRef.current = sequence
      conflictRef.current = false
      onSaved?.(saved)
      if (editSequenceRef.current === sequence) {
        setPhase("saved")
      } else {
        setPhase("unsaved")
        schedule()
      }
    } catch {
      conflictRef.current = true
      setPhase("conflict")
      setMessage("The remote note changed again. Your local draft is still protected.")
    }
  }, [onSaved, schedule])

  return { draft, phase, message, change, reload, overwrite }
}

export function NoteEditor({
  note,
  isDark,
  onBack,
  backLabel = "Notes",
  onShowList,
  onSaved,
  onEdit,
}: {
  note: NoteDocument
  isDark: boolean
  onBack?: () => void
  backLabel?: string
  /** Opens the sidebar's note list, when it is not on screen. */
  onShowList?: () => void
  onSaved?: (note: NoteDocument) => void
  /** The reader changed something: typed, or dictated. */
  onEdit?: () => void
}) {
  const editor = useRevisionSafeNote(note, onSaved)
  const change = (next: NoteText) => {
    onEdit?.()
    editor.change(next)
  }
  const bodyRef = useRef<HTMLTextAreaElement>(null)
  // The body has two modes: rendered markdown at rest, and a plain textarea for
  // writing. A brand-new / empty note opens straight in writing mode. All save,
  // conflict, draft, and dictation behaviour is unchanged across both.
  const [editing, setEditing] = useState(() => editor.draft.body.trim() === "")

  const startEditing = useCallback((caret?: "end") => {
    setEditing(true)
    requestAnimationFrame(() => {
      const field = bodyRef.current
      if (!field) return
      field.focus()
      if (caret === "end") {
        const end = field.value.length
        field.setSelectionRange(end, end)
      }
    })
  }, [])

  const insertDictation = useCallback((text: string) => {
    setEditing(true)
    const field = bodyRef.current
    const start = field?.selectionStart ?? editor.draft.body.length
    const end = field?.selectionEnd ?? start
    const inserted = insertTranscript(editor.draft.body, text, start, end)
    change({ ...editor.draft, body: inserted.value })
    requestAnimationFrame(() => {
      const el = bodyRef.current
      el?.focus()
      el?.setSelectionRange(inserted.selection, inserted.selection)
    })
  }, [editor, onEdit])

  const hasBody = editor.draft.body.trim().length > 0

  return (
    // Laid out by the pane it is in, not by the window: beside the sidebar it can be far narrower than the window.
    <section className="@container/note relative flex h-full min-w-0 flex-col overflow-hidden bg-[var(--bg)]">
      <header className="absolute inset-x-2 top-1 z-10 flex min-h-12 items-center gap-2 @xl/note:inset-x-4 @xl/note:top-2">
        {onShowList && (
          <Button variant="ghost" size="icon" aria-label="Show the note list" onClick={onShowList} className="shrink-0 text-[var(--text-tertiary)]">
            <PanelLeft size={18} aria-hidden />
          </Button>
        )}
        {onBack && (
          <Button
            variant="ghost"
            aria-label={`Back to ${backLabel}`}
            onClick={onBack}
            className="-ml-1 shrink-0 gap-0.5 px-1 text-[length:var(--text-body)] text-[var(--accent)]"
          >
            <ChevronLeft size={24} aria-hidden />
            <span className="max-w-[38vw] truncate">{backLabel}</span>
          </Button>
        )}
        <span className="absolute left-1/2 -translate-x-1/2 tabular-nums text-[length:var(--text-caption1)] text-[var(--text-tertiary)] @xl/note:static @xl/note:ml-1 @xl/note:translate-x-0">
          {saveLabel(editor.phase)}
        </span>
        <div className="ml-auto flex shrink-0 items-center">
          {editing ? (
            <Button
              variant="ghost"
              onClick={() => { bodyRef.current?.blur(); setEditing(false) }}
              className="font-[var(--weight-semibold)] text-[var(--accent)]"
            >
              <Check size={17} aria-hidden />
              Done
            </Button>
          ) : (
            <Button variant="ghost" size="icon" aria-label="Edit note" onClick={() => startEditing("end")} className="text-[var(--text-tertiary)]">
              <PenLine size={18} aria-hidden />
            </Button>
          )}
        </div>
      </header>

      <div data-scrollable className="min-h-0 flex-1 overflow-y-auto px-5 pb-36 pt-16 @xl/note:px-14 @xl/note:pb-32 @xl/note:pt-20">
        <div className="mx-auto flex min-h-full w-full max-w-[720px] flex-col">
          <div className="tabular-nums text-center text-[length:var(--text-caption1)] text-[var(--text-tertiary)]">
            {formatEditedAt(note.updatedAt)}
          </div>
          <input
            aria-label="Note title"
            value={editor.draft.title}
            onChange={(event) => change({ ...editor.draft, title: event.target.value })}
            className="notes-title mt-5 w-full border-0 bg-transparent text-balance font-[var(--weight-bold)] leading-[var(--leading-tight)] tracking-[var(--tracking-tight)] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-quaternary)] @xl/note:mt-7"
            placeholder="Note title"
          />
          {editing ? (
            <textarea
              ref={bodyRef}
              aria-label="Note body"
              value={editor.draft.body}
              onChange={(event) => change({ ...editor.draft, body: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === "Escape") { event.currentTarget.blur(); setEditing(false) }
              }}
              className="mt-5 min-h-[55vh] w-full flex-1 resize-none border-0 bg-transparent text-pretty text-[length:var(--text-body)] leading-[1.62] text-[var(--text-primary)] outline-none placeholder:text-[var(--text-tertiary)]"
              placeholder="Start writing…"
            />
          ) : (
            <div
              role="button"
              tabIndex={0}
              aria-label="Edit note body"
              onClick={() => startEditing("end")}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") { event.preventDefault(); startEditing("end") }
              }}
              className={cn(
                "mt-5 min-h-[55vh] w-full flex-1 cursor-text",
                !hasBody && "text-[length:var(--text-body)] leading-[1.62] text-[var(--text-tertiary)]",
              )}
            >
              {hasBody
                ? <MarkdownView content={editor.draft.body} isDark={isDark} underPageTitle />
                : "Start writing…"}
            </div>
          )}
        </div>
      </div>

      {(editor.phase === "conflict" || editor.phase === "error") && (
        <Banner
          level={editor.phase === "conflict" ? "warning" : "error"}
          aria-label={editor.phase === "conflict" ? "Note changed elsewhere" : "Note save paused"}
          // It floats over the note, so its soft ground sits on an opaque one.
          className={cn(
            "absolute inset-x-4 top-14 z-20 mx-auto max-w-[680px] bg-overlay p-3 shadow-overlay @xl/note:top-16",
            editor.phase === "conflict" ? "bg-[linear-gradient(var(--warning-soft),var(--warning-soft))]" : "bg-[linear-gradient(var(--danger-soft),var(--danger-soft))]",
          )}
          action={editor.phase === "conflict" ? (
            <div className="flex shrink-0 gap-1">
              <Button variant="ghost" size="sm" aria-label="Reload remote note" onClick={() => { void editor.reload() }}>
                Reload
              </Button>
              <Button variant="secondary" size="sm" aria-label="Overwrite remote note" onClick={() => { void editor.overwrite() }}>
                Overwrite
              </Button>
            </div>
          ) : undefined}
        >
          {editor.message}
        </Banner>
      )}

      <NoteMic onTranscript={insertDictation} />
    </section>
  )
}
