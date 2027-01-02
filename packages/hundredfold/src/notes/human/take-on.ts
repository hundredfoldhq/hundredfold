/**
 * Taking on (specs/025-notes-canvas, FR-031): the operator makes the words of a job, a hook or a Todo their own, so that the
 * agents working from them may reach the operator's notes. It is a grant, so it covers only the words that were shown, told
 * by their fingerprint, and `take-on-routes.ts` gives it to the operator's app alone. Whether somebody's writing keeps an
 * agent from the notes is `access.ts`'s to say, and is asked of it here.
 */
import type { Database as DatabaseType } from "better-sqlite3"
import { getUserById } from "../../accounts/users.js"
import { onlyPersonBehind } from "../../calendar/privacy/personal-employees.js"
import { BEHIND_UNRECORDED } from "../../calendar/privacy/session-people.js"
import type { CronJob } from "../../shared/types.js"
import { memberIdOf } from "../../work-items/member-identity.js"
import { OPERATOR_ASSIGNEE } from "../../work-items/operator-assignee.js"
import { projectIdOfTodo } from "../../work-items/project-membership.js"
import { writersBlock } from "./access.js"
import {
  commentWriters, cronText, fingerprintOf, runningHooks, takeText, writersOfText, type TextKind, type TextParts, type TextRef,
  type TextWriter,
} from "./authors.js"
import { peopleBehindTodo } from "./chat-people.js"

/* ── Jobs and hooks ─────────────────────────────────────────────────────────── */

export type JobOrHookKind = "cron" | "board_hook" | "calendar_hook"

/** Where the gateway's jobs and hooks are, as it would run them now. */
export interface Source {
  jobs: readonly CronJob[]
  /** The config's `hooks` block. */
  hooks: unknown
}

interface Words { kinds: TextKind[]; ref: string; name: string; prompt: string | null; text: TextParts }

/** Every job and hook that starts an agent, whether or not it has a prompt of its own. */
function wordsOf({ jobs, hooks }: Source): Words[] {
  const ofJobs = jobs.filter((job) => !job.action)
    .map((job) => ({ kinds: ["cron" as const], ref: job.id, name: job.name, prompt: job.prompt || null, text: cronText(job) }))
  return [...ofJobs, ...runningHooks(hooks).map((hook) => ({ ...hook, ref: hook.name }))]
}

export interface JobOrHook {
  kind: JobOrHookKind
  ref: string
  name: string
  /** `null` where it has none of its own, and its agent starts on the standard opening line. */
  prompt: string | null
  fingerprint: string
  /** Whether its agents are kept from the operator's notes today by who wrote it. */
  stops: boolean
  /** Somebody who wrote it was not recorded. */
  unrecorded: boolean
  /** Who else than the operator is known to have written it. */
  writers: string[]
}

const current = (writers: readonly TextWriter[]): string[] => writers.filter((writer) => writer.until === null).map((writer) => writer.person)

const nameOf = (db: DatabaseType, person: string): string => {
  const id = memberIdOf(person)
  return (id === undefined ? undefined : getUserById(db, id)?.displayName) ?? "A removed account"
}

function shown(db: DatabaseType, { kinds, ref, name, prompt, text }: Words): JobOrHook {
  const people = [...new Set(kinds.flatMap((kind) => current(writersOfText(db, { kind, ref }, text))))]
  const others = people.filter((one) => one !== BEHIND_UNRECORDED && !onlyPersonBehind(db, [one], OPERATOR_ASSIGNEE))
  return {
    kind: kinds[0] as JobOrHookKind, ref, name, prompt, fingerprint: fingerprintOf(text),
    stops: writersBlock(db, people, OPERATOR_ASSIGNEE) !== undefined,
    unrecorded: people.includes(BEHIND_UNRECORDED),
    writers: others.map((one) => nameOf(db, one)),
  }
}

/** Whether anybody but the operator, known or not, is counted for it. */
const toTake = (item: JobOrHook): boolean => item.unrecorded || item.writers.length > 0

/** The jobs and hooks whose author is unrecorded or somebody else. */
export function jobsAndHooksToTake(db: DatabaseType, source: Source): JobOrHook[] {
  return wordsOf(source).map((words) => shown(db, words)).filter(toTake)
}

export type TakenJobOrHook = { done: true } | { changed: JobOrHook } | { unknown: true }

