import { forwardRef } from "react"
import { boardProps } from "../board"
import { BUSY_KIND_LABEL } from "../labels"
import { cardName } from "./event-card"
import type { CardText, Tone } from "./card-text"

/** What a row says it is, where no board does. */
const KIND: Partial<Record<Tone, string>> = { block: BUSY_KIND_LABEL.block, preview: "Repeating" }

/** A ring and not a dot: work is solid, whether or not it is on a board. */
const NOT_WORK: ReadonlySet<Tone> = new Set(["event", "off", "block"])

const second = (text: CardText): string =>
  [text.flag, text.board.said, KIND[text.tone] ?? (text.board.name ? text.detail : text.sub)].filter(Boolean).join(" · ")

const flag = (on: unknown) => (on ? "" : undefined)

/** What the row says: its title, with its icon, and under it whose it is or what it is. */
function Words({ text }: { text: CardText }) {
  const under = second(text)
  return (
    <span>
      <span className="block truncate" style={text.tone === "skipped" ? { textDecoration: "line-through" } : undefined}>
        {text.mark && <text.mark size={13} aria-hidden className="mr-1 inline-block align-[-2px]" />}
        {text.note ?? text.title}
      </span>
      {under && <small>{under}</small>}
    </span>
  )
}

/** One thing in a list by time, as the Agenda and a phone's month give a day: when it starts, its board's dot, and what it is. */
export const RowCard = forwardRef<HTMLButtonElement, React.ComponentProps<"button"> & {
  text: CardText
  time: string
  now?: string
  /** What the row says at its end: a list that has room for it says how long the thing takes. */
  trailing?: string
  picked?: boolean
}>(function RowCard({ text, time, now, trailing, picked, className = "", ...props }, ref) {
  return (
    <button ref={ref} type="button" aria-label={cardName(text, time)} data-tone={text.tone} data-now={flag(now)} data-picked={flag(picked)} className={`cal-pl__r ${className}`} {...props}>
      <i>{now ?? time.split("–")[0]}</i>
      {now && <span className="sr-only">Now</span>}
      <b className="cal-dot" {...boardProps(text.board)} data-event={flag(NOT_WORK.has(text.tone))} aria-hidden />
      <Words text={text} />
      {trailing && <em className="cal-pl__e">{trailing}</em>}
    </button>
  )
})
