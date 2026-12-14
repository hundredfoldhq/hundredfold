import { useCallback, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import type { DecisionSurfaceWire, DecisionWire } from "@/lib/decision-wire"
import { optionText } from "@/lib/decision-wire"
import { DecisionApiError, decisionsApi } from "@/lib/decisions-api"

/** What the person tried to send, kept so a refusal can say it was not sent. */
export type TriedAnswer = { kind: "option"; text: string } | { kind: "text"; text: string }

/** What the card shows beside the decision after an attempt that did not settle it. */
export type DecisionNotice =
  /** 409: someone else answered or the asker withdrew first. The decision shown is the server's. */
  | { kind: "refused"; tried: TriedAnswer }
  /** 410: the session that asked is gone. The decision stays open. */
  | { kind: "gone" }
  /** Anything else (a board role, a bad answer, the network): the server's words. */
  | { kind: "error"; message: string }

export interface AnswerDecisionState {
  /** The decision to draw: the server's latest word, from a live patch or from our own request. */
  decision: DecisionWire
  notice: DecisionNotice | null
  pending: boolean
  answerOption: (n: number) => void
  answerText: (text: string) => void
}

/** Everything a decision's resolution moves: the Todo it blocked, its comment, and the read the Needs-you card made.
 *  `lists` also refreshes the board and Needs-you lists. A refused answer leaves them alone: the entry would leave
 *  Needs-you before the person had read why their choice was not sent, and the lists catch up on their own cadence. */
function refreshAfterAnswer(queryClient: ReturnType<typeof useQueryClient>, decision: DecisionWire, lists: boolean) {
  void queryClient.invalidateQueries({ queryKey: ["decision", decision.id] })
  if (decision.target.kind === "todo") {
    const id = decision.target.workItemId
    void queryClient.invalidateQueries({ queryKey: ["work-item-comments", id] })
    void queryClient.invalidateQueries({ queryKey: ["work-item", id] })
  }
  if (lists) void queryClient.invalidateQueries({ queryKey: ["work-items"] })
}

/** Whether two wire objects are the same decision in the same state: a refetch makes a new object with the same content. */
function sameDecision(a: DecisionWire, b: DecisionWire): boolean {
  if (a === b) return true
  const outcome = (d: DecisionWire) => [d.state, d.answer?.at, d.answer?.option, d.withdrawn?.at, d.viewer.canAnswer].join("|")
  return a.id === b.id && outcome(a) === outcome(b)
}

/** What one failed attempt leaves on the card: the decision to draw and the notice beside it. A 409 is not an error:
 *  the server's decision is the truth, and the card shows it with the choice that lost. */
function afterRefusal(error: unknown, base: DecisionWire, shown: DecisionWire, tried: TriedAnswer): { decision: DecisionWire; notice: DecisionNotice } {
  if (error instanceof DecisionApiError && error.status === 409) return { decision: error.decision ?? base, notice: { kind: "refused", tried } }
  if (error instanceof DecisionApiError && error.status === 410) return { decision: error.decision ?? base, notice: { kind: "gone" } }
  const message = error instanceof Error && error.message ? error.message : "The answer was not sent"
  return { decision: shown, notice: { kind: "error", message } }
}

/**
 * Answers a decision from one surface and keeps what the server said back.
 *
 * `base` is the decision as the surface holds it (a chat block's payload, a comment's `decision`). A
 * response replaces it for as long as `base` is the same object; when the surface gets a newer one (a live
 * patch, a refetch) that wins, so a card is never held on an answer the surface has since replaced.
 * The card disables every control while a request is in flight, so a second click has nothing to press.
 */
export function useAnswerDecision(base: DecisionWire, surface: DecisionSurfaceWire): AnswerDecisionState {
  const queryClient = useQueryClient()
  const [seen, setSeen] = useState<{ base: DecisionWire; decision: DecisionWire; notice: DecisionNotice | null } | null>(null)
  const [pending, setPending] = useState(false)

  // What the card holds stays while the surface still shows the decision it was drawn from, or the server's own word
  // that a refusal returned: the refetch a 409 triggers hands back an equal copy of it, and the notice must outlive that.
  const current = seen && (sameDecision(seen.base, base) || sameDecision(seen.decision, base)) ? seen : null
  const decision = current ? (sameDecision(seen!.decision, base) ? base : seen!.decision) : base

  const send = useCallback(
    async (input: { option: number } | { text: string }, tried: TriedAnswer) => {
      setPending(true)
      try {
        const answered = await decisionsApi.answer(base.id, { ...input, surface })
        setSeen({ base, decision: answered, notice: null })
        refreshAfterAnswer(queryClient, answered, true)
      } catch (error) {
        const next = afterRefusal(error, base, decision, tried)
        setSeen({ base, ...next })
        if (next.notice.kind === "refused") refreshAfterAnswer(queryClient, next.decision, false)
      } finally {
        setPending(false)
      }
    },
    [base, decision, surface, queryClient],
  )

  const answerOption = useCallback(
    (n: number) => {
      const option = base.options.find((candidate) => candidate.n === n)
      void send({ option: n }, { kind: "option", text: optionText(n, option?.label ?? "") })
    },
    [base, send],
  )
  const answerText = useCallback(
    (text: string) => {
      const trimmed = text.trim()
      if (trimmed) void send({ text: trimmed }, { kind: "text", text: `“${trimmed}”` })
    },
    [send],
  )

  return { decision, notice: current?.notice ?? null, pending, answerOption, answerText }
}
