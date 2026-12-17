import { clock, zoned } from "../time"

/* The hours themselves: 24 of them, their names, and the time it is. None of it needs the calendar to have been read. */

const HOURS = 24
/** An hour's name makes way for the time it is when the two would touch. */
const CLEAR_MIN = 24

export const hoursStyle = (columns: string, pxPerHour: number, gutter: number): React.CSSProperties =>
  ({ gridTemplateColumns: columns, height: HOURS * pxPerHour, "--pph": `${pxPerHour}px`, "--gut": `${gutter}px` }) as React.CSSProperties

const at = (minute: number): React.CSSProperties => ({ top: `${(minute / (HOURS * 60)) * 100}%` })

/** The names of the hours down the left, and in ink the time it is, when today is shown. 00:00 would sit above the first line. */
export function HourNames({ now, zone, today }: { now: number; zone: string; today: boolean }) {
  const minute = today ? zoned(now, zone).minute : null
  return (
    <div className="cal-gut">
      {Array.from({ length: HOURS }, (_, hour) => (hour === 0 || (minute !== null && Math.abs(hour * 60 - minute) < CLEAR_MIN)
        ? null
        : <span key={hour} style={at(hour * 60)}>{clock(hour * 60)}</span>))}
      {minute !== null && <span className="cal-nowat" data-testid="now-time" style={at(minute)}>{clock(minute)}</span>}
    </div>
  )
}