/** Take one on as `person`, for the words with this fingerprint and no others. A hook's two kinds are one text. */
export function takeJobOrHook(
  db: DatabaseType, source: Source, asked: { kind: JobOrHookKind; ref: string; fingerprint: unknown }, person: string,
): TakenJobOrHook {
  return db.transaction((): TakenJobOrHook => {
    const words = wordsOf(source).find((one) => one.ref === asked.ref && one.kinds.includes(asked.kind))
    if (!words) return { unknown: true }
    const item = shown(db, words)
    if (asked.fingerprint !== item.fingerprint) return { changed: item }
    if (toTake(item)) for (const kind of words.kinds) takeText(db, { kind, ref: words.ref }, words.text, person)
    return { done: true }
  })()
}

/* ── A Todo ─────────────────────────────────────────────────────────────────── */

export interface TodoWords {
  kind: "todo" | "comment" | "project"
  /** The title of a Todo, or the name of its project. */
  name?: string
  text: string
}

interface TodoText extends TodoWords { ref: TextRef; parts: TextParts; writers: TextWriter[] }

interface CommentRow { id: string; body: string; editedAt: string | null; deletedAt: null }

const textOf = (db: DatabaseType, ref: TextRef, parts: TextParts) => ({ ref, parts, writers: writersOfText(db, ref, parts) })

function projectText(db: DatabaseType, todoId: string): TodoText[] {
  const id = projectIdOfTodo(db, todoId)
  const project = id && db.prepare("SELECT name, description FROM projects WHERE id = ?").get(id) as { name: string; description: string | null } | undefined
  if (!id || !project) return []
  return [{ kind: "project", name: project.name, text: project.description ?? "", ...textOf(db, { kind: "project", ref: id }, [project.name, project.description]) }]
}

/** What is there now of the words a Todo's agents work from: its title and body, its comments, and its project's. */
function todoTexts(db: DatabaseType, todoId: string, todo: { title: string; body: string | null }): TodoText[] {
  const comments = db.prepare(`SELECT id, body, edited_at AS editedAt, deleted_at AS deletedAt FROM work_item_comments
    WHERE work_item_id = ? AND deleted_at IS NULL ORDER BY created_at, id`).all(todoId) as CommentRow[]
  return [
    { kind: "todo", name: todo.title, text: todo.body ?? "", ...textOf(db, { kind: "todo", ref: todoId }, [todo.title, todo.body]) },
    ...comments.map((comment): TodoText => ({
      kind: "comment", text: comment.body, ref: { kind: "comment", ref: comment.id }, parts: [comment.body], writers: commentWriters(db, comment),
    })),
    ...projectText(db, todoId),
  ]
}

export type TodoState =
  | { state: "clear" | "somebody_else" }
  /** What taking it on would cover, and the fingerprint to send back. */
  | { state: "unrecorded"; texts: TodoWords[]; fingerprint: string }

interface JudgedTodo { shown: TodoState; covered: TodoText[] }

const coveredFingerprint = (covered: readonly TodoText[]): string =>
  fingerprintOf(covered.map((one) => `${one.ref.kind} ${one.ref.ref} ${fingerprintOf(one.parts)}`))

function judgeTodo(db: DatabaseType, todoId: string): JudgedTodo | undefined {
  const todo = db.prepare("SELECT title, body FROM work_items WHERE id = ?").get(todoId) as { title: string; body: string | null } | undefined
  if (!todo) return undefined
  const covered = todoTexts(db, todoId, todo).filter((one) => current(one.writers).includes(BEHIND_UNRECORDED))
  const why = writersBlock(db, peopleBehindTodo(db, todoId, null), OPERATOR_ASSIGNEE)
  if (why !== "not_recorded") return { shown: { state: why ?? "clear" }, covered }
  const texts = covered.map(({ kind, name, text }) => ({ kind, ...(name === undefined ? {} : { name }), text }))
  return { shown: { state: "unrecorded", texts, fingerprint: coveredFingerprint(covered) }, covered }
}

/** For the Todo's page: whether who wrote on it keeps its agents from the operator's notes, and why. */
export const todoState = (db: DatabaseType, todoId: string): TodoState | undefined => judgeTodo(db, todoId)?.shown

export type TakenTodo = { done: true } | { changed: TodoState } | { unknown: true }

/**
 * Take on whoever was not recorded for a Todo, for the words with this fingerprint and no others. Never where somebody else
 * is known to have written on it or described its project.
 */
export function takeTodo(db: DatabaseType, todoId: string, fingerprint: unknown, person: string): TakenTodo {
  return db.transaction((): TakenTodo => {
    const judged = judgeTodo(db, todoId)
    if (!judged) return { unknown: true }
    const { shown: now, covered } = judged
    if (now.state === "clear" && covered.length === 0) return { done: true }
    if (now.state === "somebody_else" || covered.length === 0 || fingerprint !== coveredFingerprint(covered)) return { changed: now }
    for (const one of covered) takeText(db, one.ref, one.parts, person)
    return { done: true }
  })()
}
