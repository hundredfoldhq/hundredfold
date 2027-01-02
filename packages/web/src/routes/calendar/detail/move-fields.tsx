import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Minus, Plus } from "@/components/ui/icon"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { daysFrom } from "../model"
import { clock, DAY_MIN, dayShort } from "../time"

const STEP = 15
const DAYS_AHEAD = 14

/** Where to put something, without dragging it: a day and a time (FR-008). */
export function MoveFields({ today, day, minute, action, disabled, onMove }: {
  today: string
  day: string
  minute: number
  action: string
  disabled?: boolean
  onMove: (day: string, minute: number) => void
}) {
  const [at, setAt] = useState({ day, minute })
  const ahead = daysFrom(today, DAYS_AHEAD)
  const days = ahead.includes(at.day) ? ahead : [at.day, ...ahead]
  const step = (by: number) => setAt((current) => ({ ...current, minute: Math.min(DAY_MIN - STEP, Math.max(0, current.minute + by)) }))
  return (
    <div className="flex flex-col gap-2" data-testid="move-fields">
      <div className="flex items-center gap-2">
        <div className="w-[7.5rem] flex-none">
          <Select value={at.day} onValueChange={(next) => setAt((current) => ({ ...current, day: next }))}>
            <SelectTrigger aria-label="Day" className="w-full max-[700px]:min-h-11"><SelectValue /></SelectTrigger>
            <SelectContent>
              {days.map((option) => <SelectItem key={option} value={option}>{dayShort(option)}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <div className="flex min-w-0 flex-1 items-center justify-between rounded-full bg-[var(--fill-tertiary)]">
          <Button variant="ghost" size="icon" aria-label="Earlier" onClick={() => step(-STEP)} className="max-[700px]:!size-11"><Minus size={14} aria-hidden /></Button>
          <output className="text-[length:var(--text-subheadline)] font-semibold tabular-nums text-[var(--text-primary)]">{clock(at.minute)}</output>
          <Button variant="ghost" size="icon" aria-label="Later" onClick={() => step(STEP)} className="max-[700px]:!size-11"><Plus size={14} aria-hidden /></Button>
        </div>
      </div>
      <button type="button" disabled={disabled} onClick={() => onMove(at.day, at.minute)} className="cal-bt cal-bt--main self-end max-[700px]:!h-11 max-[700px]:self-stretch">{action}</button>
    </div>
  )
}
