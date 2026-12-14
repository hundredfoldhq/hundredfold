import { ApiError } from "./api"
import { authFetch } from "./auth"
import { parseDecisionWire, type DecisionSurfaceWire, type DecisionWire } from "./decision-wire"

/**
 * The decision routes (specs/012-decision-prompts/contracts/http-api.md).
 *
 * `ApiError` keeps a refusal's status, code and message but not its body, and a 409 or 410 carries the
 * one thing the card needs: the decision as the server now has it. This wrapper keeps it, so the card
 * re-renders from the server's state instead of guessing. A member's request goes through the same
 * path: the member source maps the answer onto the member route.
 */

export class DecisionApiError extends ApiError {
  /** The decision as the server now holds it; null when the refusal carries none. */
  readonly decision: DecisionWire | null

  constructor(status: number, message: string, code: string | undefined, decision: DecisionWire | null) {
    super(status, message, code)
    this.name = "DecisionApiError"
    this.decision = decision
  }
}

export type DecisionAnswerInput =
  | { option: number; surface: DecisionSurfaceWire }
  | { text: string; surface: DecisionSurfaceWire }

async function send(path: string, init: RequestInit): Promise<DecisionWire> {
  const res = await authFetch(path, init)
  let body: unknown = null
  try {
    body = await res.json()
  } catch {
    // Not JSON: the status is still the discriminator.
  }
  const record = body && typeof body === "object" ? body as Record<string, unknown> : {}
  const decision = parseDecisionWire(record.decision)
  if (!res.ok) {
    const message = typeof record.error === "string" && record.error ? record.error : `API error: ${res.status}`
    throw new DecisionApiError(res.status, message, typeof record.code === "string" ? record.code : undefined, decision)
  }
  if (!decision) throw new DecisionApiError(res.status, "The gateway sent a decision this page cannot read", "decision_unreadable", null)
  return decision
}

export const decisionsApi = {
  answer: (id: string, input: DecisionAnswerInput) =>
    send(`/api/decisions/${encodeURIComponent(id)}/answer`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
  /** Operator only: a member has no read route, so Needs-you draws a member's row without the options. */
  get: (id: string) => send(`/api/decisions/${encodeURIComponent(id)}`, { method: "GET" }),
}
