import type { BoardHueWire, CalendarProjectWire, CalendarWire } from "@/lib/calendar-api"
import { departmentTitleOf } from "@/lib/department-name"

/* Which board a thing is on, as the calendar draws and says it. The gateway sends each board's colour number
 * (calendar/board-hues.ts); the colours are `--board-N` in globals.css. A person's own board also has a folded corner. */

export interface BoardLook {
  name: string
  /** The project on that board, by name; "" for a thing in none. */
  project: string
  /** What is said of where a thing is: its board, and then its project. The colour stays the board's. */
  said: string
  personal: boolean
  /** The colour, as a CSS value. */
  colour: string
}

/** How many colours there are besides the personal one: a number past the last begins again. */
const SHARED = 5

const colourOf = ({ hue }: BoardHueWire): string => `var(--board-${hue === 0 ? 0 : ((hue - 1) % SHARED) + 1})`

const lookOf = (board: BoardHueWire): BoardLook => {
  const name = departmentTitleOf(board, board.slug)
  return { name, project: "", said: name, personal: board.personal === true, colour: colourOf(board) }
}

/** A Todo on no board, or one this person is told nothing of. */
export const NO_BOARD: BoardLook = { name: "", project: "", said: "", personal: false, colour: "var(--board-none)" }

/** The look of a board the read names, and of the project a thing on it is in. */
export function boardLook(data: Pick<CalendarWire, "boards"> | undefined, slug: string | undefined, project?: Pick<CalendarProjectWire, "name"> | null): BoardLook {
  const board = slug === undefined ? undefined : data?.boards?.find((other) => other.slug === slug)
  if (!board) return NO_BOARD
  const look = lookOf(board)
  return project ? { ...look, project: project.name, said: `${look.name} · ${project.name}` } : look
}

/** Every board the read names, for the key to the colours. */
export const boardLooks = (data: Pick<CalendarWire, "boards">): BoardLook[] => (data.boards ?? []).map(lookOf)

export interface BoardProps {
  "data-board": string
  "data-personal"?: ""
  style: React.CSSProperties
}

/** What an element drawn in a board's colour carries (calendar.css reads `--b`). */
export const boardProps = ({ colour, name, personal }: BoardLook): BoardProps =>
  ({ "data-board": name, ...(personal ? { "data-personal": "" as const } : {}), style: { "--b": colour } as React.CSSProperties })
