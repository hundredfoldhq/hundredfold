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
import { ThreadCardBand, threadCardClass } from "@/components/chat/thread-card-frame"
import { formatRelativeTime } from "@/routes/todos/util"
import { ContextText, DetailText } from "./decision-text"
import { useAnswerDecision, type AnswerDecisionState, type DecisionNotice } from "./use-answer-decision"
import { InlineMessage } from "@/components/ui/inline-message"

/**
 * The decision card: one component on every surface (concept A, stacked rows).
 *
 * The server says whether this reader may answer (`viewer.canAnswer`); the card draws controls only when it
 * does, and otherwise shows the server's reason as text. Every state is a word and an icon, never a colour alone.
 * Hero tokens and the shared primitives only: no raw colours, no blur.
 */

export type DecisionCardSurface = "chat" | "todo" | "needs-you"

/**
 * Where the card's content sits in what holds it. A card of its own (Needs-you's row) pads by 16px; a chat card and a
 * Todo comment pad by 14px, the thread's own gutter, so the option rows reach the edges of whatever holds them.
 */
export type DecisionCardInset = "card" | "gutter"

const INSETS: Record<DecisionCardInset, { row: string; bleed: string; pad: string }> = {
  card: { row: "px-4", bleed: "-mx-4", pad: "p-4" },
  gutter: { row: "px-3.5", bleed: "-mx-3.5", pad: "px-3.5" },
}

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
      {detail && <span className="text-[length:var(--text-footnote)] leading-[1.35] text-[var(--text-secondary)] [overflow-wrap:anywhere]"><DetailText text={detail} /></span>}
    </span>
  )
}

/** Who answered, as this reader says it: the operator reads "you", a member reads "the operator". */
function useByWho(by: NonNullable<DecisionWire["answer"]>["by"]): string {
  const member = useMember()
  if (by === "operator") return member ? "the operator" : "you"
  return member && by.name === member.user.displayName ? "you" : by.name
}

const WITHDRAWN_COPY: Record<DecisionWithdrawReasonWire, string> = {
  asker: "Withdrawn by the agent",
  "todo-closed": "Closed with the Todo",
  "todo-moved": "The Todo moved on",
}

const RESULT_LINE = "flex items-start gap-2 text-[length:var(--text-subheadline)] leading-5 text-[var(--text-primary)]"

function AnswerResult({ answer }: { answer: NonNullable<DecisionWire["answer"]> }) {
  const by = useByWho(answer.by)
  return (
    <p data-testid="decision-result" className={RESULT_LINE}>
      <Check aria-hidden size={16} className="mt-0.5 flex-none text-[var(--system-green)]" />
      <span className="min-w-0 [overflow-wrap:anywhere]">
        <strong className="font-[var(--weight-semibold)]">Answered: {answerText(answer)}</strong>
        , by {by}{clock(answer.at) && `, at ${clock(answer.at)}`}
        {answer.surface === "voice" && <span className="text-[var(--text-secondary)]"> · from voice</span>}
      </span>
    </p>
  )
}

function WithdrawnResult({ withdrawn }: { withdrawn: DecisionWire["withdrawn"] }) {
  return (
    <p data-testid="decision-result" className={RESULT_LINE}>
      <X aria-hidden size={16} className="mt-0.5 flex-none text-[var(--text-secondary)]" />
      <span className="min-w-0">
        <strong className="font-[var(--weight-semibold)]">{WITHDRAWN_COPY[withdrawn?.reason ?? "asker"]}</strong>
        {withdrawn?.at ? `, at ${clock(withdrawn.at)}` : ""}
      </span>
    </p>
  )
}

function Result({ decision }: { decision: DecisionWire }) {
  if (decision.state === "answered" && decision.answer) return <AnswerResult answer={decision.answer} />
  if (decision.state === "withdrawn") return <WithdrawnResult withdrawn={decision.withdrawn} />
  return null
}

function NoticeLine({ notice, decision }: { notice: DecisionNotice; decision: DecisionWire }) {
  if (notice.kind === "error") {
    return (
      <InlineMessage level="error" as="div" data-testid="decision-notice" className="flex items-start gap-2 text-[length:var(--text-subheadline)] leading-5">
        <AlertTriangle aria-hidden size={16} className="mt-0.5 flex-none" />
        <p className="min-w-0 text-[var(--text-primary)] [overflow-wrap:anywhere]">{notice.message}</p>
      </InlineMessage>
    )
  }
  const title = notice.kind === "gone"
    ? "The session that asked this is gone"
    : decision.state === "withdrawn" ? "Already withdrawn" : "Already answered"
  return (
    <InlineMessage level="warning" as="div" data-testid="decision-notice" className="flex items-start gap-2 text-[length:var(--text-subheadline)] leading-5">
      <AlertTriangle aria-hidden size={16} className="mt-0.5 flex-none" />
      <div className="min-w-0 [overflow-wrap:anywhere]">
        <p className="font-[var(--weight-semibold)] text-[var(--text-primary)]">{title}</p>
        <p className="text-[var(--text-secondary)]">
          {notice.kind === "gone"
            ? "Nobody can receive an answer right now. The decision stays open."
            : `${notice.tried.kind === "option" ? "Your choice" : "Your answer"}, ${notice.tried.text}, was not sent.`}
        </p>
      </div>
    </InlineMessage>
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
              {option.detail && <span className="text-[length:var(--text-footnote)] leading-[1.35] text-[var(--text-secondary)] [overflow-wrap:anywhere]"><DetailText text={option.detail} /></span>}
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
        className="min-w-0 flex-1 border border-[var(--separator)] max-[700px]:h-11"
      />
      <Button type="submit" variant="secondary" size="sm" disabled={empty || disabled} data-testid="decision-send" className="flex-none max-[700px]:min-h-11">
        <Send aria-hidden size={14} />
        <span>Send</span>
      </Button>
    </form>
  )
}

