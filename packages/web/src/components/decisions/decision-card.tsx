import { useId, useState, type FormEvent } from "react"
import { useQuery } from "@tanstack/react-query"
import { AlertTriangle, Check, ChevronRight, Clock, Info, Lock, MessageCircle, Send, Star, X } from "@/components/ui/icon"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { EmployeeAvatar } from "@/components/ui/employee-avatar"
import { Input } from "@/components/ui/input"
import { useMember } from "@/hooks/use-principal"
import { api } from "@/lib/api"
import { answerText, type DecisionWire, type DecisionWithdrawReasonWire } from "@/lib/decision-wire"
import { queryKeys } from "@/lib/query-keys"
import { formatRelativeTime } from "@/routes/todos/util"
import { useAnswerDecision, type DecisionNotice } from "./use-answer-decision"

/**
 * The decision card: one component on every surface (concept A, stacked rows).
 *
 * The server says whether this reader may answer (`viewer.canAnswer`); the card draws controls only when it
 * does, and otherwise shows the server's reason as text. Every state is a word and an icon, never a colour alone.
 * Hero tokens and the shared primitives only: no raw colours, no glass, no blur.
 */

export type DecisionCardSurface = "chat" | "todo" | "needs-you"

const PHONE = "max-[700px]"

function clock(iso: string): string {
  const at = new Date(iso)
  return Number.isNaN(at.getTime()) ? "" : at.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })
}

function useAskerName(employee: string | null): string {
  const org = useQuery({ queryKey: queryKeys.org.all, queryFn: () => api.getOrg(), staleTime: 60_000 })
  if (!employee) return "An agent"
  return org.data?.employees.find((candidate) => candidate.name === employee)?.displayName ?? employee
}

export function decisionStateLabel(decision: Pick<DecisionWire, "state" | "viewer">): string {
  if (decision.state === "answered") return "Answered"
  if (decision.state === "withdrawn") return "Withdrawn"
  return decision.viewer.canAnswer ? "Waiting for you" : "Waiting on the operator"
}

function StateChip({ decision }: { decision: DecisionWire }) {
  const label = decisionStateLabel(decision)
  if (decision.state === "answered") return <Badge variant="success"><Check aria-hidden size={12} />{label}</Badge>
  if (decision.state === "withdrawn") return <Badge variant="default"><X aria-hidden size={12} />{label}</Badge>
  return <Badge variant="warning"><Clock aria-hidden size={12} />{label}</Badge>
}

function RecommendedChip() {
  return <Badge variant="accent"><Star aria-hidden size={12} />Recommended</Badge>
}

function NumberMark({ n, tone = "plain" }: { n: number; tone?: "plain" | "chosen" }) {
  return (
    <span
      aria-hidden
      className={`inline-flex size-6 flex-none items-center justify-center rounded-[var(--radius-sm)] text-[length:var(--text-caption1)] font-[var(--weight-semibold)] tabular-nums ${
        tone === "chosen" ? "bg-[var(--success-soft)] text-[var(--success-soft-foreground)]" : "bg-[var(--fill-tertiary)] text-[var(--text-primary)]"
      }`}
    >
      {tone === "chosen" ? <Check size={14} /> : n}
    </span>
  )
}

function OptionText({ label, detail, strong }: { label: string; detail?: string; strong?: boolean }) {
  return (
    <span className="flex min-w-0 flex-col">
      <span className={`text-[length:var(--text-body)] leading-[1.375rem] [overflow-wrap:anywhere] ${strong ? "font-[var(--weight-semibold)]" : "font-[var(--weight-medium)]"} text-[var(--text-primary)]`}>
        {label}
      </span>
      {detail && <span className="text-[length:var(--text-footnote)] leading-[1.35] text-[var(--text-secondary)] [overflow-wrap:anywhere]">{detail}</span>}
    </span>
  )
}

/** Who answered, as this reader says it: the operator reads "you", a member reads "the operator". */
function useByWho(by: NonNullable<DecisionWire["answer"]>["by"]): string {
  const member = useMember() !== null
  if (by === "operator") return member ? "the operator" : "you"
  return by.name
}

