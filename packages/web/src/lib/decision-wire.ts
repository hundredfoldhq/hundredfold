/**
 * The decision wire shape, as the gateway sends it (specs/012-decision-prompts/data-model.md).
 *
 * It appears in four places: the `decision` chat block's payload, the `decision` field of a Todo
 * comment, `GET /api/decisions/:id`, and the `decision` of an answer or a refusal. The card
 * reads one shape everywhere, so a block payload goes through `parseDecisionWire` like any
 * other source: a payload the card cannot draw is dropped, never half drawn.
 */

export type DecisionStateWire = "open" | "answered" | "withdrawn"
export type DecisionSurfaceWire = "chat" | "todo" | "needs-you" | "voice"
export type DecisionWithdrawReasonWire = "asker" | "todo-moved" | "todo-closed"

export interface DecisionOptionWire {
  n: number
  label: string
  detail?: string
}

export interface DecisionAnswerWire {
  /** 1-based; null for a free-text answer. */
  option: number | null
  label: string | null
  text: string | null
  /** The operator, or a board member (a member read carries the name only). */
  by: "operator" | { userId?: string; name: string }
  surface: DecisionSurfaceWire
  at: string
}

export interface DecisionViewerWire {
  /** Computed by the server for this reader (FR-024): the card draws answer controls only when it is true. */
  canAnswer: boolean
  reason?: string
}

export interface DecisionWire {
  id: string
  target: { kind: "chat"; sessionId: string } | { kind: "todo"; workItemId: string; commentId: string }
  /** A member's read omits the session id. */
  asker: { sessionId?: string; employee: string | null }
  question: string
  options: DecisionOptionWire[]
  recommended: number | null
  allowOther: boolean
  context: string | null
  state: DecisionStateWire
  answer?: DecisionAnswerWire
  withdrawn?: { reason: DecisionWithdrawReasonWire; at: string }
  createdAt: string
  viewer: DecisionViewerWire
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

const STATES = new Set<string>(["open", "answered", "withdrawn"])
const SURFACES = new Set<string>(["chat", "todo", "needs-you", "voice"])
const WITHDRAW_REASONS = new Set<string>(["asker", "todo-moved", "todo-closed"])

const text = (value: unknown): string | undefined => (typeof value === "string" ? value : undefined)
const present = (value: unknown): string | undefined => (typeof value === "string" && value.trim() ? value : undefined)

function parseOption(raw: unknown): DecisionOptionWire | null {
  if (!isRecord(raw) || typeof raw.n !== "number" || !Number.isInteger(raw.n) || raw.n < 1) return null
  const label = present(raw.label)
  if (!label) return null
  const detail = present(raw.detail)
  return { n: raw.n, label, ...(detail ? { detail } : {}) }
}

function parseOptions(value: unknown): DecisionOptionWire[] | null {
  if (!Array.isArray(value) || value.length === 0) return null
  const options = value.map(parseOption)
  return options.every((option) => option !== null) ? (options as DecisionOptionWire[]) : null
}

function parseBy(value: unknown): DecisionAnswerWire["by"] | null {
  if (value === "operator") return "operator"
  if (!isRecord(value) || typeof value.name !== "string") return null
  return { name: value.name, ...(typeof value.userId === "string" ? { userId: value.userId } : {}) }
}

function parseAnswer(value: unknown): DecisionAnswerWire | undefined {
  if (!isRecord(value) || typeof value.at !== "string") return undefined
  const by = parseBy(value.by)
  if (!by) return undefined
  const surface = typeof value.surface === "string" && SURFACES.has(value.surface) ? (value.surface as DecisionSurfaceWire) : "chat"
  return {
    option: typeof value.option === "number" ? value.option : null,
    label: text(value.label) ?? null,
    text: text(value.text) ?? null,
    by,
    surface,
    at: value.at,
  }
}

function parseViewer(value: unknown): DecisionViewerWire {
  // A reader the server did not describe gets no controls: a card never invents the right to answer.
  if (!isRecord(value)) return { canAnswer: false }
  const reason = present(value.reason)
  return { canAnswer: value.canAnswer === true, ...(reason ? { reason } : {}) }
}

function parseTarget(value: unknown): DecisionWire["target"] {
  const target = isRecord(value) ? value : {}
  if (target.kind === "todo" && typeof target.workItemId === "string") {
    return { kind: "todo", workItemId: target.workItemId, commentId: text(target.commentId) ?? "" }
  }
  return { kind: "chat", sessionId: text(target.sessionId) ?? "" }
}

function parseWithdrawn(value: unknown): DecisionWire["withdrawn"] {
  if (!isRecord(value) || typeof value.reason !== "string" || !WITHDRAW_REASONS.has(value.reason)) return undefined
  return { reason: value.reason as DecisionWithdrawReasonWire, at: text(value.at) ?? "" }
}

/** What the state carries beyond itself: the answer of an answered decision, the reason of a withdrawn one. */
function parseOutcome(value: Record<string, unknown>): Pick<DecisionWire, "answer" | "withdrawn"> {
  if (value.state === "answered") {
    const answer = parseAnswer(value.answer)
    return answer ? { answer } : {}
  }
  if (value.state === "withdrawn") {
    const withdrawn = parseWithdrawn(value.withdrawn)
    return withdrawn ? { withdrawn } : {}
  }
  return {}
}

/** The four fields a card cannot be drawn without. */
function parseRequired(value: Record<string, unknown>): { id: string; question: string; options: DecisionOptionWire[]; state: DecisionStateWire } | null {
  const id = present(value.id)
  const question = present(value.question)
  const options = parseOptions(value.options)
  const state = typeof value.state === "string" && STATES.has(value.state) ? (value.state as DecisionStateWire) : null
  return id && question && options && state ? { id, question, options, state } : null
}

/** A `DecisionWire` from untrusted JSON, or null when it is not one the card can draw. */
export function parseDecisionWire(value: unknown): DecisionWire | null {
  if (!isRecord(value)) return null
  const required = parseRequired(value)
  if (!required) return null
  const { id, question, options, state } = required
  const asker = isRecord(value.asker) ? value.asker : {}
  return {
    id,
    target: parseTarget(value.target),
    asker: { ...(text(asker.sessionId) ? { sessionId: text(asker.sessionId) } : {}), employee: text(asker.employee) ?? null },
    question,
    options,
    recommended: typeof value.recommended === "number" ? value.recommended : null,
    allowOther: value.allowOther === true,
    context: present(value.context) ?? null,
    state,
    ...parseOutcome(value),
    createdAt: text(value.createdAt) ?? "",
    viewer: parseViewer(value.viewer),
  }
}

/** "2 · Affected tenants first": the one way an option is named on every surface (FR-025). */
export function optionText(n: number | null, label: string | null): string {
  return n === null ? (label ?? "") : `${n} · ${label ?? ""}`
}

/** The answer as text: "2 · <label>", or the free text in quotes. */
export function answerText(answer: DecisionAnswerWire): string {
  if (answer.option !== null) return optionText(answer.option, answer.label)
  return `“${answer.text ?? ""}”`
}
