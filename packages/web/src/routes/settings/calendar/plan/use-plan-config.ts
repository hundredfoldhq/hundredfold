import { useEffect, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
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

/** A setting that was not saved because the file had changed. */
export interface StaleChange { set: PlanChange; before: string }

class StaleChangeError extends Error {
  constructor(readonly before: string) { super("The config file changed since it was read") }
}

const isStale = (cause: unknown): boolean => cause instanceof ApiError && cause.code === "version_conflict"
const messageOf = (cause: unknown): string => (cause instanceof Error && cause.message ? cause.message : "Couldn't save that change")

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

function useFormWrite(setState: (state: ConfigSaveState) => void) {
  const qc = useQueryClient()
  const [stale, setStale] = useState<StaleChange | null>(null)
  const mutation = useMutation({
    scope: WRITE_SCOPE,
    mutationFn: async (set: PlanChange) => {
      const read = qc.getQueryData<CalendarConfigWire>(CONFIG_KEY)!
      try {
        return await patchCalendarConfig(set, read.version)
      } catch (cause) {
        throw isStale(cause) ? new StaleChangeError(read.text) : cause
      }
    },
    onMutate: () => {
      setStale(null)
      setState({ phase: "saving" })
    },
    onSuccess: () => setState({ phase: "saved" }),
    onError: (cause, set) => {
      if (cause instanceof StaleChangeError) setStale({ set, before: cause.before })
      setState({ phase: "failed", message: cause instanceof StaleChangeError ? "Not saved: the config file changed. The top of these settings says how" : `Not saved: ${messageOf(cause)}` })
    },
    onSettled: () => refreshCalendar(qc),
  })
  return {
    change: (set: PlanChange) => mutation.mutate(set),
    pending: mutation.isPending ? mutation.variables : undefined,
    stale,
    dropStale: () => {
      setStale(null)
      setState({ phase: "idle" })
    },
  }
}

function useDraftWrite(data: CalendarConfigWire | undefined, setState: (state: ConfigSaveState) => void) {
  const qc = useQueryClient()
  const [draft, setDraft] = useState<Draft | null>(null)
  const [refused, setRefused] = useState<ConfigIssueWire[]>([])
  const dirty = draft !== null && draft.text !== draft.base.text
  const mutation = useMutation({
    scope: WRITE_SCOPE,
    mutationFn: ({ text, version }: { text: string; version: string }) => putCalendarConfig(text, version),
    onMutate: () => {
      setRefused([])
      setState({ phase: "saving" })
    },
    onSuccess: () => {
      setDraft(null)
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
    /** The file was changed elsewhere after this draft was started. */
    outdated: dirty && data !== undefined && data.version !== draft.base.version,
    edit: (text: string) => {
      setRefused([])
      setDraft((now) => ({ text, base: now && now.text !== now.base.text ? now.base : { text: data!.text, version: data!.version } }))
    },
    discard: () => {
      setRefused([])
      setDraft(null)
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