const WITHDRAWN_COPY: Record<DecisionWithdrawReasonWire, string> = {
  asker: "Withdrawn by the agent",
  "todo-closed": "Closed with the Todo",
  "todo-moved": "The Todo moved on",
}

function Result({ decision }: { decision: DecisionWire }) {
  const answer = decision.answer
  const by = useByWho(answer?.by ?? "operator")
  if (decision.state === "answered" && answer) {
    return (
      <p data-testid="decision-result" className="flex items-start gap-2 text-[length:var(--text-subheadline)] leading-5 text-[var(--text-primary)]">
        <Check aria-hidden size={16} className="mt-0.5 flex-none text-[var(--system-green)]" />
        <span className="min-w-0 [overflow-wrap:anywhere]">
          <strong className="font-[var(--weight-semibold)]">Answered: {answerText(answer)}</strong>
          , by {by}, at {clock(answer.at)}
          {answer.surface === "voice" && <span className="text-[var(--text-secondary)]"> · from voice</span>}
        </span>
      </p>
    )
  }
  if (decision.state === "withdrawn") {
    const reason = decision.withdrawn?.reason ?? "asker"
    return (
      <p data-testid="decision-result" className="flex items-start gap-2 text-[length:var(--text-subheadline)] leading-5 text-[var(--text-primary)]">
        <X aria-hidden size={16} className="mt-0.5 flex-none text-[var(--text-secondary)]" />
        <span className="min-w-0">
          <strong className="font-[var(--weight-semibold)]">{WITHDRAWN_COPY[reason]}</strong>
          {decision.withdrawn?.at ? `, at ${clock(decision.withdrawn.at)}` : ""}
        </span>
      </p>
    )
  }
  return null
}

function NoticeLine({ notice, decision }: { notice: DecisionNotice; decision: DecisionWire }) {
  if (notice.kind === "error") {
    return (
      <div role="alert" data-testid="decision-notice" className="flex items-start gap-2 text-[length:var(--text-subheadline)] leading-5">
        <AlertTriangle aria-hidden size={16} className="mt-0.5 flex-none text-[var(--system-red)]" />
        <p className="min-w-0 text-[var(--text-primary)] [overflow-wrap:anywhere]">{notice.message}</p>
      </div>
    )
  }
  const title = notice.kind === "gone"
    ? "The session that asked this is gone"
    : decision.state === "withdrawn" ? "Already withdrawn" : "Already answered"
  return (
    <div role="status" data-testid="decision-notice" className="flex items-start gap-2 text-[length:var(--text-subheadline)] leading-5">
      <AlertTriangle aria-hidden size={16} className="mt-0.5 flex-none text-[var(--system-orange)]" />
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <p className="font-[var(--weight-semibold)] text-[var(--text-primary)]">{title}</p>
        <p className="text-[var(--text-secondary)]">
          {notice.kind === "gone"
            ? "Nobody can receive an answer right now. The decision stays open."
            : `${notice.tried.kind === "option" ? "Your choice" : "Your answer"}, ${notice.tried.text}, was not sent.`}
        </p>
      </div>
    </div>
  )
}

/** The options as a plain numbered list: a reader who cannot answer, and the record of what was offered after an answer. */
function StaticOptions({ decision, chosen }: { decision: DecisionWire; chosen: number | null }) {
  return (
    <ol aria-label="Options" className="flex flex-col gap-2">
      {decision.options.map((option) => {
        const isChosen = option.n === chosen
        return (
          <li
            key={option.n}
            data-testid={`decision-option-${option.n}`}
            data-chosen={isChosen ? "true" : undefined}
            className="grid grid-cols-[24px_minmax(0,1fr)] items-start gap-3"
          >
            <NumberMark n={option.n} tone={isChosen ? "chosen" : "plain"} />
            <span className="flex min-w-0 flex-col">
              <span className="flex flex-wrap items-center gap-1.5">
                <span className="sr-only">{`Option ${option.n}: `}</span>
                <span className={`text-[length:var(--text-body)] leading-6 ${isChosen ? "font-[var(--weight-semibold)]" : "font-[var(--weight-regular)]"} text-[var(--text-primary)] [overflow-wrap:anywhere]`}>{option.label}</span>
                {option.n === decision.recommended && <RecommendedChip />}
                {isChosen && <Badge variant="success">Chosen</Badge>}
              </span>
              {option.detail && <span className="text-[length:var(--text-footnote)] leading-[1.35] text-[var(--text-secondary)] [overflow-wrap:anywhere]">{option.detail}</span>}
            </span>
          </li>
        )
      })}
    </ol>
  )
}

