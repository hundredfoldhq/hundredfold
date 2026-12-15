import { useEffect, useRef, useState } from "react"
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { ApiError } from "@/lib/api"
import {
  ConfigProblemsError, getCalendarConfig, patchCalendarConfig, putCalendarConfig,
  type CalendarConfigWire, type ConfigIssueWire, type PlanChange, type PlanSettings,
} from "@/lib/calendar-config-api"
import { TODO_QUERY_FRESHNESS } from "@/lib/query-keys"
import { CALENDAR_KEY, refreshCalendar } from "@/routes/calendar/use-calendar"
import type { ConfigSaveState } from "../../use-config-commit"

/* The form and the file editor are two ways into one file, so one place holds what was read, what is being written
 * and what stands in the way. A write names the version it was made from; a newer one is shown, never written over. */

const CONFIG_KEY = [...CALENDAR_KEY, null, "config"] as const
/** One file, one line of writes: each starts from the version the one before it left. */
const WRITE_SCOPE = { id: "calendar-config" }
const SAVED_SHOWS_MS = 2_500

/** The text being typed, and the file it was started from. */
export interface Draft { text: string; base: { text: string; version: string } }

/** Changes made in the form that are not in the file. The form waits until the person says what to do with them. */
export interface Unsaved {
  set: PlanChange
  /** Why, or null when the file had changed. */
  reason: string | null
  /** The file as it was when they were made. */
  before: string
}

/** Form changes made one after another. Each is written on the version the one before it left, never on one read since. */
interface Line { waiting: number; version: string; text: string; stopped: { cause: unknown } | null }

const isStale = (cause: unknown): boolean => cause instanceof ApiError && cause.code === "version_conflict"
const messageOf = (cause: unknown): string => (cause instanceof Error && cause.message ? cause.message : "Couldn't save that change")

/** What outlives the page: leaving this section and coming back loses nothing that was not saved. */
function useKept<T>(name: string) {
  const qc = useQueryClient()
  const key = ["calendar-config-unsaved", name]
  const { data } = useQuery<T | null>({ queryKey: key, queryFn: skipToken, initialData: null, staleTime: Infinity, gcTime: Infinity })
  const set = (next: (now: T | null) => T | null) => { qc.setQueryData<T | null>(key, (now) => next(now ?? null)) }
  return [data ?? null, set] as const
}

/** One change after another, as the single change they come to. */
export function mergeChanges(first: PlanChange | undefined, next: PlanChange): PlanChange {
  return {
    ...first,
    ...next,
    ...(first?.warnMarginDays && { warnMarginDays: { ...first.warnMarginDays, ...next.warnMarginDays } }),
    ...(first?.runs && { runs: { ...first.runs, ...next.runs } }),
    ...(first?.notify && { notify: { ...first.notify, ...next.notify } }),
  }
}

/** The settings with a change laid over them, so a control shows what was chosen while it is written. */
export function withChange(settings: PlanSettings, change: PlanChange | undefined): PlanSettings {
  if (!change) return settings
  return {
    ...settings,
    ...change,
    warnMarginDays: { ...settings.warnMarginDays, ...change.warnMarginDays },
    runs: { ...settings.runs, ...change.runs },
    notify: { ...settings.notify, ...change.notify },
  }
}

/** Whether the last write went through, for the floating status; "Saved" takes itself away. */
function useSaveState() {
  const [state, setState] = useState<ConfigSaveState>({ phase: "idle" })
  useEffect(() => {
    if (state.phase !== "saved") return
    const timer = setTimeout(() => setState({ phase: "idle" }), SAVED_SHOWS_MS)
    return () => clearTimeout(timer)
  }, [state])
  return [state, setState] as const
}

async function writeInLine({ set, at }: { set: PlanChange; at: Line }): Promise<void> {
  // What was chosen after a change that failed was chosen without knowing that, so it waits with it.
  if (at.stopped) throw at.stopped.cause
  try {
    at.version = (await patchCalendarConfig(set, at.version)).version
  } catch (cause) {
    at.stopped = { cause }
    throw cause
  }
}

