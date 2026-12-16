import { browserTimeZone } from "@/lib/todo-dates"

/** `GMT+1`, as a zone is now. */
function offsetOf(zone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: zone, timeZoneName: "shortOffset" }).formatToParts(new Date())
  return parts.find((part) => part.type === "timeZoneName")?.value ?? ""
}

/** `Europe/London (GMT+1)` */
export function zoneLabel(zone: string): string {
  const name = zone.replaceAll("_", " ")
  try {
    return `${name} (${offsetOf(zone)})`
  } catch {
    // A zone this browser has not heard of still has its name.
    return name
  }
}

/** Every zone this browser knows, with UTC, the browser's own and the one in use whether or not it lists them. */
export function zoneNames(current?: string | null): string[] {
  const known = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : []
  return [...new Set([...known, "UTC", browserTimeZone(), ...(current ? [current] : [])])].sort((a, b) => a.localeCompare(b))
}