function OptionRows({ decision, pending, onPick, inset }: { decision: DecisionWire; pending: boolean; onPick: (n: number) => void; inset: DecisionCardInset }) {
  const { row, bleed } = INSETS[inset]
  return (
    <ul aria-label="Options" className={`${bleed} @container flex flex-col`}>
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
              className={`focus-outline grid min-h-14 w-full grid-cols-[24px_minmax(0,1fr)_auto] items-center gap-x-3 ${row} py-2.5 text-left outline-none transition-colors duration-150 hover:bg-[var(--fill-tertiary)] disabled:cursor-default disabled:opacity-60`}
            >
              <NumberMark n={option.n} />
              {/* In a narrow card the chip goes under the words: beside them it leaves a letter or two a line. */}
              <span className="flex min-w-0 flex-col items-start gap-1.5 @md:flex-row @md:items-center @md:justify-between @md:gap-3">
                <OptionText label={option.label} detail={option.detail} strong={recommended} />
                {recommended && <span className="flex flex-none"><RecommendedChip /></span>}
              </span>
              <ChevronRight aria-hidden size={16} className="text-[var(--text-secondary)]" />
            </button>
          </li>
        )
      })}
    </ul>
  )
}

/** The Todo header's second half: what the decision means for the Todo. A Todo that moved on or closed says so in the result line instead. */
function todoHint(decision: DecisionWire, todoId: string): string | null {
  if (!todoId) return null
  if (decision.state === "open") return `Blocks ${todoId} until answered`
  const reason = decision.withdrawn?.reason
  return decision.state === "withdrawn" && reason !== "asker" ? null : `${todoId} is back in progress`
}

/** In chat the asker, the state and the time are the card's header band, as on an exchange card. A decision never collapses, so there is no chevron. */
function ChatBand({ decision }: { decision: DecisionWire }) {
  const name = useAskerName(decision.asker.employee)
  const when = clock(decision.createdAt)
  return (
    <ThreadCardBand data-decision-band>
      <div className="flex min-h-8 min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1.5 pl-1.5">
        {decision.asker.employee ? (
          <EmployeeAvatar name={decision.asker.employee} size={20} fontSize={12} className="flex-none bg-[var(--fill-secondary)]" />
        ) : (
          <span aria-hidden className="inline-flex size-5 flex-none items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent-soft-foreground)]">
            <MessageCircle size={12} />
          </span>
        )}
        <p className="min-w-0 truncate text-[length:var(--text-footnote)] leading-5 text-[var(--text-secondary)]">
          <strong className="font-[var(--weight-semibold)] text-[var(--text-primary)]">{name}</strong>
          {" asked"}
          <span className="max-[460px]:hidden"> for a decision</span>
        </p>
        <StateChip decision={decision} />
        {when && (
          <time dateTime={decision.createdAt} className="ml-auto flex-none pr-1.5 text-[length:var(--text-caption1)] text-[var(--text-secondary)] [font-variant-numeric:tabular-nums]">
            {when}
          </time>
        )}
      </div>
    </ThreadCardBand>
  )
}

