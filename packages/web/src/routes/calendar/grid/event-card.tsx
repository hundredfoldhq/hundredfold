import { forwardRef } from "react"
import { boardProps } from "../board"
import type { CardText } from "./card-text"

/** How much room a card has, from which the lines it shows follow. */
export interface CardRoom {
  /** Its height in pixels. */
  height: number
  /** It has its day to itself: the Todo's number is shown, and a short one's start time. */
  roomy?: boolean
  /** A phone's larger type. */
  phone?: boolean
  /** It shares its width with one other thing. */
  half?: boolean
  /** It is laid over the one before it. */
  over?: boolean
  past?: boolean
  /** How much of blocked time lies under other cards, above and below the stretch its note can be read in, in pixels. */
  covered?: { above: number; below: number }
}

export interface EventCardProps extends React.ComponentProps<"button"> {
  text: CardText
  /** Its hours, which are in its name and, where a line is left, on the card. */
  time: string
  room: CardRoom
  picked?: boolean
}

const MARK_PX = 12
/** Below this a card is too thin for its usual type. */
const THIN_PX = 20

/** How tall a line is and how much of the card is padding, on a desktop and on a phone (calendar.css). */
const metrics = (phone: boolean | undefined) => (phone ? { line: 18, pad: 12, spare: 0 } : { line: 16, pad: 6, spare: 6 })

type Size = "thin" | "tiny" | undefined

export function cardLines({ height, phone }: CardRoom): { size: Size; lines: number } {
  const { line, pad, spare } = metrics(phone)
  if (height < pad + line * 2 - spare) return { size: height < THIN_PX ? "thin" : "tiny", lines: 1 }
  return { size: undefined, lines: Math.max(1, Math.floor((height - pad) / line)) }
}

const Mark = ({ text }: { text: CardText }) => (text.mark ? <text.mark size={MARK_PX} aria-hidden /> : null)

/** One line: the title, and beside it when it begins if there is room to say so. */
function OneLine({ text, time, roomy }: { text: CardText; time: string; roomy?: boolean }) {
  if (text.note) return <span className="cal-ev__note" style={{ WebkitLineClamp: 1 }}>{text.note}</span>
  return (
    <span className="cal-ev__one">
      <Mark text={text} />
      {text.flag && <b className="cal-flag">{text.flag}</b>}
      <span>{text.title}</span>
      {roomy && <em>{time.split("–")[0]}</em>}
    </span>
  )
}

/** Above and below the note (calendar.css). */
const NOTE_PAD = 5

/** Why time is blocked, where no card lies over it. */
function Note({ room, children }: { room: CardRoom; children: string }) {
  const above = Math.max(0, (room.covered?.above ?? 0) - NOTE_PAD)
  const line = room.phone ? 16 : 14
  const left = room.height - above - 2 * NOTE_PAD
  // A stretch of barely a line keeps it whole.
  const below = Math.max(0, Math.min((room.covered?.below ?? 0) - NOTE_PAD, left - line))
  return <span className="cal-ev__note" style={{ WebkitLineClamp: Math.max(1, Math.floor((left - below) / line)), marginTop: above, marginBottom: below }}>{children}</span>
}

/**
 * The title wraps before it is cut and takes the lines it needs; the time has the one after it when there is one left.
 * Nothing measures the words: the lines are held to whole ones, so a time there is no room for is not half shown.
 */
function Lines({ text, time, lines, room }: { text: CardText; time: string; lines: number; room: CardRoom }) {
  const { line } = metrics(room.phone)
  if (text.note) return <Note room={room}>{text.note}</Note>
  const meta = [time, room.roomy && text.todoId, text.detail, text.around].filter(Boolean)
  return (
    <span className="cal-ev__in" style={{ maxHeight: lines * line }}>
      <span className="cal-ev__t" style={{ WebkitLineClamp: lines }}><Mark text={text} />{text.flag && <b className="cal-flag">{text.flag} · </b>}{text.title}</span>
      {/* Each is there whole or not at all: the stylesheet drops what does not fit, the last first. */}
      <span className="cal-ev__meta">{meta.map((part, index) => <span key={index}>{index > 0 && " · "}{part}</span>)}</span>
    </span>
  )
}

const flag = (on: boolean | undefined) => (on ? "" : undefined)

/** Its whole name: what it is, its board and its hours, however much of that the card has room to draw. */
export const cardName = (text: CardText, time: string): string => [text.title, text.flag, text.board.said, text.sub, time].filter(Boolean).join(", ")

/** One thing on the grid. A button, so a keyboard reaches everything a pointer does. */
export const EventCard = forwardRef<HTMLButtonElement, EventCardProps>(function EventCard({ text, time, room, picked, className = "", ...props }, ref) {
  const { size, lines } = cardLines(room)
  const label = cardName(text, time)
  return (
    <button
      ref={ref}
      type="button"
      aria-label={label}
      title={label}
      data-tone={text.tone}
      data-size={size}
      data-half={flag(room.half)}
      data-over={flag(room.over)}
      data-past={flag(room.past)}
      data-faint={flag(text.faint)}
      data-picked={flag(picked)}
      {...boardProps(text.board)}
      className={`cal-ev ${className}`}
      {...props}
    >
      {size ? <OneLine text={text} time={time} roomy={room.roomy} /> : <Lines text={text} time={time} lines={lines} room={room} />}
    </button>
  )
})
