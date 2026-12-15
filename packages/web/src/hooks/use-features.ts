import { useEffect, useState } from "react"
import { api } from "@/lib/api"
import type { StaleChatPolicy } from "@/lib/stale-chat"

export interface Features {
  notesEnabled: boolean
  calendarEnabled: boolean
  staleChat: StaleChatPolicy
}

const DISABLED_STALE_CHAT: StaleChatPolicy = {
  enabled: false,
  tokenThreshold: 300_000,
  staleAfterMinutes: 60,
}

export function useFeatures() {
  const [features, setFeatures] = useState<Features | undefined>()
  const [isPending, setIsPending] = useState(true)
  // The read failed, so `data` is the fallback: every switch off for want of an answer, not because it is off.
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    let cancelled = false
    // Read inside the chain, so a read that cannot even start is a failed read rather than a crash.
    new Promise<Features>((resolve) => resolve(api.getFeatures()))
      .then((next) => { if (!cancelled) setFeatures(next) })
      .catch(() => {
        if (cancelled) return
        setFailed(true)
        setFeatures({ notesEnabled: false, calendarEnabled: false, staleChat: DISABLED_STALE_CHAT })
      })
      .finally(() => { if (!cancelled) setIsPending(false) })
    return () => { cancelled = true }
  }, [])

  return { data: features, isPending, failed }
}
