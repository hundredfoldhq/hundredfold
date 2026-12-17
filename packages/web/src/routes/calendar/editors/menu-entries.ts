import { Ban, CalendarDays, Clock, ListTodo, Moon, Repeat, type IconComponent } from "@/components/ui/icon"
import { dayLong } from "../time"

/**
 * What can be made on the calendar, in one list (plan call C70). The + of the header and the menu of an empty slot of the
 * grid are both drawn from it, so they offer the same things in the same order, and neither can be left behind when one is
 * added. A repeating Todo has no time of its own to click on, so it is in the + alone.
 */

export type MenuEntryId = "block" | "unavailable" | "days-off" | "event" | "todo" | "repeat"
export type MenuPlace = "plus" | "slot"

export interface MenuEntry {
  id: MenuEntryId
  label: string
  /** What it is for, under its name. Days off names the day it was asked for on. */
  hint: string | ((day: string) => string)
  icon: IconComponent
  places: readonly MenuPlace[]
}

export const MENU_ENTRIES: readonly MenuEntry[] = [
  { id: "todo", label: "Todo", hint: "Work to do, kept at this time", icon: ListTodo, places: ["plus", "slot"] },
  { id: "event", label: "Fixed event", hint: "Something you go to", icon: CalendarDays, places: ["plus", "slot"] },
  { id: "block", label: "Block time", hint: "Nothing is planned here, with a note if you like", icon: Ban, places: ["plus", "slot"] },
  { id: "unavailable", label: "Unavailable", hint: "The same, and it can repeat", icon: Clock, places: ["plus", "slot"] },
  { id: "days-off", label: "Days off", hint: (day) => `The whole of ${dayLong(day)}, or longer`, icon: Moon, places: ["plus", "slot"] },
  { id: "repeat", label: "Repeating Todo", hint: "Makes itself again each day, week or month", icon: Repeat, places: ["plus"] },
]

/** The + opened with no time in mind gives a Todo none. */
const UNTIMED_TODO = "Work to do"

export function hintOf({ id, hint }: MenuEntry, day: string, timed: boolean): string {
  if (id === "todo" && !timed) return UNTIMED_TODO
  return typeof hint === "string" ? hint : hint(day)
}

/** The entries of one menu, in order. */
export const entriesOf = (place: MenuPlace): MenuEntry[] => MENU_ENTRIES.filter((entry) => entry.places.includes(place))
