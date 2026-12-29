import { useEffect } from "react"
import { navCache, rememberNavFeatures, type NavFeatures } from "@/lib/nav-cache"
import { useFeatures } from "./use-features"

const OFF: NavFeatures = { notesEnabled: false, calendarEnabled: false, memoryEnabled: false }

/** The feature switches as the navigation draws them: what they last were until the gateway has answered, so a
 *  switched-on destination is there from the first frame. */
export function useNavigationFeatures(): NavFeatures {
  const { data, failed } = useFeatures()
  const answered = failed ? undefined : data
  useEffect(() => {
    if (answered) rememberNavFeatures(answered)
  }, [answered])
  return answered ?? navCache().features ?? OFF
}
