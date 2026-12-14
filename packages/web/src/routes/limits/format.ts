import type { EngineLimitWindow } from "@/lib/api"

const DANGER = 90

function formatDuration(minutes?: number) {
  if (!minutes) return ""
  if (minutes % 1440 === 0) return `${minutes / 1440}d`
  if (minutes % 60 === 0) return `${minutes / 60}h`
  return `${minutes}m`
}

export function windowLabel(window: EngineLimitWindow) {
  return formatDuration(window.windowDurationMins) || window.name
}

export function clampPercent(value?: number) {
  return Math.max(0, Math.min(100, value ?? 0))
}

export function barColor(value?: number) {
  return (value ?? 0) >= DANGER ? "var(--system-red)" : "var(--accent)"
}

export function resetLabel(iso: string | undefined, now: number) {
  if (!iso) return null
  const diff = new Date(iso).getTime() - now
  if (diff <= 0) return "resetting now"
  const mins = Math.round(diff / 60000)
  if (mins < 60) return `resets in ${mins}m`
  const hrs = Math.round(mins / 60)
  if (hrs < 24) return `resets in ${hrs}h`
  const days = Math.round(hrs / 24)
  if (days <= 7) return `resets in ${days}d`
  return `resets ${new Date(iso).toLocaleDateString()}`
}

export function agoLabel(iso: string | undefined, now: number) {
  if (!iso) return "unknown"
  const diff = now - new Date(iso).getTime()
  const mins = Math.max(0, Math.round(diff / 60000))
  if (mins < 1) return "just now"
  if (mins < 60) return `${mins}m ago`
  const hrs = Math.round(mins / 60)
  if (hrs < 24) return `${hrs}h ago`
  return `${Math.round(hrs / 24)}d ago`
}

/** When a login ends, relative to now and with the date the engine stated: "in 5d · 18 Dec 2026", "3h ago · …". */
export function expiryLabel(iso: string, now: number) {
  const at = new Date(iso)
  if (Number.isNaN(at.getTime())) return "unknown"
  const diff = at.getTime() - now
  const mins = Math.max(1, Math.round(Math.abs(diff) / 60000))
  const span = mins < 60 ? `${mins}m` : mins < 2880 ? `${Math.round(mins / 60)}h` : `${Math.round(mins / 1440)}d`
  const date = at.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })
  return `${diff > 0 ? `in ${span}` : `${span} ago`} · ${date}`
}
