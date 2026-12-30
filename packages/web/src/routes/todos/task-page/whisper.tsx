import { Link } from "react-router-dom"
import { Ban, ChevronRight, CornerDownRight, Flag, Folder, Link2, Paperclip, Pencil, Plus, RotateCw, Tags, UserRound } from "@/components/ui/icon"
import type { Employee, WorkItemEventWire } from "@/lib/api"
import { HIDDEN_END } from "@/lib/orders"
import { STATUS_LABEL } from "@/lib/todos"
import { displayNameOf, OPERATOR_ASSIGNEE, type Viewer } from "../util"
import { EmployeeForMemberChip, EventActor, MemberChip, useViewer } from "../attribution"
import { activityActorWord, describeCreation } from "./activity-words"
import { AppName } from "./app-name"
import { FeedLine } from "./feed-line"
import { SessionRef } from "./session-ref"

/* One audit event read back as a sentence: who did it, and what it was. A field
 * change reads old → new wherever the event carries both values (status, sprint);
 * an edit the gateway records by field name only says which fields. The history
 * that orders and folds these lines is in activity-feed.ts and history.tsx. */

interface Whisper {
  Icon: typeof Pencil
  text: string
  tinted?: boolean
  /** A Todo the sentence names, which is drawn as the way to it. */
  todo?: string
}

/** A kind's sentence: fixed when it never varies, a reader of the event's
 *  detail when it does. A table rather than a switch keeps every kind to one
 *  readable mapping instead of one branch. */
type WhisperRule = Whisper | ((detail: Record<string, unknown>, event: WorkItemEventWire) => Whisper)

/** History keeps the two retired statuses: events written before the boot
 *  migration moved `assigned` and `escalated` Todos still name them. */
const RETIRED_STATUS_LABEL: Record<string, string> = { assigned: "Assigned", escalated: "Escalated" }
const statusLabel = (status: string): string => STATUS_LABEL[status as keyof typeof STATUS_LABEL] ?? RETIRED_STATUS_LABEL[status] ?? status

const ESCALATED_TEXT: Record<string, string> = {
  "max-rounds-exhausted": "escalated it — review rounds exhausted",
  block_loop_detected: "escalated it — blocked again for the same reason",
}

/** The move the calendar made because an earlier Todo was skipped: its id, or null for one the reader may not open. */
function skippedWhisper(earlier: unknown): Whisper {
  const todo = typeof earlier === "string" ? earlier : undefined
  return { Icon: Ban, text: `skipped it because ${todo ?? HIDDEN_END} was skipped`, todo }
}

/** The calendar undoing its own skip: made in the name of whoever released it, who did not move this Todo themselves. */
const BROUGHT_BACK: Whisper = { Icon: RotateCw, text: "brought it back, as nothing it must come after is skipped now" }

