import { useEffect } from "react"
import { useQuery } from "@tanstack/react-query"
import { useNavigate } from "react-router-dom"
import { ApiError, get } from "@/lib/api"
import { raiseNotice } from "@/lib/notices"
import {
  PHONE_NOTICE_PATH, phoneNotices, syncPhoneNotices, cancelPhoneNotices, type UpcomingNoticesWire,
} from "@/platform/phone-notices"

/** Whether the person has been told, in this run of the app, that the phone refuses notifications. */
let toldOfRefusal = false

/**
 * Keeps the phone's own notifications in step with the calendar (mobile shell only): read what is coming whenever the
 * app opens or comes back to the front and whenever the calendar changes, and set exactly that on the phone. A tap
 * opens the calendar. The key starts as a calendar read's does, so a calendar frame reads it again.
 */
export function usePhoneNotices(): void {
  const bridge = phoneNotices()
  const navigate = useNavigate()

  const upcoming = useQuery({
    queryKey: ["work-items", "calendar", null, "phone-notices"],
    enabled: bridge !== undefined,
    // Read again every time the app comes to the front: a setting changed meanwhile must take back what the phone holds.
    staleTime: 0,
    refetchOnWindowFocus: true,
    retry: false,
    queryFn: async ({ signal }) => {
      try {
        return await get<UpcomingNoticesWire>("/api/calendar/notices/upcoming", { signal })
      } catch (error) {
        // A calendar that is off, or a gateway that predates this, holds no notices for the phone.
        if (error instanceof ApiError && (error.status === 404 || error.status === 403)) return { owner: "", asked: false, notices: [] }
        throw error
      }
    },
  })

  useEffect(() => {
    if (!bridge || !upcoming.data) return
    void syncPhoneNotices(bridge, upcoming.data).then((outcome) => {
      if (outcome !== "refused" || toldOfRefusal) return
      toldOfRefusal = true
      raiseNotice({
        title: "Notifications are off for this app on the phone",
        description: "Calendar notices will show in the app only. Turn them on in the phone's settings.",
        level: "warning",
        dismissAfterMs: 12_000,
      })
    }).catch(() => undefined)
  }, [bridge, upcoming.data])

  useEffect(() => {
    if (!bridge) return
    let stop: (() => void) | undefined
    let gone = false
    void bridge.onOpen(() => navigate(PHONE_NOTICE_PATH)).then((off) => (gone ? off() : (stop = off))).catch(() => undefined)
    return () => {
      gone = true
      stop?.()
    }
  }, [bridge, navigate])
}

/** Everything the phone holds is taken back (for a sign-out or an unpairing). Nothing without a shell. */
export const cancelAllPhoneNotices = (): Promise<void> => cancelPhoneNotices()
