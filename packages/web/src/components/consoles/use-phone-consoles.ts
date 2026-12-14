import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { CONSOLES_SECTION } from "@/components/shell/shell-section"
import { isTerminalSession } from "@/lib/terminal-session"
import type { SessionDeleteOptions } from "@/components/chat/pane-session-actions"

/** The history state of an address that asks the workspace for its consoles list: More's Consoles row, and the
 *  rail's Consoles item on a page outside the workspace. */
export const CONSOLES_LIST_STATE = { section: CONSOLES_SECTION } as const

/**
 * A console deleted from the phone's consoles list: the page's own delete, with what the list says of it, and then the
 * list stays the consoles list. The delete of the page's own console with no chat to fall back to leaves a bare
 * address, which on its own asks for the chat list.
 */
export function useDeleteFromPhoneConsoles(
  deleteSession: (sessionId: string, options: SessionDeleteOptions) => Promise<void>,
  navigate: (to: string, options: { replace: boolean; state: unknown }) => void,
): (sessionId: string, options: SessionDeleteOptions) => Promise<void> {
  return useCallback(async (sessionId, options) => {
    await deleteSession(sessionId, options)
    if (window.location.pathname === "/" && !window.location.search) navigate("/", { replace: true, state: CONSOLES_LIST_STATE })
  }, [deleteSession, navigate])
}

export function consolesAsked(state: unknown): boolean {
  return (state as { section?: unknown } | null)?.section === CONSOLES_SECTION
}

type SessionRow = { id?: unknown; engine?: unknown; source?: unknown }

export interface PhoneConsolesArgs {
  mobile: boolean
  /** The phone's list view is in front of the pane. */
  onList: boolean
  location: { key: string; pathname: string; search: string; state: unknown }
  /** How the address was reached: "POP" is Back or Forward (and the address the page loads on). */
  navigationType: string
  /** The tab in front. */
  frontId: string | null
  sessions: ReadonlyArray<SessionRow> | undefined
  /** Puts the phone's list view in front of the pane. */
  showList: () => void
  /** Puts the pane in front of the list view. */
  showPane: () => void
}

export interface PhoneConsoles {
  /** The list view draws the consoles list in place of the chat list. */
  shown: boolean
  /** A console in front: the header's back reads "Consoles" and goes to the consoles list. */
  backTo: { label: string; onClick: () => void } | undefined
  /** The header's own back, for anything else in front: to the chat list. */
  onBack: () => void
}

function isConsoleId(id: string, sessions: ReadonlyArray<SessionRow> | undefined): boolean {
  return (sessions ?? []).some((session) => String(session.id ?? "") === id && isTerminalSession(session))
}

/** Whether an address's search names a console (`?session=<a console's id>`). */
function namesConsole(search: string, sessions: ReadonlyArray<SessionRow> | undefined): boolean {
  const id = new URLSearchParams(search).get("session")
  return id !== null && isConsoleId(id, sessions)
}

/**
 * The phone's list view holds the chat list or the consoles list (the phone has no rail, so no section to pick).
 * More's Consoles row asks for the consoles list with an address carrying {@link CONSOLES_LIST_STATE}; a console in
 * front goes back to it, under a "Consoles" back. Anything else shows the chat list: the header's back from a chat,
 * the bar's Chat (a bare address), and any way back to the list once the pane has been in front.
 */
export function usePhoneConsoles({ mobile, onList, location, navigationType, frontId, sessions, showList, showPane }: PhoneConsolesArgs): PhoneConsoles {
  const [asked, setAsked] = useState(() => consolesAsked(location.state))
  const latest = useRef({ mobile, onList, location, navigationType, sessions, showList, showPane })
  latest.current = { mobile, onList, location, navigationType, sessions, showList, showPane }
  const landedRef = useRef(false)
  // The pane in front spends the ask: the next way back to the list chooses again. Declared before the address's
  // effect, so an address asking for the consoles while the pane is in front still wins.
  useEffect(() => { if (!onList) setAsked(false) }, [onList])
  // A new history entry, not a new `showList`: an identity that moves must not replay the ask.
  // Back or Forward to a console's address puts that console in front: "‹ Consoles" shows the list without a step of
  // history, so Forward lands on the console it left with the list still in front. A chat's address leaves the list
  // as it is, and the address the page loads on is no step (the page decides what it opens on).
  useEffect(() => {
    const { mobile: phone, onList: listInFront, location: where, navigationType: how, sessions: rows, showList: show, showPane: pane } = latest.current
    const landed = landedRef.current
    landedRef.current = true
    if (consolesAsked(where.state)) {
      setAsked(true)
      if (phone) show()
    } else if (where.pathname === "/" && !where.search) {
      setAsked(false)
    } else if (phone && landed && how === "POP" && listInFront && namesConsole(where.search, rows)) {
      pane()
    }
  }, [location.key])

  const frontIsConsole = useMemo(() => frontId !== null && isConsoleId(frontId, sessions), [frontId, sessions])
  const showConsoles = useCallback(() => { setAsked(true); showList() }, [showList])
  const onBack = useCallback(() => { setAsked(false); showList() }, [showList])
  const backTo = useMemo(
    () => (mobile && frontIsConsole ? { label: "Consoles", onClick: showConsoles } : undefined),
    [frontIsConsole, mobile, showConsoles],
  )
  return { shown: mobile && onList && asked, backTo, onBack }
}
