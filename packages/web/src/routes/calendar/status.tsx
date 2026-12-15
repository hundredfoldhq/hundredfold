import { useState } from "react"
import { deferDayLoad, type SyncWire } from "@/lib/calendar-api"
import { Button } from "@/components/ui/button"
import { ArrowRight, Check, Globe, TriangleAlert } from "@/components/ui/icon"
import { useMember } from "@/hooks/use-principal"
import { formatMinutes } from "@/routes/todos/task-page/schedule/duration"
import { whenText } from "./labels"
import type { DayModel } from "./model"
import { dayShort } from "./time"
import { useCalendarWrite, useToday } from "./use-calendar"

const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`)

/** What puts a failing sync right: consent given again, or for a passing fault nothing but time. */
const syncFix = (sync: SyncWire, where: string): string =>
  (sync.status === "auth_expired" ? `Reconnect it in ${where}.` : `It is tried again by itself. If it goes on failing, see ${where}.`)

/** When the external calendar last synced, or why it is not (FR-009). Nothing when none is connected. */
export function SyncStatus({ sync }: { sync: SyncWire }) {
  const clockNow = useToday()
  // A member has no Settings tab: their own page is in the account menu.
  const where = useMember() ? "the account menu's Calendar settings" : "Settings → Calendar"
  if (!sync.connected) return null
  const at = sync.lastSyncAt ? `Synced ${whenText(sync.lastSyncAt, clockNow)}` : "Not synced yet"
  if (sync.lastError) {
    return (
      <p role="alert" className="flex items-start gap-1.5 text-[12px] text-[var(--text-primary)]">
        <TriangleAlert size={13} aria-hidden className="mt-0.5 flex-none" />
        <span className="min-w-0 break-words"><span className="font-semibold">Google Calendar isn&apos;t syncing:</span> {sentence(sync.lastError)} {syncFix(sync, where)} {sync.lastSyncAt ? `Last ${at.toLowerCase()}` : at}.</span>
      </p>
    )
  }
  return (
    <p className="flex items-center gap-1.5 text-[12px] text-[var(--text-secondary)]">
      <Globe size={13} aria-hidden />
      Google Calendar · {at}
      {sync.lastSyncAt && <Check size={13} aria-hidden />}
    </p>
  )
}

/** The first day over capacity, and the offer to move its least pressing work later (FR-035). */
export function OverCapacity({ days, owner }: { days: DayModel[]; owner: string | undefined }) {
  const write = useCalendarWrite()
  const [moved, setMoved] = useState<string | null>(null)
  const day = days.find((other) => other.load?.level === "over")
  if (!day?.load) return moved ? <p role="status" className="text-[12px] text-[var(--text-primary)]">{moved}</p> : null
  const over = formatMinutes(Math.max(0, day.load.plannedMin - day.load.freeMin))
  return (
    <section aria-label="Over capacity" className="flex min-w-0 flex-wrap items-center gap-2 rounded-[var(--radius-lg)] bg-[var(--danger-soft)] px-3 py-2">
      <TriangleAlert size={15} aria-hidden className="flex-none" />
      <p className="min-w-0 flex-1 text-[12.5px] text-[var(--text-primary)]">
        <span className="font-semibold">{dayShort(day.day)} is over capacity{over === "0m" ? "" : ` by ${over}`}.</span>
        {write.error && <span role="alert"> {write.error}</span>}
      </p>
      <Button
        variant="secondary"
        size="sm"
        disabled={write.pending}
        onClick={() => write.run(() => deferDayLoad(owner, day.day), () => setMoved(`Moved work off ${dayShort(day.day)}`))}
        className="max-[700px]:!h-11"
      >
        <ArrowRight aria-hidden />
        Move lowest-priority work
      </Button>
    </section>
  )
}