function OtherBox({ disabled, onSend }: { disabled: boolean; onSend: (text: string) => void }) {
  const [text, setText] = useState("")
  const inputId = useId()
  const empty = text.trim().length === 0
  const submit = (event: FormEvent) => {
    event.preventDefault()
    if (empty || disabled) return
    onSend(text)
  }
  return (
    <form onSubmit={submit} className="flex items-center gap-2" data-testid="decision-other">
      <label className="sr-only" htmlFor={inputId}>Other answer</label>
      <Input
        id={inputId}
        type="text"
        value={text}
        onChange={(event) => setText(event.target.value)}
        placeholder="Other answer…"
        autoComplete="off"
        maxLength={2000}
        disabled={disabled}
        className={`min-w-0 flex-1 ${PHONE}:h-11`}
      />
      <Button type="submit" variant="secondary" size="sm" disabled={empty || disabled} data-testid="decision-send" className={`flex-none ${PHONE}:min-h-11`}>
        <Send aria-hidden size={14} />
        <span>Send</span>
      </Button>
    </form>
  )
}

function OptionRows({ decision, pending, onPick }: { decision: DecisionWire; pending: boolean; onPick: (n: number) => void }) {
  return (
    <ul aria-label="Options" className="-mx-4 flex flex-col">
      {decision.options.map((option) => {
        const recommended = option.n === decision.recommended
        return (
          <li key={option.n} className="border-t border-[var(--separator)] last:border-b">
            <button
              type="button"
              data-testid={`decision-option-${option.n}`}
              disabled={pending}
              onClick={() => onPick(option.n)}
              aria-label={`Choose option ${option.n}: ${option.label}${recommended ? ", recommended" : ""}`}
              className="focus-outline grid min-h-14 w-full grid-cols-[24px_minmax(0,1fr)_auto_auto] items-center gap-x-3 px-4 py-2.5 text-left outline-none transition-colors duration-150 hover:bg-[var(--fill-tertiary)] disabled:cursor-default disabled:opacity-60"
            >
              <NumberMark n={option.n} />
              <OptionText label={option.label} detail={option.detail} strong={recommended} />
              <span className="flex">{recommended && <RecommendedChip />}</span>
              <ChevronRight aria-hidden size={16} className="text-[var(--text-secondary)]" />
            </button>
          </li>
        )
      })}
    </ul>
  )
}

function Head({ decision, surface }: { decision: DecisionWire; surface: DecisionCardSurface }) {
  const name = useAskerName(decision.asker.employee)
  if (surface === "todo") {
    const todoId = decision.target.kind === "todo" ? decision.target.workItemId : ""
    const hint = decision.state === "open" ? `Blocks ${todoId} until answered` : `${todoId} is back in progress`
    return (
      <header className="flex min-h-6 min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <StateChip decision={decision} />
        {todoId && <span className="min-w-0 text-[length:var(--text-subheadline)] text-[var(--text-secondary)] [overflow-wrap:anywhere]">{hint}</span>}
      </header>
    )
  }
  const when = surface === "needs-you" ? formatRelativeTime(decision.createdAt) : clock(decision.createdAt)
  return (
    <header className="flex min-h-7 min-w-0 items-center gap-2">
      {decision.asker.employee ? (
        <EmployeeAvatar name={decision.asker.employee} size={28} fontSize={14} className="flex-none bg-[var(--fill-secondary)]" />
      ) : (
        <span aria-hidden className="inline-flex size-7 flex-none items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent-soft-foreground)]">
          <MessageCircle size={16} />
        </span>
      )}
      <p className="min-w-0 flex-1 truncate text-[length:var(--text-subheadline)] leading-5 text-[var(--text-secondary)]">
        <strong className="font-[var(--weight-semibold)] text-[var(--text-primary)]">{name}</strong>
        {" asked"}
        <span className="max-[460px]:hidden"> for a decision</span>
        {when && <span> · {when}</span>}
      </p>
      <StateChip decision={decision} />
    </header>
  )
}

