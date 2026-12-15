import { useState } from "react"
import { Button } from "@/components/ui/button"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Ban, Moon, Plus, Repeat } from "@/components/ui/icon"
import { SeriesEditor } from "../series/series-editor"
import { BusyEditor } from "./busy-editor"
import { TimeOffEditor } from "./time-off-editor"

/** The + of the calendar's header: block out time, or whole days. */
export function AddMenu({ day, owner, zone, sheet }: { day: string; owner: string | undefined; zone: string; sheet: boolean }) {
  const [adding, setAdding] = useState<"busy" | "off" | "series" | null>(null)
  const close = () => setAdding(null)
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="secondary" size="icon" aria-label="Add to the calendar" className="max-[700px]:!size-11">
            <Plus aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem className="max-[700px]:min-h-11" onClick={() => setAdding("busy")}><Ban aria-hidden />Busy block…</DropdownMenuItem>
          <DropdownMenuItem className="max-[700px]:min-h-11" onClick={() => setAdding("off")}><Moon aria-hidden />Time off…</DropdownMenuItem>
          <DropdownMenuItem className="max-[700px]:min-h-11" onClick={() => setAdding("series")}><Repeat aria-hidden />Repeating Todo…</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {adding === "busy" && <BusyEditor day={day} owner={owner} zone={zone} sheet={sheet} onClose={close} />}
      {adding === "series" && <SeriesEditor day={day} owner={owner} sheet={sheet} onClose={close} />}
      {adding === "off" && <TimeOffEditor day={day} owner={owner} sheet={sheet} onClose={close} />}
    </>
  )
}
