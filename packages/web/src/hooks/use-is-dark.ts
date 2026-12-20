import { useMemo } from "react"
import { useTheme } from "@/routes/providers"

/** Whether the page is drawn dark: the theme it resolved to, which the chosen one may leave to the system. */
export function useIsDark(): boolean {
  const { theme } = useTheme()
  return useMemo(() => {
    const drawn = typeof document === "undefined" ? null : document.documentElement.getAttribute("data-theme")
    return (drawn ?? theme) !== "light"
  }, [theme])
}