export function DecisionCard({
  decision: base,
  surface,
  bare = false,
  headingLevel = 2,
  footer,
}: {
  decision: DecisionWire
  surface: DecisionCardSurface
  /** Drawn inside a card that is already there (Needs-you), so it brings no ground, radius or outer padding of its own to nest. */
  bare?: boolean
  headingLevel?: 2 | 3
  /** Beside the reminder line: Needs-you's "Open Todo" link. */
  footer?: React.ReactNode
}) {
  const { decision, notice, pending, answerOption, answerText: sendText } = useAnswerDecision(base, surface)
  const Heading = headingLevel === 3 ? "h3" : "h2"
  const open = decision.state === "open"
  const interactive = open && decision.viewer.canAnswer
  const chosen = decision.state === "answered" ? decision.answer?.option ?? null : null
  const askerLabel = decision.asker.employee ?? "the agent"

  return (
    <article
      role="group"
      aria-label={`Decision from ${askerLabel}: ${decision.question}. ${decisionStateLabel(decision)}.`}
      data-testid={`decision-card-${decision.id}`}
      data-decision-state={decision.state}
      data-can-answer={decision.viewer.canAnswer ? "true" : "false"}
      data-surface={surface}
      className={`flex w-full min-w-0 flex-col gap-3 p-4 text-left ${bare ? "" : "rounded-[var(--radius-lg)] bg-[var(--surface-secondary)]"}`}
    >
      <Head decision={decision} surface={surface} />
      <Heading className={`text-[length:var(--text-body)] font-[var(--weight-semibold)] leading-6 text-pretty [overflow-wrap:anywhere] ${decision.state === "withdrawn" ? "text-[var(--text-secondary)]" : "text-[var(--text-primary)]"}`}>
        {decision.question}
      </Heading>
      {open && decision.context && (
        <p className="-mt-1 text-[length:var(--text-subheadline)] leading-[1.5] text-[var(--text-secondary)] [overflow-wrap:anywhere]">{decision.context}</p>
      )}

      {notice && <NoticeLine notice={notice} decision={decision} />}

      {interactive && (
        <>
          <OptionRows decision={decision} pending={pending} onPick={answerOption} />
          {decision.allowOther && <OtherBox disabled={pending} onSend={sendText} />}
          <div className="flex items-center justify-between gap-3">
            <p className="flex min-w-0 items-start gap-1.5 text-[length:var(--text-footnote)] leading-4 text-[var(--text-secondary)]">
              <Info aria-hidden size={14} className="mt-px flex-none" />
              <span>The first answer counts.</span>
            </p>
            {footer}
          </div>
        </>
      )}

      {open && !interactive && (
        <>
          <StaticOptions decision={decision} chosen={null} />
          <div data-testid="decision-readonly" className="flex items-start gap-2 text-[length:var(--text-subheadline)] leading-5">
            <Lock aria-hidden size={16} className="mt-0.5 flex-none text-[var(--text-secondary)]" />
            <div className="min-w-0 [overflow-wrap:anywhere]">
              <p className="font-[var(--weight-semibold)] text-[var(--text-primary)]">You can read this, but not answer it</p>
              <p data-testid="decision-reason" className="text-[var(--text-secondary)]">{decision.viewer.reason ?? "Only the operator can answer this decision."}</p>
            </div>
          </div>
          {footer && <div className="flex justify-end">{footer}</div>}
        </>
      )}

      {!open && (
        <>
          <Result decision={decision} />
          {decision.state === "answered" && <StaticOptions decision={decision} chosen={chosen} />}
          {footer && <div className="flex justify-end">{footer}</div>}
        </>
      )}
    </article>
  )
}

