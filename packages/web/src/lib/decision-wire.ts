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
  asker: { sessionId: string; employee: string | null }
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

/** What a Todo carries while a decision is open: enough for the board card, the Todo page and the Needs-you list. */
export interface OpenDecisionWire {
  id: string
  question: string
  state: "open"
  viewer: DecisionViewerWire
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value)
}

const STATES = new Set<string>(["open", "answered", "withdrawn"])
const SURFACES = new Set<string>(["chat", "todo", "needs-you", "voice"])
const WITHDRAW_REASONS = new Set<string>(["asker", "todo-moved", "todo-closed"])

function parseOptions(value: unknown): DecisionOptionWire[] | null {
  if (!Array.isArray(value) || value.length === 0) return null
  const options: DecisionOptionWire[] = []
  for (const raw of value) {
    if (!isRecord(raw) || typeof raw.n !== "number" || !Number.isInteger(raw.n) || raw.n < 1) return null
    if (typeof raw.label !== "string" || !raw.label.trim()) return null
    options.push({
      n: raw.n,
      label: raw.label,
      ...(typeof raw.detail === "string" && raw.detail.trim() ? { detail: raw.detail } : {}),
    })
  }
  return options
}

function parseAnswer(value: unknown): DecisionAnswerWire | undefined {
  if (!isRecord(value) || typeof value.at !== "string") return undefined
  const by = value.by === "operator"
    ? "operator" as const
    : isRecord(value.by) && typeof value.by.name === "string"
      ? { name: value.by.name, ...(typeof value.by.userId === "string" ? { userId: value.by.userId } : {}) }
      : null
  if (!by) return undefined
  const surface = typeof value.surface === "string" && SURFACES.has(value.surface) ? value.surface as DecisionSurfaceWire : "chat"
  return {
    option: typeof value.option === "number" ? value.option : null,
    label: typeof value.label === "string" ? value.label : null,
    text: typeof value.text === "string" ? value.text : null,
    by,
    surface,
    at: value.at,
  }
}

function parseViewer(value: unknown): DecisionViewerWire {
  // A reader the server did not describe gets no controls: a card never invents the right to answer.
  if (!isRecord(value)) return { canAnswer: false }
  return {
    canAnswer: value.canAnswer === true,
    ...(typeof value.reason === "string" && value.reason.trim() ? { reason: value.reason } : {}),
  }
}

/** A `DecisionWire` from untrusted JSON, or null when it is not one the card can draw. */
export function parseDecisionWire(value: unknown): DecisionWire | null {
  if (!isRecord(value)) return null
  if (typeof value.id !== "string" || !value.id) return null
  if (typeof value.question !== "string" || !value.question.trim()) return null
  if (typeof value.state !== "string" || !STATES.has(value.state)) return null
  const options = parseOptions(value.options)
  if (!options) return null
  const target = isRecord(value.target) && value.target.kind === "todo" && typeof value.target.workItemId === "string"
    ? { kind: "todo" as const, workItemId: value.target.workItemId, commentId: typeof value.target.commentId === "string" ? value.target.commentId : "" }
    : { kind: "chat" as const, sessionId: isRecord(value.target) && typeof value.target.sessionId === "string" ? value.target.sessionId : "" }
  const asker = isRecord(value.asker)
    ? { sessionId: typeof value.asker.sessionId === "string" ? value.asker.sessionId : "", employee: typeof value.asker.employee === "string" ? value.asker.employee : null }
    : { sessionId: "", employee: null }
  const withdrawn = isRecord(value.withdrawn) && typeof value.withdrawn.reason === "string" && WITHDRAW_REASONS.has(value.withdrawn.reason)
    ? { reason: value.withdrawn.reason as DecisionWithdrawReasonWire, at: typeof value.withdrawn.at === "string" ? value.withdrawn.at : "" }
    : undefined
  return {
    id: value.id,
    target,
    asker,
    question: value.question,
    options,
    recommended: typeof value.recommended === "number" ? value.recommended : null,
    allowOther: value.allowOther === true,
    context: typeof value.context === "string" && value.context.trim() ? value.context : null,
    state: value.state as DecisionStateWire,
    ...(value.state === "answered" && parseAnswer(value.answer) ? { answer: parseAnswer(value.answer) } : {}),
    ...(value.state === "withdrawn" && withdrawn ? { withdrawn } : {}),
    createdAt: typeof value.createdAt === "string" ? value.createdAt : "",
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
