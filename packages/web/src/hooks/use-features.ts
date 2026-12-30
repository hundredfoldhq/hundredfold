import { useEffect, useState } from "react"
import { api } from "@/lib/api"

export interface Features {
  notesEnabled: boolean
  calendarEnabled: boolean
  memoryEnabled: boolean
  /** Absent from a gateway that has no work grants, which reads as off. */
  workGrantsEnabled?: boolean
}

const listeners = new Set<() => void>()

/** A switch may have moved (a save in Settings, or config.yaml edited): everything showing a switched page reads again. */
export function announceFeaturesChanged(): void {
  for (const listener of listeners) listener()
}

export function useFeatures() {
  const [features, setFeatures] = useState<Features | undefined>()
  const [isPending, setIsPending] = useState(true)
  // The read failed, so `data` is the fallback: every switch off for want of an answer, not because it is off.
  const [failed, setFailed] = useState(false)
  const [asked, setAsked] = useState(0)

  useEffect(() => {
    const again = () => setAsked((count) => count + 1)
    listeners.add(again)
    return () => { listeners.delete(again) }
  }, [])

  useEffect(() => {
    let cancelled = false
    // Read inside the chain, so a read that cannot even start is a failed read rather than a crash.
    new Promise<Features>((resolve) => resolve(api.getFeatures()))
      .then((next) => {
        if (cancelled) return
        setFailed(false)
        setFeatures(next)
      })
      .catch(() => {
        // A later read that fails leaves the switches as they were last known.
        if (cancelled || asked > 0) return
        setFailed(true)
        setFeatures({ notesEnabled: false, calendarEnabled: false, memoryEnabled: false })
      })
      .finally(() => { if (!cancelled) setIsPending(false) })
    return () => { cancelled = true }
  }, [asked])

  return { data: features, isPending, failed }
}
