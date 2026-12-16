import { Ban, CalendarClock, Clock, ListTodo, Moon, Repeat, type IconComponent } from "@/components/ui/icon"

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
  icon: IconComponent
  places: readonly MenuPlace[]
}

export const MENU_ENTRIES: readonly MenuEntry[] = [
  { id: "block", label: "Block time", icon: Clock, places: ["plus", "slot"] },
  { id: "unavailable", label: "Unavailable", icon: Ban, places: ["plus", "slot"] },
  { id: "days-off", label: "Days off", icon: Moon, places: ["plus", "slot"] },
  { id: "event", label: "Fixed event", icon: CalendarClock, places: ["plus", "slot"] },
  { id: "todo", label: "Todo", icon: ListTodo, places: ["plus", "slot"] },
  { id: "repeat", label: "Repeating Todo", icon: Repeat, places: ["plus"] },
]

/** The entries of one menu, in order. */
export const entriesOf = (place: MenuPlace): MenuEntry[] => MENU_ENTRIES.filter((entry) => entry.places.includes(place))