const WHISPERS: Record<string, WhisperRule> = {
  // Drawn by `CreatedLine`, which says who made it and from where; this is what it reads as where only the words are asked for.
  created: { Icon: Plus, text: "created this Todo" },
  child_created: (detail) => ({
    Icon: Plus,
    text: `added a sub-Todo${typeof detail.childId === "string" ? ` ${detail.childId}` : ""}`,
  }),
  status_change: (detail, event) => {
    // Absent on every other move, a cancel included.
    if (event.toStatus === "cancelled" && detail.skippedFor !== undefined) return skippedWhisper(detail.skippedFor)
    // Only a skip is undone out of cancelled; undoing a close leaves done.
    if (event.fromStatus === "cancelled" && detail.undoneClose !== undefined) return BROUGHT_BACK
    if (detail.bounce === true) {
      return { Icon: CornerDownRight, text: `sent it back · round ${typeof detail.rounds === "number" ? detail.rounds : "?"}` }
    }
    if (event.fromStatus && event.toStatus) {
      return { Icon: ChevronRight, text: `changed status ${statusLabel(event.fromStatus)} → ${statusLabel(event.toStatus)}` }
    }
    return { Icon: ChevronRight, text: `moved it to ${event.toStatus ? statusLabel(event.toStatus) : "?"}` }
  },
  // `max-rounds-exhausted` is retired with the round ceiling; older events still carry it.
  escalated: (detail) => ({
    Icon: CornerDownRight,
    text: ESCALATED_TEXT[String(detail.reason)] ?? "escalated it",
    tinted: true,
  }),
  // Naming the guard is the point: an unnamed hold reads as silence, and the
  // operator re-arms blind until they give up. Kept short so the name itself
  // reads on one line at 390px.
  respawn_guard_held: (detail) => ({
    Icon: CornerDownRight,
    text: `held the dispatch${typeof detail.guard === "string" ? ` — ${detail.guard}` : ""}`,
    tinted: true,
  }),
  // The counterpart to the hold above: the window that ended the wait, and the
  // answer that decided when. The window leads instead of a verb because
  // "resumed" behind an actor reads as somebody having stepped in, which is the
  // one thing that did not happen — and because this line clips at 390px, where
  // a lead-in would push the source past the ellipsis. The comma is load-bearing
  // for the same reason: " · " measured 297px into a 295px box.
  availability_resumed: (detail) => ({
    Icon: RotateCw,
    text: `${typeof detail.engine === "string" ? `${detail.engine} ` : ""}window reopened${
      typeof detail.source === "string" ? `, ${detail.source}` : ""}`,
  }),
  note: (detail) => {
    const moved = reparentedWhisper(detail)
    if (moved) return moved
    if (detail.assignee === OPERATOR_ASSIGNEE) return { Icon: Pencil, text: "assigned it to the operator" }
    if (typeof detail.assignee === "string") return { Icon: Pencil, text: `assigned ${detail.assignee}` }
    if ("assignee" in detail && detail.assignee === null) return { Icon: Pencil, text: "unassigned it" }
    return { Icon: Pencil, text: "added a note" }
  },
  metadata_edited: (detail) => ({ Icon: Pencil, text: editedFieldsText(detail.updatedFields) }),
  // The person responsible, beside the agent: who it names is on the card and the rail, so the line says only what changed.
  person_changed: (detail) => {
    if (detail.reason === "person_removed") return { Icon: UserRound, text: "removed the person's account" }
    if (detail.to === null || detail.to === undefined) return { Icon: UserRound, text: "cleared the person" }
    // Naming someone else on a Todo that waited on the operator handed it on: say that, not just "changed".
    if (detail.assigneeCleared === true && detail.to !== OPERATOR_ASSIGNEE) return { Icon: UserRound, text: "handed it on to another person" }
    return { Icon: UserRound, text: detail.to === OPERATOR_ASSIGNEE ? "named the operator as the person" : "changed the person" }
  },
  attachment_added: (detail) => ({
    Icon: Paperclip,
    text: `attached ${typeof detail.filename === "string" ? detail.filename : "a file"}`,
  }),
  attachment_removed: { Icon: Paperclip, text: "removed an attachment" },
  label_changed: { Icon: Tags, text: "changed the labels" },
  sprint_changed: (detail) => ({ Icon: Flag, text: sprintText(detail) }),
  project_changed: (detail) => ({ Icon: Folder, text: projectText(detail) }),
  relation_added: { Icon: Link2, text: "linked a related Todo" },
  relation_removed: { Icon: Link2, text: "removed a relation" },
  session_linked: { Icon: Link2, text: "linked a session" },
  session_detached: (detail) => ({
    Icon: Link2,
    text: `detached ${sessionOwner(detail)}${detail.stopped === true ? " and stopped it" : ""}`,
  }),
  session_reattached: (detail) => ({ Icon: Link2, text: `re-attached ${sessionOwner(detail)}` }),
  delegation_landed: { Icon: Link2, text: "delivered a brief to a session" },
}

/** A sprint move, old → new where the event names both. */
function sprintText(detail: Record<string, unknown>): string {
  const to = typeof detail.sprint === "string" ? detail.sprint : null
  const from = typeof detail.from === "string" ? detail.from : null
  if (!to) return from ? `took it out of ${from}` : "took it out of its sprint"
  if (detail.reason === "carried") return `carried it over to ${to}`
  if (detail.reason === "default") return `added it to the active sprint, ${to}`
  return from ? `changed sprint ${from} → ${to}` : `moved it to ${to}`
}

