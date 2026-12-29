import type { PlannedBlockWire } from "@/lib/todo-schedule-api"

/* The words of a Todo's Planned line: where its blocks are, in the zone of the calendar they are on, as the calendar
 * reads them and not as the reader's own clock does. */

interface Parts { day: string; time: string }

function partsOf(instant: string, zone: string): Parts {
  const read = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: zone, weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
  }).formatToParts(new Date(instant)).map(({ type, value }) => [type, value]))
  return { day: `${read.weekday} ${read.day} ${read.month}`, time: `${read.hour}:${read.minute}` }
}

/** `Wed 16 Dec, 09:00 to 09:30`; across midnight each end names its day. */
export function blockText({ start, end }: Pick<PlannedBlockWire, "start" | "end">, zone: string): string {
  const from = partsOf(start, zone)
  const to = partsOf(end, zone)
  if (from.day === to.day) return `${from.day}, ${from.time} to ${to.time}`
  return `${from.day}, ${from.time} to ${to.day}, ${to.time}`
}

/** A reason as a sentence: the gateway's words begin in lower case where they follow "Not scheduled:". */
export const sentence = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1)
