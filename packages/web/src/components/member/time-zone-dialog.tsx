import { useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { TIME_ZONE_QUERY_KEY, useTimeZone } from "@/hooks/use-time-zone"
import { patchCalendarSettings } from "@/lib/calendar-api"
import { useCalendarWrite } from "@/routes/calendar/use-calendar"
import { zoneLabel, zoneNames } from "@/routes/settings/calendar/plan/time-zones"
import { SettingsSelect } from "@/routes/settings/shared"
import { InlineMessage } from "@/components/ui/inline-message"

/** The zone a member's calendar is in, and the one a time they type is read in (FR-011). */
export function TimeZoneDialog({ onClose }: { onClose: () => void }) {
  const qc = useQueryClient()
  const current = useTimeZone()
  const write = useCalendarWrite()
  const [chosen, setChosen] = useState(current)
  const [options] = useState(() => zoneNames(current).map((zone) => ({ value: zone, label: zoneLabel(zone) })))
  const save = () => write.run(() => patchCalendarSettings({ timeZone: chosen }), () => {
    void qc.invalidateQueries({ queryKey: TIME_ZONE_QUERY_KEY })
    onClose()
  })
  return (
    <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
      <DialogContent className="max-w-[400px]">
        <DialogTitle>Time zone</DialogTitle>
        <form
          className="flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault()
            save()
          }}
        >
          <DialogDescription>Your calendar is planned in this zone, and the times you type are read in it.</DialogDescription>
          <SettingsSelect ariaLabel="Time zone" value={chosen} onChange={setChosen} options={options} />
          {write.error && <InlineMessage level="error">{write.error}</InlineMessage>}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={write.pending || chosen === current}>Save</Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  )
}
