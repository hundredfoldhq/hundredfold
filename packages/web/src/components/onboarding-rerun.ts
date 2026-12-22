/**
 * Running the setup wizard again on an instance that is already set up: it starts from what is saved,
 * saves only what the person changed, and leaves nothing behind if it is closed.
 */
import { useEffect, useRef } from "react"
import type { EnginesResponse, OnboardingStatus } from "@/lib/api"
import type { ThemeId } from "@/lib/themes"

export interface SetupNames {
  companyName: string
  companyPrefix: string
  portalName: string
  operatorName: string
  language: string
}

export function savedNames(saved: OnboardingStatus): SetupNames {
  return {
    companyName: saved.companyName ?? "",
    companyPrefix: saved.companyPrefix ?? "",
    portalName: saved.portalName ?? "",
    operatorName: saved.operatorName ?? "",
    language: saved.language ?? "English",
  }
}

/** The fields that differ from what is saved, as `POST /api/onboarding` takes them: an emptied one is cleared. */
export function changedNames(before: SetupNames, now: SetupNames) {
  const changed = (key: keyof SetupNames) => (now[key] === before[key] ? undefined : now[key])
  const companyPrefix = changed("companyPrefix")
  return {
    companyName: changed("companyName"),
    companyPrefix: companyPrefix === "" ? null : companyPrefix,
    portalName: changed("portalName"),
    operatorName: changed("operatorName"),
    language: changed("language"),
  }
}

/** Whether the person chose an engine or model other than the one the gateway already defaults to. */
export function choiceDiffers(registry: EnginesResponse | undefined, choice: { engine?: string; model?: string }): boolean {
  if (!registry || !choice.engine) return false
  return choice.engine !== registry.default || choice.model !== registry.engines[choice.engine]?.defaultModel
}

interface Look {
  theme: ThemeId
  accentColor: string | null
  setTheme: (theme: ThemeId) => void
  setAccentColor: (color: string | null) => void
}

/**
 * The theme and accent steps apply live. When `revertible`, closing the wizard (or leaving the page) puts
 * back the look it opened with, unless the returned function was called first.
 */
export function useRevertibleLook(revertible: boolean, look: Look): () => void {
  const opened = useRef({ theme: look.theme, accentColor: look.accentColor })
  const latest = useRef(look)
  const keep = useRef(!revertible)
  useEffect(() => {
    latest.current = look
  })
  useEffect(() => () => {
    if (keep.current) return
    const { theme, accentColor, setTheme, setAccentColor } = latest.current
    if (theme !== opened.current.theme) setTheme(opened.current.theme)
    if (accentColor !== opened.current.accentColor) setAccentColor(opened.current.accentColor)
  }, [])
  return () => {
    keep.current = true
  }
}
