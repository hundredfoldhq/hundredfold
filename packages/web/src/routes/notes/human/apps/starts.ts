// The pages of custom apps in a note that this reader has pressed Start for. The gateway keeps them, for them alone
// (contracts/gateway.md, `app-starts`), and nothing of them is in the browser's storage.
import { useMemo, useRef } from "react"
import type { AppPlace } from "@hundredfold/gateway-events"
import { keepAppStart } from "../api"

export type AppStart = Pick<AppPlace, "app" | "path">

export interface AppStarts {
  /** Whether the app starts by itself there: at its first page, or where this reader has started it before. */
  starts(at: AppStart): boolean
  /** This reader wants it to run there. One the gateway could not keep counts until the note is closed. */
  press(at: AppStart): void
}

const nameOf = ({ app, path }: AppStart) => `${app}${path}`

export function useAppStarts(note: string, kept: readonly AppStart[] | undefined): AppStarts {
  const told = useRef(kept)
  told.current = kept
  return useMemo(() => {
    const pressed = new Set<string>()
    const starts = (at: AppStart) => at.path === "/" || pressed.has(nameOf(at)) || (told.current ?? []).some((one) => nameOf(one) === nameOf(at))
    return {
      starts,
      press(at) {
        if (starts(at)) return
        pressed.add(nameOf(at))
        void keepAppStart(note, at).catch(() => {})
      },
    }
  }, [note])
}
