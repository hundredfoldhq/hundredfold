import { useEffect, useState } from "react"

const COARSE_POINTER = "(pointer: coarse)"

/**
 * Whether the primary input is a finger. Read on the first render rather than in
 * an effect, so a phone never spends a frame with the gesture unarmed and a
 * mouse never spends one with it armed.
 */
export function useCoarsePointer(): boolean {
  const [coarse, setCoarse] = useState(() => window.matchMedia?.(COARSE_POINTER).matches === true)
  useEffect(() => {
    const query = window.matchMedia?.(COARSE_POINTER)
    if (!query) return
    const on = () => setCoarse(query.matches)
    on()
    query.addEventListener("change", on)
    return () => query.removeEventListener("change", on)
  }, [])
  return coarse
}
