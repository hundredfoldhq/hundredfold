import type { ArchiveDoneSessionsResult } from "@/lib/archive-done-api"

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`

/** What there is to do: archive now, plus what is busy and waits. Zero is the disabled state. */
export function archiveDoneWork(counts: ArchiveDoneSessionsResult): number {
  return counts.sessions + counts.deferred
}

/** The deferred sentence, or nothing when none is busy. */
function deferredSentence(deferred: number): string {
  if (deferred === 0) return ""
  return ` ${plural(deferred, "running session", "running sessions")} will be archived when ${deferred === 1 ? "it finishes" : "they finish"}.`
}

/** The confirm dialog's question, from the dry run's counts. */
export function archiveDoneQuestion(counts: ArchiveDoneSessionsResult): string {
  const todos = plural(counts.todos, "done Todo", "done Todos")
  const head = counts.sessions > 0
    ? `Archive ${plural(counts.sessions, "session", "sessions")} from ${todos}? They stay searchable and can be unarchived.`
    : `Nothing to archive right now in ${todos}.`
  return `${head}${deferredSentence(counts.deferred)}`
}

/** What the notice says once the real call is done. */
export function archiveDoneNotice(counts: ArchiveDoneSessionsResult): string {
  const head = `Archived ${plural(counts.sessions, "session", "sessions")} from ${plural(counts.todos, "done Todo", "done Todos")}.`
  return `${head}${deferredSentence(counts.deferred)}`
}
