/** Minutes as people write them. */

export function formatMinutes(minutes: number): string {
  const hours = Math.floor(minutes / 60)
  const rest = minutes % 60
  if (hours === 0) return `${rest}m`
  return rest === 0 ? `${hours}h` : `${hours}h ${rest}m`
}

/** `90`, `90m`, `1h`, `1h 30m`, `1h30`, `1.5h` or `1:30`, as minutes; null for anything else. */
export function parseMinutes(text: string): number | null {
  const value = text.trim().toLowerCase()
  const clock = /^(\d+):([0-5]\d)$/.exec(value)
  if (clock) return Number(clock[1]) * 60 + Number(clock[2])
  const decimal = /^(\d+(?:\.\d+)?)\s*h$/.exec(value)
  if (decimal) return Math.round(Number(decimal[1]) * 60)
  const parts = /^(?:(\d+)\s*h\s*)?(?:(\d+)\s*m?)?$/.exec(value)
  if (!parts || (parts[1] === undefined && parts[2] === undefined)) return null
  return Number(parts[1] ?? 0) * 60 + Number(parts[2] ?? 0)
}
