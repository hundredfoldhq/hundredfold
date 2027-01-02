// What is said of a job or hook kept from the operator's notes, in one place so that every screen says the same.
import type { JobOrHook } from "./api"

export const TITLE = "Jobs and hooks that can’t use your notes"
export const KEPT = "Its agents can’t use your notes."
export const KIND_NAMES: Record<JobOrHook["kind"], string> = { cron: "Cron job", board_hook: "Hook", calendar_hook: "Calendar hook" }

const all = (names: string[]): string => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names.at(-1)}`)

export const whoWrote = ({ writers, prompt }: JobOrHook): string => {
  const what = prompt ? "its prompt" : "it"
  return writers.length > 0 ? `${all(writers)} wrote ${what}.` : `Nobody is recorded as having written ${what}.`
}

/** Why a Todo's agents are kept out. */
export const todoWhy = (state: "somebody_else" | "unrecorded"): string =>
  state === "somebody_else" ? "Somebody else wrote on it, or described its project." : "Nobody is recorded as having written some of it."

/** "2 jobs and hooks can’t use your notes." */
export function countLine(items: readonly JobOrHook[]): string {
  if (items.length > 1) return `${items.length} jobs and hooks can’t use your notes.`
  return `1 ${items[0]?.kind === "cron" ? "job" : "hook"} can’t use your notes.`
}
