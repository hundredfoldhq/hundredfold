import { forwardRef } from "react"
import { cn } from "@/lib/utils"
import { TONE_CLASS, type CardText } from "./card-text"

export interface EventCardProps extends React.ComponentProps<"button"> {
  text: CardText
  /** A third line, for a card tall enough or a list with room. */
  time?: string
  selected?: boolean
  /** Too short for a second line: the title alone is drawn, and the rest stays in the card's name. */
  compact?: boolean
}

/** What a card says under its title when it is tall enough: its second line, and its time. */
function Lines({ text, time }: { text: CardText; time?: string }) {
  return (
    <>
      {text.sub && (
        <span className={cn("text-[11px] text-[var(--text-secondary)]", text.wrapSub ? "line-clamp-3 min-h-0 break-words" : "truncate tabular-nums")}>{text.sub}</span>
      )}
      {time && <span className="truncate text-[11px] tabular-nums text-[var(--text-secondary)]">{time}</span>}
    </>
  )
}

/** One thing on the calendar. A button, so a keyboard reaches everything a pointer does. */
export const EventCard = forwardRef<HTMLButtonElement, EventCardProps>(function EventCard({ text, time, selected, compact, className, ...props }, ref) {
  const Icon = text.icon
  // The whole of a note is in the name, however much of it the card has room for.
  const label = [text.title, text.name, text.sub, time].filter(Boolean).join(", ")
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      title={label}
      data-tone={text.tone}
      className={cn(
        "focus-outline flex w-full min-w-0 flex-col items-stretch justify-start overflow-hidden rounded-[var(--radius-sm)] border px-2 text-left outline-none",
        compact ? "py-0 leading-4" : "py-0.5",
        TONE_CLASS[text.tone],
        text.guess && "border-dashed",
        selected && "border-[var(--accent)] shadow-overlay",
        className,
      )}
      {...props}
    >
      <span className="flex min-w-0 items-center gap-1.5">
        <Icon size={12} aria-hidden className="flex-none text-[var(--text-secondary)]" />
        <span className={cn("truncate text-[12px] font-semibold text-[var(--text-primary)]", text.struck && "text-[var(--text-secondary)] line-through", text.guess && "italic")}>{text.title}</span>
      </span>
      {!compact && <Lines text={text} time={time} />}
    </button>
  )
})