function Head({ decision, surface }: { decision: DecisionWire; surface: DecisionCardSurface }) {
  const name = useAskerName(decision.asker.employee)
  if (surface === "todo") {
    const todoId = decision.target.kind === "todo" ? decision.target.workItemId : ""
    const hint = todoHint(decision, todoId)
    return (
      <header className="flex min-h-6 min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <StateChip decision={decision} />
        {hint && <span className="min-w-0 text-[length:var(--text-subheadline)] text-[var(--text-secondary)] [overflow-wrap:anywhere]">{hint}</span>}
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

function ReminderLine({ footer }: { footer?: React.ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <p className="flex min-w-0 items-start gap-1.5 text-[length:var(--text-footnote)] leading-4 text-[var(--text-secondary)]">
        <Info aria-hidden size={14} className="mt-px flex-none" />
        <span>The first answer counts.</span>
      </p>
      {footer}
    </div>
  )
}

/** Open and answerable: the rows are buttons, then Other, then the reminder. */
function OpenBody({ decision, answer, footer, inset }: { decision: DecisionWire; answer: AnswerDecisionState; footer?: React.ReactNode; inset: DecisionCardInset }) {
  return (
    <>
      <OptionRows decision={decision} pending={answer.pending} onPick={answer.answerOption} inset={inset} />
      {decision.allowOther && <OtherBox disabled={answer.pending} onSend={answer.answerText} />}
      <ReminderLine footer={footer} />
    </>
  )
}

/** Open, and this reader may not answer: the offer as text, and why they cannot. */
function ReadOnlyBody({ decision, footer }: { decision: DecisionWire; footer?: React.ReactNode }) {
  return (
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
  )
}

/** Answered or withdrawn: what happened, the chosen row marked, and no controls. */
function ResolvedBody({ decision, footer }: { decision: DecisionWire; footer?: React.ReactNode }) {
  return (
    <>
      <Result decision={decision} />
      {decision.state === "answered" && <StaticOptions decision={decision} chosen={decision.answer?.option ?? null} />}
      {footer && <div className="flex justify-end">{footer}</div>}
    </>
  )
}

/** The question as the card's heading, and the context line while it is still open. */
function Question({ decision, level }: { decision: DecisionWire; level: 2 | 3 }) {
  const Heading = level === 3 ? "h3" : "h2"
  const tone = decision.state === "withdrawn" ? "text-[var(--text-secondary)]" : "text-[var(--text-primary)]"
  const showContext = decision.state === "open" ? decision.context : null
  return (
    <>
      <Heading className={`text-[length:var(--text-body)] font-[var(--weight-semibold)] leading-6 text-pretty [overflow-wrap:anywhere] ${tone}`}>{decision.question}</Heading>
      {showContext && (
        <div data-testid="decision-context" className="-mt-1 min-w-0 text-[length:var(--text-subheadline)] leading-[1.55] text-[var(--text-secondary)] [overflow-wrap:anywhere] [&_.hundredfold-markdown>:first-child]:mt-0">
          <ContextText text={showContext} />
        </div>
      )}
    </>
  )
}

function cardLabel(decision: DecisionWire): string {
  return `Decision from ${decision.asker.employee ?? "the agent"}: ${decision.question}. ${decisionStateLabel(decision)}.`
}

/** What every surface's card says about itself: one group, its state and who may answer it. */
function identityOf(decision: DecisionWire, surface: DecisionCardSurface) {
  return {
    role: "group",
    "aria-label": cardLabel(decision),
    "data-testid": `decision-card-${decision.id}`,
    "data-decision-state": decision.state,
    "data-can-answer": String(decision.viewer.canAnswer),
    "data-surface": surface,
  } as const
}

/** The question, any notice, and whichever body the state and the reader call for. */
function Content({ answer, headingLevel, footer, inset }: { answer: AnswerDecisionState; headingLevel: 2 | 3; footer?: React.ReactNode; inset: DecisionCardInset }) {
  const { decision, notice } = answer
  const open = decision.state === "open"
  return (
    <>
      <Question decision={decision} level={headingLevel} />
      {notice && <NoticeLine notice={notice} decision={decision} />}
      {open && decision.viewer.canAnswer && <OpenBody decision={decision} answer={answer} footer={footer} inset={inset} />}
      {open && !decision.viewer.canAnswer && <ReadOnlyBody decision={decision} footer={footer} />}
      {!open && <ResolvedBody decision={decision} footer={footer} />}
    </>
  )
}

export function DecisionCard({
  decision: base,
  surface,
  bare = false,
  inset = "card",
  headingLevel = 2,
  footer,
}: {
  decision: DecisionWire
  surface: DecisionCardSurface
  /** Drawn inside a card that is already there (Needs-you, a Todo comment), so it brings no ground or radius of its own to nest. Chat never is: its card is the thread's own frame. */
  bare?: boolean
  /** How far the content sits from the edge of what holds it; see `DecisionCardInset`. Chat is always the gutter. */
  inset?: DecisionCardInset
  headingLevel?: 2 | 3
  /** Beside the reminder line: Needs-you's "Open Todo" link. */
  footer?: React.ReactNode
}) {
  const answer = useAnswerDecision(base, surface)
  const { decision } = answer
  if (surface === "chat") {
    return (
      <article {...identityOf(decision, surface)} className={`${threadCardClass()} flex w-full flex-col text-left`}>
        <ChatBand decision={decision} />
        <div className={`flex min-w-0 flex-col gap-3 ${INSETS.gutter.pad} py-3`}>
          <Content answer={answer} headingLevel={headingLevel} footer={footer} inset="gutter" />
        </div>
      </article>
    )
  }
  const ground = bare ? "" : "rounded-[var(--radius-lg)] bg-[var(--surface-secondary)]"
  return (
    <article {...identityOf(decision, surface)} className={`flex w-full min-w-0 flex-col gap-3 text-left ${INSETS[inset].pad} ${inset === "gutter" ? "py-2.5" : ""} ${ground}`}>
      <Head decision={decision} surface={surface} />
      <Content answer={answer} headingLevel={headingLevel} footer={footer} inset={inset} />
    </article>
  )
}
