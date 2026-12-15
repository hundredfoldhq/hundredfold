import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { getRun, listRuns, previewUndoRun, startRun, type LastRunWire } from "@/lib/calendar-api"
import { TODO_QUERY_FRESHNESS } from "@/lib/query-keys"
import { CALENDAR_KEY, useCalendarWrite } from "../use-calendar"
import { ALREADY_RUNNING, startedText } from "./run-text"

/* A calendar's runs. Every read sits under the calendar's own key, so the gateway's word that a run started, closed or
 * was undone reads them again; nothing here polls. */

/** The most the gateway gives: some days of hourly checks, so that an applied run behind them is still listed. */
const HISTORY = 200

export function useRuns(owner: string | undefined) {
  return useQuery({
    queryKey: [...CALENDAR_KEY, owner ?? null, "runs"],
    queryFn: () => listRuns(owner, HISTORY).then(({ runs }) => runs),
    ...TODO_QUERY_FRESHNESS,
  })
}

export function useRun(owner: string | undefined, id: string | undefined) {
  return useQuery({
    queryKey: [...CALENDAR_KEY, owner ?? null, "run", id],
    queryFn: () => getRun(id!),
    ...TODO_QUERY_FRESHNESS,
    enabled: id !== undefined,
  })
}

export function useUndoPreview(owner: string | undefined, id: string, enabled: boolean) {
  return useQuery({
    queryKey: [...CALENDAR_KEY, owner ?? null, "undo", id],
    queryFn: () => previewUndoRun(id),
    // What somebody is about to agree to is asked for each time, never taken from the last time.
    staleTime: 0,
    gcTime: 0,
    enabled,
    // A refusal is an answer (it is not the last run any more), not a fault to try again.
    retry: false,
  })
}

interface Answer { text: string; about: string; follows: boolean }

/** What an answer was given about: whose calendar, and where its scheduler stood. */
const standing = (owner: string | undefined, lastRun: LastRunWire | null): string =>
  [owner, lastRun?.id, lastRun?.status].join(" ")

/** An answer holds until the scheduler moves on; one that promised a run after this one, until this one ends. */
function holds(answer: Answer, now: string, running: boolean): boolean {
  return answer.about === now || (answer.follows && running)
}

/** Start a run, or say why none started. */
export function useRunNow(owner: string | undefined, lastRun: LastRunWire | null) {
  const write = useCalendarWrite()
  const [answer, setAnswer] = useState<Answer | null>(null)
  const about = standing(owner, lastRun)
  const running = lastRun?.status === "running"
  const start = async () => {
    const result = await startRun(owner)
    const text = startedText(result)
    if (text) setAnswer({ text, about, follows: "followUp" in result })
  }
  const press = () => {
    setAnswer(running ? { text: ALREADY_RUNNING, about, follows: false } : null)
    // Asked while one is going, the gateway would owe the calendar another: nothing is queued that was not asked for.
    if (!running) write.run(start)
  }
  const said = answer && holds(answer, about, running) ? answer.text : null
  return { press, pending: write.pending, message: write.error ?? said }
}
