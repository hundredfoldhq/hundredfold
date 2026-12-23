import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { setCalendarUi } from "./calendar-store"
import type { CalendarOwnerOption } from "./use-calendar"

const MINE = "default"

/** Whose calendar is shown, for someone who has more than one (call C27). */
export function OwnerSwitch({ owner, options }: { owner: string | undefined; options: CalendarOwnerOption[] }) {
  if (options.length < 2) return null
  return (
    <div className="w-[8.5rem] max-w-full flex-none">
      <Select value={owner ?? MINE} onValueChange={(next) => setCalendarUi({ owner: next === MINE ? undefined : next, focusBlock: undefined })}>
        <SelectTrigger aria-label="Whose calendar" className="h-8 w-full !rounded-full !bg-transparent text-[13px] max-[700px]:min-h-11"><SelectValue /></SelectTrigger>
        <SelectContent>
          {options.map((option) => <SelectItem key={option.value ?? MINE} value={option.value ?? MINE}>{option.label}</SelectItem>)}
        </SelectContent>
      </Select>
    </div>
  )
}