function useFormWrite(setState: (state: ConfigSaveState) => void) {
  const qc = useQueryClient()
  const [unsaved, setUnsaved] = useKept<Unsaved>("form")
  const [pending, setPending] = useState<PlanChange>()
  const line = useRef<Line>({ waiting: 0, version: "", text: "", stopped: null })
  const mutation = useMutation({
    scope: WRITE_SCOPE,
    mutationFn: writeInLine,
    onSuccess: () => setState({ phase: "saved" }),
    onError: (cause, { set, at }) => {
      setUnsaved((now) => ({ set: mergeChanges(now?.set, set), reason: isStale(cause) ? null : messageOf(cause), before: at.text }))
      setState({ phase: "failed", message: "Not saved. The top of these settings says why" })
    },
    onSettled: async (_reply, _cause, { at }) => {
      await refreshCalendar(qc)
      const read = qc.getQueryData<CalendarConfigWire>(CONFIG_KEY)
      if (read?.version === at.version) at.text = read.text
      at.waiting -= 1
      if (at.waiting === 0) setPending(undefined)
    },
  })
  const change = (set: PlanChange) => {
    const read = qc.getQueryData<CalendarConfigWire>(CONFIG_KEY)!
    if (line.current.waiting === 0) line.current = { waiting: 0, version: read.version, text: read.text, stopped: null }
    line.current.waiting += 1
    setPending((now) => mergeChanges(now, set))
    setState({ phase: "saving" })
    mutation.mutate({ set, at: line.current })
  }
  const answer = (then?: (set: PlanChange) => void) => {
    const set = unsaved?.set
    setUnsaved(() => null)
    setState({ phase: "idle" })
    if (set) then?.(set)
  }
  return {
    change,
    /** Everything chosen and not yet written, for the controls to show. */
    pending: unsaved ? undefined : pending,
    unsaved,
    /** The file is still being read again after a failed write, so there is nothing to answer yet. */
    settling: pending !== undefined,
    leaveUnsaved: () => answer(),
    saveUnsaved: () => answer(change),
  }
}

function useDraftWrite(data: CalendarConfigWire | undefined, setState: (state: ConfigSaveState) => void) {
  const qc = useQueryClient()
  const [draft, setDraft] = useKept<Draft>("draft")
  const [refused, setRefused] = useState<ConfigIssueWire[]>([])
  const dirty = draft !== null && draft.text !== draft.base.text
  const mutation = useMutation({
    scope: WRITE_SCOPE,
    mutationFn: ({ text, version }: { text: string; version: string }) => putCalendarConfig(text, version),
    onMutate: () => {
      setRefused([])
      setState({ phase: "saving" })
    },
    onSuccess: ({ version }, { text }) => {
      qc.setQueryData<CalendarConfigWire>(CONFIG_KEY, (now) => now && { ...now, text, version, problems: [], issues: [] })
      // What was typed while it was being written is the next draft, on the file as it now is.
      setDraft((now) => (now && now.text !== text ? { text: now.text, base: { text, version } } : null))
      setState({ phase: "saved" })
    },
    onError: (cause) => {
      if (cause instanceof ConfigProblemsError) setRefused(cause.issues)
      // Both of these are told beside the text, where a floating message would cover the buttons.
      const toldThere = cause instanceof ConfigProblemsError || isStale(cause)
      setState(toldThere ? { phase: "idle" } : { phase: "failed", message: `Not saved: ${messageOf(cause)}` })
    },
    onSettled: () => refreshCalendar(qc),
  })
  return {
    draft, dirty, refused, saving: mutation.isPending,
    /** The file was changed elsewhere after this draft was started. A save's own write is news before its reply is. */
    outdated: dirty && !mutation.isPending && data !== undefined && data.version !== draft.base.version,
    edit: (text: string) => {
      setRefused([])
      setDraft((now) => ({ text, base: now && now.text !== now.base.text ? now.base : { text: data!.text, version: data!.version } }))
    },
    discard: () => {
      setRefused([])
      setDraft(() => null)
      setState({ phase: "idle" })
    },
    /** Save over the file as `version` has it, which the person has been shown. */
    save: (version: string) => { if (draft) mutation.mutate({ text: draft.text, version }) },
  }
}

export function usePlanConfig() {
  const query = useQuery({ queryKey: CONFIG_KEY, queryFn: getCalendarConfig, ...TODO_QUERY_FRESHNESS })
  const [saveState, setSaveState] = useSaveState()
  const form = useFormWrite(setSaveState)
  const editor = useDraftWrite(query.data, setSaveState)
  return { query, saveState, form, editor }
}

export type PlanForm = ReturnType<typeof useFormWrite>
export type PlanEditor = ReturnType<typeof useDraftWrite>
