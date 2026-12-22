import { memberActorWord, type Viewer } from "../util"

/* Who or what made a Todo, and who an Activity line names, in plain words (plan call C64). Only what a Todo already
 * says is used: its `source`, the `sourceRef` it was made under and its `createdBy`. A name or a link goes only to a
 * reader who may see that thing: the operator may see a cron job, an app, a session, and a member the people on
 * their boards; a board member sees what is theirs to see, and everything else is said more generally. */

export interface CreationFacts {
  /** `human`, `session`, `connector`, `cron`, `delegation`, `workflow` or `goal`; any other is one this version does not know. */
  source: string
  sourceRef: string | null | undefined
  createdBy: string | null | undefined
}

/** How a Todo's line about its making is drawn. `lead` names the maker; `text` follows it. */
export type Creation =
  | { kind: "operator" }
  | { kind: "member"; identity: string }
  | { kind: "employee"; employee: string | null; how: string; sessionId: string | null }
  | { kind: "plain"; text: string; sessionId?: string | null }
  /** A custom app, by its id: the line reads the name it has now, or the id once it is gone. */
  | { kind: "app"; appId: string }

const CONNECTOR_NAMES: Readonly<Record<string, string>> = {
  telegram: "Telegram", whatsapp: "WhatsApp", slack: "Slack", discord: "Discord",
}

const MEMBER_PREFIX = "user:"
const isOperator = (value: string | null | undefined): boolean => value === "operator" || value === "@operator"
const isMember = (value: string | null | undefined): boolean => typeof value === "string" && value.startsWith(MEMBER_PREFIX)

/** The session a `session:<id>:…` or `delegate:<id>:…` reference names; none for `delegate:operator:…`. */
function sessionIn(ref: string | null | undefined): string | null {
  const match = /^(?:session|delegate):([^:]+):/.exec(ref ?? "")
  return match && match[1] !== "operator" ? match[1]! : null
}

const sessionOfActor = (actor: string | null | undefined): string | null => (actor?.startsWith("session:") ? actor.slice("session:".length) || null : null)

/** The employee a `createdBy` names: not a person, a cron job or a session. Null for a raw session, which has none. */
function employeeOf(createdBy: string | null | undefined): string | null {
  if (!createdBy || createdBy === "operator" || createdBy === "@operator" || createdBy === "agent" || createdBy === "system") return null
  if (isMember(createdBy) || createdBy.startsWith("session:") || createdBy.startsWith("cron:")) return null
  return createdBy
}

/** A Todo code made: an app, or a plugin while they loaded. Plugins' Todos outlive them, so they keep saying so. */
function codeCreation(ref: string, viewer: Viewer): Creation | null {
  const [, kind, id] = /^(app|plugin):([^:]+):/.exec(ref) ?? []
  if (!id) return null
  if (viewer !== "operator") return { kind: "plain", text: kind === "app" ? "Created by an app" : "Created by a plugin" }
  return kind === "app" ? { kind: "app", appId: id } : { kind: "plain", text: `Created by the plugin ${id}` }
}

function connectorCreation({ sourceRef, createdBy }: CreationFacts, viewer: Viewer): Creation {
  const ref = sourceRef ?? ""
  if (isMember(createdBy) || ref.startsWith(MEMBER_PREFIX)) {
    return { kind: "member", identity: createdBy && isMember(createdBy) ? createdBy : `${MEMBER_PREFIX}${ref.slice(MEMBER_PREFIX.length).split(":")[0]}` }
  }
  if (ref.startsWith("calendar-series:")) return { kind: "plain", text: "Created by a repeating Todo" }
  const byCode = codeCreation(ref, viewer)
  if (byCode) return byCode
  const named = CONNECTOR_NAMES[ref.split(":")[0]!.toLowerCase()]
  return { kind: "plain", text: named ? `Created from ${named}` : "Created from an outside service" }
}

function sessionCreation(facts: CreationFacts, viewer: Viewer): Creation {
  const sessionId = viewer === "operator" ? sessionIn(facts.sourceRef) ?? sessionOfActor(facts.createdBy) : null
  const employee = employeeOf(facts.createdBy)
  // A session with no employee is the chat the operator is having; a member is told only that the operator or an employee made it.
  if (employee === null && !isMember(facts.createdBy)) {
    if (viewer === "operator") return { kind: "plain", text: "Created in chat", sessionId }
    return isOperator(facts.createdBy) ? { kind: "operator" } : { kind: "employee", employee: null, how: "from a session", sessionId: null }
  }
  return facts.createdBy && isMember(facts.createdBy) ? { kind: "member", identity: facts.createdBy } : { kind: "employee", employee, how: "from a session", sessionId }
}

type Describe = (facts: CreationFacts, viewer: Viewer) => Creation

const cronCreation: Describe = ({ createdBy }, viewer) => {
  const job = createdBy?.startsWith("cron:") ? createdBy.slice("cron:".length) : ""
  return { kind: "plain", text: job && viewer === "operator" ? `Created by the cron job ${job}` : "Created by a scheduled job" }
}

const BY_SOURCE: Readonly<Record<string, Describe>> = {
  human: ({ createdBy }) => (createdBy && isMember(createdBy) ? { kind: "member", identity: createdBy } : { kind: "operator" }),
  session: sessionCreation,
  connector: connectorCreation,
  cron: cronCreation,
  delegation: (facts, viewer) => ({
    kind: "employee", employee: employeeOf(facts.createdBy), how: "by delegating work", sessionId: viewer === "operator" ? sessionIn(facts.sourceRef) : null,
  }),
  workflow: () => ({ kind: "plain", text: "Created by a workflow" }),
  goal: () => ({ kind: "plain", text: "Created by a goal" }),
}

/** What a Todo says of its making, from where it was made. */
export function describeCreation(facts: CreationFacts, viewer: Viewer): Creation {
  const describe = Object.hasOwn(BY_SOURCE, facts.source) ? BY_SOURCE[facts.source]! : undefined
  return describe ? describe(facts, viewer) : { kind: "plain", text: "Created by something this version does not recognise" }
}

/**
 * Whom an Activity line names when the actor is not a person, an employee or a session: the parts of Hundredfold that write
 * on a Todo on their own, in words a reader can place. The operator reads the gateway; a member reads Hundredfold.
 */
const AUTOMATIC: Readonly<Record<string, string>> = {
  system: "the gateway", reconciler: "the gateway", "quiet-watch": "the gateway", "todo-recovery": "the gateway", migration: "the gateway",
  calendar: "A repeating Todo", placer: "The calendar", google: "Google Calendar",
  delegation: "A delegation", human: "A person", cron: "A scheduled job", workflow: "A workflow", goal: "A goal",
  connector: "An outside service", session: "A session", agent: "An agent",
}

/** The words for an actor that is none of the named ones, or null when `actor` is not one of these. */
export function automaticActor(actor: string, viewer: Viewer): string | null {
  const word = AUTOMATIC[actor]
  if (word === undefined) return null
  const text = word === "the gateway" ? (viewer === "member" ? "Hundredfold" : "The gateway") : word
  return text
}

/**
 * Whom a comment or a line of the tab names when the gateway wrote it in a generic word, which a reader should not meet bare:
 * `agent` and `system` are an employee and the gateway. A member reads the operator as the operator.
 */
export function activityActorWord(actor: string | null | undefined, viewer: Viewer): string | null {
  if (!actor) return null
  if (viewer === "member" && memberActorWord(actor, viewer) && actor !== "agent" && actor !== "system") return memberActorWord(actor, viewer)
  return automaticActor(actor, viewer)
}
