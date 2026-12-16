import { forwardRef } from "react"
import { boardProps } from "../board"
import { BUSY_KIND_LABEL } from "../labels"
import { cardName } from "./event-card"
import type { CardText, Tone } from "./card-text"

/** What a row says it is, where no board does. */
const KIND: Partial<Record<Tone, string>> = { block: BUSY_KIND_LABEL.block, preview: "Repeating" }

const second = (text: CardText): string =>
  [text.board.name, KIND[text.tone] ?? (text.board.name ? text.detail : text.sub)].filter(Boolean).join(" · ")

/** One thing in a list by time, as a phone's week and month give a day: when it starts, its board's dot, and what it is. */
export const RowCard = forwardRef<HTMLButtonElement, React.ComponentProps<"button"> & {
  text: CardText
  time: string
  now?: string
  picked?: boolean
}>(function RowCard({ text, time, now, picked, className = "", ...props }, ref) {
  const label = cardName(text, time)
  const { style, ...board } = boardProps(text.board)
  const under = second(text)
  return (
    <button ref={ref} type="button" aria-label={label} data-tone={text.tone} data-now={now ? "" : undefined} data-picked={picked ? "" : undefined} className={`cal-pl__r ${className}`} {...props}>
      <i>{now ?? time.split("–")[0]}</i>
      {now && <span className="sr-only">Now</span>}
      <b className="cal-dot" {...board} style={style} data-event={text.board.name ? undefined : ""} aria-hidden />
      <span>
        <span className="block truncate" style={text.tone === "skipped" ? { textDecoration: "line-through" } : undefined}>
          {text.mark && <text.mark size={13} aria-hidden className="mr-1 inline-block align-[-2px]" />}
          {text.note ?? text.title}
        </span>
        {under && <small>{under}</small>}
      </span>
    </button>
  )
})