/** Why a project changed when nobody set it. */
const PROJECT_REASON: Record<string, string> = {
  department_moved: " when it moved department",
  reparented: " when it moved under another Todo",
  series_project_unavailable: " because the repeating Todo's project was not available",
}

/** A change of project. Either side is null for no project, and also for one the reader may not be told. */
function projectText(detail: Record<string, unknown>): string {
  const nameOf = (side: unknown): string | null => (side as { name?: string } | null | undefined)?.name ?? null
  const to = nameOf(detail.project)
  const from = nameOf(detail.from)
  const why = PROJECT_REASON[String(detail.reason)] ?? ""
  if (to) return `${from ? `moved it from ${from} to` : "put it in"} ${to}${why}`
  return from ? `took it out of ${from}${why}` : `changed its project${why}`
}

/** The words for the fields a `metadata_edited` event names; a field with none is left to "the details". */
const FIELD_WORD: Record<string, string> = {
  title: "title",
  body: "description",
  priority: "priority",
  assignee: "agent",
  department: "department",
  dueAt: "due date",
  startAt: "start date",
}

/** The one word a folded group of field changes lists for a kind of event. */
const KIND_WORD: Record<string, string> = {
  created: "created",
  child_created: "sub-Todo",
  status_change: "status",
  person_changed: "person",
  attachment_added: "attachment",
  attachment_removed: "attachment",
  label_changed: "labels",
  sprint_changed: "sprint",
  project_changed: "project",
  relation_added: "relation",
  relation_removed: "relation",
}

const editedWords = (detail: Record<string, unknown>): string[] => {
  const fields = Array.isArray(detail.updatedFields) ? detail.updatedFields : []
  return fields.length > 0 ? fields.map((field) => FIELD_WORD[String(field)] ?? "details") : ["details"]
}

const noteWord = (detail: Record<string, unknown>): string => {
  if ("assignee" in detail) return "assignee"
  return detail.reparented || detail.childReparented ? "parent" : "note"
}

/** What an event changed, for the summary under "5 field changes". */
export function fieldWords(event: WorkItemEventWire): string[] {
  const detail = event.detail ?? {}
  if (event.kind === "metadata_edited") return editedWords(detail)
  if (event.kind === "note") return [noteWord(detail)]
  return [KIND_WORD[event.kind] ?? event.kind.replace(/_/g, " ")]
}

/** "changed the priority and due date": the gateway records which fields an edit touched, not their old values. */
function editedFieldsText(fields: unknown): string {
  const words = Array.isArray(fields) ? [...new Set(fields.map((field) => FIELD_WORD[String(field)]).filter(Boolean))] : []
  if (words.length === 0 || words.length !== (fields as unknown[]).length) return "edited the details"
  const list = words.length === 1 ? words[0] : `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`
  return `changed the ${list}`
}

/** "dev-a's session", or "a session" when the event names no employee. */
function sessionOwner(detail: Record<string, unknown>): string {
  return typeof detail.employee === "string" && detail.employee ? `${detail.employee}'s session` : "a session"
}

/** A move between top level and sub-task level, read from the `note` the gateway writes for it: on the Todo that moved,
 *  on each sub-task that moved with it, and on the old and new parents. */
function reparentedWhisper(detail: Record<string, unknown>): Whisper | undefined {
  const moved = detail.reparented as { from?: unknown; to?: unknown; with?: unknown } | undefined
  if (moved) return movedWhisper(moved)
  const child = detail.childReparented as { child?: unknown; to?: unknown } | undefined
  if (typeof child?.child !== "string") return undefined
  return { Icon: CornerDownRight, text: `moved sub-Todo ${child.child} ${typeof child.to === "string" ? `under ${child.to}` : "to top level"}` }
}

function movedWhisper(moved: { from?: unknown; to?: unknown; with?: unknown }): Whisper {
  if (typeof moved.with === "string") return { Icon: CornerDownRight, text: `moved along with ${moved.with}` }
  if (typeof moved.to === "string") return { Icon: CornerDownRight, text: `made it a sub-Todo of ${moved.to}` }
  return { Icon: CornerDownRight, text: `moved it to top level${typeof moved.from === "string" ? `, out of ${moved.from}` : ""}` }
}

