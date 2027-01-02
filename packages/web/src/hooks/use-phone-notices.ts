import { useEffect } from "react"
import { useQuery } from "@tanstack/react-query"
import { useNavigate } from "react-router-dom"
import { phoneStage } from "@/components/phone-stack/back-driver"
import { ApiError, get } from "@/lib/api"
import { raiseNotice } from "@/lib/notices"
import {
  PHONE_NOTICE_PATH, cancelPhoneNotices, phoneNoticeEpoch, phoneNotices, syncPhoneNotices, type UpcomingNoticesWire,
} from "@/platform/phone-notices"
import { useAuthOptional } from "@/routes/auth-provider"

/** Whether the person has been told, in this run of the app, that the phone refuses notifications. */
let toldOfRefusal = false

/**
 * One read of what is coming. A 401 means the session is over (unpaired elsewhere, expired, the account disabled):
 * what the phone holds is taken back. A 403 or 404 is a calendar that is off or a gateway that predates this: no
 * notices. A network error or a 5xx changes nothing: offline is when these notices matter most.
 */
export async function readUpcomingNotices(signal?: AbortSignal): Promise<UpcomingNoticesWire & { epoch: number }> {
  const epoch = phoneNoticeEpoch()
  try {
    return { ...(await get<UpcomingNoticesWire>("/api/calendar/notices/upcoming", { signal })), epoch }
  } catch (error) {
    // Only if the read still belongs to the session in use: a slow 401 from one that has ended must not take back the next one's.
    if (error instanceof ApiError && error.status === 401 && phoneNoticeEpoch() === epoch) void cancelPhoneNotices()
    if (error instanceof ApiError && (error.status === 404 || error.status === 403)) return { owner: "", asked: false, notices: [], epoch }
    throw error
  }
}

/**
 * Keeps the phone's own notifications in step with the calendar (mobile shell only): read what is coming whenever the
 * app opens or comes back to the front and whenever the calendar changes, and set exactly that on the phone. A tap
 * opens the calendar. The key starts as a calendar read's does, so a calendar frame reads it again.
 */
export function usePhoneNotices(): void {
  const bridge = phoneNotices()
  const navigate = useNavigate()
  const status = useAuthOptional()?.status

  const upcoming = useQuery({
    queryKey: ["work-items", "calendar", null, "phone-notices"],
    enabled: bridge !== undefined,
    // Read again every time the app comes to the front: a setting changed meanwhile must take back what the phone holds.
    staleTime: 0,
    refetchOnWindowFocus: true,
    retry: false,
    queryFn: ({ signal }) => readUpcomingNotices(signal),
  })

  useEffect(() => {
    if (!bridge || !upcoming.data) return
    void syncPhoneNotices(bridge, upcoming.data, Date.now(), upcoming.data.epoch).then((outcome) => {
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

  // The sign-in or pairing screen showing, for whatever reason, means there is no session to hold notices for.
  useEffect(() => {
    if (bridge && (status === "pairing-required" || status === "pairing")) void cancelPhoneNotices(bridge)
  }, [bridge, status])

  useEffect(() => {
    if (!bridge) return
    let stop: (() => void) | undefined
    let gone = false
    // On a phone the notice's screen is pushed, and nothing moves if it is already on top.
    void bridge.onOpen(() => (phoneStage() ? phoneStage()!.openOutside(PHONE_NOTICE_PATH) : navigate(PHONE_NOTICE_PATH))).then((off) => (gone ? off() : (stop = off))).catch(() => undefined)
    return () => {
      gone = true
      stop?.()
    }
  }, [bridge, navigate])
}