/** Every kind of event this page words, for the test that holds them all to the same rules. */
export const WHISPER_KINDS: readonly string[] = Object.keys(WHISPERS)

export function whisperOf(event: WorkItemEventWire): Whisper {
  const rule = WHISPERS[event.kind]
  if (rule === undefined) return { Icon: Pencil, text: event.kind.replace(/_/g, " ") }
  return typeof rule === "function" ? rule(event.detail ?? {}, event) : rule
}

/** The sentence, with the Todo it names as a link. */
function Sentence({ text, todo }: Whisper) {
  if (!todo) return <>{text}</>
  const [before, after] = text.split(todo)
  return (
    <>
      {before}
      <Link to={`/todos/${encodeURIComponent(todo)}`} className="focus-outline rounded-sm font-semibold text-[var(--accent)] hover:underline">{todo}</Link>
      {after}
    </>
  )
}

/** Whom a line names. Never a bare `connector`, `session`, `system` or `agent`: those say what kind of thing it was and not which
 *  (`activity-words.ts`), and the Todo's own creation line says where it came from. */
export function actorLabel(actor: string | null, byName: Map<string, Employee>, viewer: Viewer): string {
  if (!actor) return viewer === "member" ? "Hundredfold" : "The gateway"
  if (actor === "operator") return viewer === "member" ? "Operator" : "You"
  return activityActorWord(actor, viewer) ?? displayNameOf(actor, byName, viewer)
}

/** The words of a Todo's making, which name a session only as a link, and only for a reader who may open it. */
function CreationText({ made, label, byName }: { made: ReturnType<typeof describeCreation>; label?: string; byName: Map<string, Employee> }) {
  const viewer = useViewer()
  const session = (id: string | null | undefined, label: string) => (id ? <SessionRef sessionId={id} byName={byName} inline label={label} /> : label)
  switch (made.kind) {
    case "operator": return <>{viewer === "member" ? "Operator" : "You"} created this Todo</>
    case "member": return <>{label ? <EmployeeForMemberChip label={label} /> : <MemberChip identity={made.identity} />} created this Todo</>
    case "employee": {
      const who = made.employee ? displayNameOf(made.employee, byName, viewer) : "An agent"
      return <>{who} created this Todo {made.how === "from a session" ? <>from {session(made.sessionId, "a session")}</> : made.how}</>
    }
    case "app": return <>Created by the app <AppName appId={made.appId} /></>
    default: return made.sessionId ? <>Created in {session(made.sessionId, "chat")}</> : <>{made.text}</>
  }
}

/** The first line of the tab: who made the Todo and from where, in words a reader can place. */
function CreatedLine({ event, byName }: { event: WorkItemEventWire; byName: Map<string, Employee> }) {
  const detail = event.detail ?? {}
  const text = (value: unknown) => (typeof value === "string" ? value : null)
  const made = describeCreation({ source: text(detail.source) ?? event.actor ?? "", sourceRef: text(detail.sourceRef), createdBy: text(detail.createdBy) }, useViewer())
  return (
    <FeedLine icon={<Plus size={12} aria-hidden />} at={event.createdAt} testId={`whisper-${event.id}`}>
      <span className="font-semibold text-[var(--text-secondary)]"><CreationText made={made} label={event.actorLabel} byName={byName} /></span>
    </FeedLine>
  )
}

export function WhisperLine({ event, byName, children }: {
  event: WorkItemEventWire
  byName: Map<string, Employee>
  /** Follows the sentence: the session chip of a link row. */
  children?: React.ReactNode
}) {
  const whisper = whisperOf(event)
  const viewer = useViewer()
  if (event.kind === "created") return <CreatedLine event={event} byName={byName} />
  return (
    <FeedLine icon={<whisper.Icon size={12} aria-hidden />} at={event.createdAt} testId={`whisper-${event.id}`}>
      <span className={`font-semibold ${whisper.tinted ? "text-[var(--system-red)]" : "text-[var(--text-secondary)]"}`}>
        <EventActor actor={event.actor} label={event.actorLabel} byName={byName}>{actorLabel(event.actor, byName, viewer)}</EventActor>
      </span>{" "}
      <Sentence {...whisper} />
      {children}
    </FeedLine>
  )
}
